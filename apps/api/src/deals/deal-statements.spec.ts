import { Prisma } from '../generated/prisma/client.js';
import { createDealSql, moveDealSql, restoreDealSql, type NewDeal } from './deal-statements.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const D = '11111111-1111-4111-8111-111111111111';
const S = '33333333-3333-4333-8333-333333333333';
const C = '44444444-4444-4444-8444-444444444444';
const O = '55555555-5555-4555-8555-555555555555';
const ME = '23232323-2323-4323-8323-232323232323';
const NOW = new Date('2026-12-17T10:00:00.000Z');
const HOSTILE = "x'; DROP TABLE deals;--";
const NEWID = '99999999-9999-4999-8999-999999999999';
const NEW: NewDeal = { title: HOSTILE, stageId: S, amountMinor: 999_999_999_999_999, currency: 'USD', contactId: C, companyId: O, expectedCloseDate: '2027-01-31', notes: HOSTILE };

const built: [string, Prisma.Sql, unknown[]][] = [
  ['createDealSql', createDealSql(WS, NEW, NOW, ME, NEWID), [WS, S, HOSTILE, '999999999999999', 'USD', C, O, '2027-01-31', NOW, ME]],
  ['moveDealSql', moveDealSql(WS, D, S, NOW, ME), [WS, D, S, NOW, ME]],
  ['restoreDealSql (stage)', restoreDealSql(WS, D, S, NOW), [WS, D, S, NOW]],
  ['restoreDealSql (saved stage)', restoreDealSql(WS, D, null, NOW), [WS, D, null, NOW]],
];
const text = (sql: Prisma.Sql) => sql.strings.join('?');

/** Every `FROM|JOIN|UPDATE|INSERT INTO <table>` of the tenant tables with the text of its OWN level (nested groups removed). */
function uses(t: string): { kind: string; table: string; top: string }[] {
  const out: { kind: string; table: string; top: string }[] = [];
  for (const m of t.matchAll(/\b(FROM|JOIN|UPDATE|INSERT INTO)\s+(deals|stages|pipelines|contacts|companies|activities)\b/g)) {
    const from = m.index! + m[0].length;
    let depth = 0;
    let end = t.length;
    for (let i = from; i < t.length; i++) {
      if (t[i] === '(') depth++;
      else if (t[i] === ')' && --depth < 0) {
        end = i;
        break;
      }
    }
    let top = t.slice(from, end);
    let prev: string;
    do {
      prev = top;
      top = top.replace(/\([^()]*\)/g, ' ');
    } while (top !== prev);
    out.push({ kind: m[1]!, table: m[2]!, top });
  }
  return out;
}

describe.each(built)('%s (AC2.5 AC5.x, D2)', (_name, sql, values) => {
  it('binds every value as a parameter: no value in the SQL text; one statement without a semicolon', () => {
    const t = text(sql);
    for (const v of [WS, D, S, C, O, ME, HOSTILE, '2027-01-31', 'USD']) expect(t).not.toContain(v);
    expect(t).not.toMatch(/\$\{|DROP TABLE|;/);
    for (const v of values) expect(sql.values).toContainEqual(v);
  });

  it('filters EVERY use of a tenant table by workspace_id, one by one', () => {
    const all = uses(text(sql));
    expect(all.length).toBeGreaterThan(0);
    for (const u of all) {
      if (u.kind === 'INSERT INTO') expect(u.top, `${u.kind} ${u.table}`).toMatch(/SELECT\s+\?::uuid\s*,/);
      else expect(u.top, `${u.kind} ${u.table} has no workspace_id = ?::uuid`).toMatch(/\bworkspace_id\s*=\s*\?::uuid/);
    }
    expect(sql.values.filter((v) => v === WS).length).toBeGreaterThanOrEqual(all.length);
  });

  it('names the soft-delete state of every read and update, one by one', () => {
    for (const u of uses(text(sql))) {
      if (u.kind === 'INSERT INTO') continue;
      expect(u.top, `${u.kind} ${u.table} names no deleted_at state`).toMatch(/\bdeleted_at IS (NOT )?NULL/);
    }
  });

  it('never combines a fact with OR (a gate is a conjunction) except the optional-reference tests', () => {
    const fact = '(?:f\\.)?"(?:dealFound|stageFound|samePipeline|pipelineActive|stageActive|contactFound|companyFound)"';
    expect(text(sql)).not.toMatch(new RegExp(`${fact}\\s+OR\\b|\\bOR\\s+${fact}`));
  });
});

describe('createDealSql', () => {
  const t = text(createDealSql(WS, NEW, NOW, ME, NEWID));

  it('the pipeline comes from the ACTIVE stage of an ACTIVE pipeline, never from the caller; the insert is gated by all three facts', () => {
    expect(t).toMatch(/SELECT \?::uuid, \?::uuid, st\.pipeline_id, st\.id, /);
    expect(t).toMatch(/FROM st, facts f\s+WHERE f\."stageFound" AND f\."contactFound" AND f\."companyFound"/);
    expect(t).toMatch(/AND EXISTS \(SELECT 1 FROM pipelines WHERE workspace_id = \?::uuid AND id = stages\.pipeline_id AND deleted_at IS NULL\)/);
  });

  it('a null reference passes the fact; a given one must be an ACTIVE row of the workspace', () => {
    expect(t).toMatch(/\(\?::uuid IS NULL OR EXISTS \(\s*SELECT 1 FROM contacts WHERE workspace_id = \?::uuid AND id = \?::uuid AND deleted_at IS NULL\)\) AS "contactFound"/);
    expect(t).toMatch(/\(\?::uuid IS NULL OR EXISTS \(\s*SELECT 1 FROM companies WHERE workspace_id = \?::uuid AND id = \?::uuid AND deleted_at IS NULL\)\) AS "companyFound"/);
  });

  it('the amount goes through the driver as a string and is cast to bigint (full precision); nulls stay nulls', () => {
    expect(t).toContain('?::bigint');
    const empty = createDealSql(WS, { ...NEW, amountMinor: null, currency: null, contactId: null, companyId: null, expectedCloseDate: null, notes: null }, NOW, ME, NEWID);
    expect(empty.values).toEqual(expect.arrayContaining([null]));
    expect(empty.values.filter((v) => v === null).length).toBe(10); // amount, currency, date, notes + contact and company (each used in the fact and in the insert)
  });
});

describe('createDealSql event (AC3.1)', () => {
  const t = text(createDealSql(WS, NEW, NOW, ME, NEWID));

  it('writes ONE deal_created event from the inserted row (no ins row, no event), with the actor and a snapshot of the stage', () => {
    expect(t).toMatch(/ev AS \(\s*INSERT INTO activities \(workspace_id, type, payload, author_id, deal_id, contact_id, company_id, created_at, updated_at\)/);
    expect(t).toContain("'deal_created'::activity_type");
    expect(t).toContain("jsonb_build_object('stage', jsonb_build_object('id', st.id, 'name', st.name))");
    expect(t).toMatch(/\?::uuid, ins\.id, ins\."contactId", ins\."companyId", clock_timestamp\(\), clock_timestamp\(\)\s+FROM ins, st/);
  });
});

describe('moveDealSql', () => {
  const t = text(moveDealSql(WS, D, S, NOW, ME));

  it('gates the update by deal AND stage AND same pipeline, and skips a move into the same stage (no-op keeps updated_at)', () => {
    expect(t).toContain('AND f."dealFound" AND f."stageFound" AND f."samePipeline" AND deals.stage_id <> st.id');
    expect(t).toMatch(/EXISTS \(SELECT 1 FROM d, st WHERE d\."pipelineId" = st\.pipeline_id\) AS "samePipeline"/);
  });

  it('returns the updated row, or the snapshot ONLY for the idempotent no-op (already in the target stage); otherwise NULL (AC0.1)', () => {
    expect(t).toMatch(/COALESCE\(\(SELECT row_to_json\(upd\) FROM upd\),\s+\(SELECT row_to_json\(d\) FROM d WHERE d\."stageId" = \(SELECT id FROM st\)\)\) AS deal/);
    expect(t).not.toMatch(/\(SELECT row_to_json\(d\) FROM d\)/);
  });

  it('AC0.2 the snapshot branch does not repeat the stage fact (the stage subselect is empty when there is none)', () => {
    expect(t).not.toMatch(/FROM d WHERE f\."stageFound"/);
  });

  it('AC3.2 reads the deal FOR UPDATE and writes ONE deal_stage_changed event from the changed row, in the same statement', () => {
    expect(t).toMatch(/WHERE workspace_id = \?::uuid AND id = \?::uuid AND deleted_at IS NULL\s+FOR UPDATE\s+\), st AS/);
    expect(t).toMatch(/UPDATE deals SET stage_id = st\.id, updated_at = \?::timestamptz\s+FROM st, facts f, d\s+WHERE deals\.workspace_id = \?::uuid AND deals\.id = d\.id/);
    expect(t).toMatch(/ev AS \(\s*INSERT INTO activities \(workspace_id, type, payload, author_id, deal_id, contact_id, company_id, created_at, updated_at\)/);
    expect(t).toContain("'deal_stage_changed'::activity_type");
    expect(t).toMatch(/jsonb_build_object\('fromStage', jsonb_build_object\('id', fst\.id, 'name', fst\.name\),\s+'toStage', jsonb_build_object\('id', st\.id, 'name', st\.name\)\)/);
    expect(t).toMatch(/upd\.id, upd\."contactId", upd\."companyId", clock_timestamp\(\), clock_timestamp\(\)\s+FROM upd, st, fst/); // no upd row, no event
    expect(t).toMatch(/fst AS \(\s*SELECT id, name FROM stages\s+WHERE workspace_id = \?::uuid AND id = \(SELECT "stageId" FROM d\)/); // the stage before, even a deleted one
  });

  it('changes only stage_id and updated_at; the pipeline never changes', () => {
    expect(t).toMatch(/SET stage_id = st\.id, updated_at = \?::timestamptz\s+FROM/);
    expect(t).not.toMatch(/UPDATE deals SET[^\n]*pipeline_id/);
  });
});

describe('restoreDealSql', () => {
  const t = text(restoreDealSql(WS, D, S, NOW));

  it('reads a DELETED deal and un-deletes it only when every fact allows it', () => {
    expect(t).toMatch(/deals\.deleted_at IS NOT NULL\s+AND f\."dealFound" AND f\."stageFound" AND f\."samePipeline" AND f\."pipelineActive" AND f\."stageActive"/);
    expect(t).toMatch(/SET deleted_at = NULL, stage_id = st\.id, updated_at = \?::timestamptz/);
  });

  it('the target stage is the given one or else the saved one; its state is read in both branches (active / deleted)', () => {
    expect(t).toMatch(/COALESCE\(\?::uuid, d\."stageId"\) AS id/);
    expect(t).toMatch(/true AS active FROM stages[\s\S]*deleted_at IS NULL\s+UNION ALL\s+SELECT id, pipeline_id, false AS active FROM stages[\s\S]*deleted_at IS NOT NULL/);
  });

  it('a GIVEN stage must be active to be found; the saved one is always found (its state is the 409)', () => {
    expect(t).toMatch(/EXISTS \(SELECT 1 FROM st WHERE \?::uuid IS NULL OR st\.active\) AS "stageFound"/);
  });

  it('returns only the row it updated: NULL when a concurrent restore won (AC0.2)', () => {
    expect(t).toMatch(/\(SELECT row_to_json\(upd\) FROM upd\) AS deal/);
    expect(t).not.toMatch(/row_to_json\(d\)/);
  });

  it('a deleted contact / company is not read at all: it never blocks a restore', () => {
    expect(t).not.toMatch(/contacts|companies/);
  });
});
