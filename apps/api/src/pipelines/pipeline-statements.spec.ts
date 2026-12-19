import { Prisma } from '../generated/prisma/client.js';
import {
  createPipelineSql,
  createStageSql,
  deletePipelineSql,
  deleteStageSql,
  reorderStagesSql,
  restorePipelineSql,
  restoreStageSql,
} from './pipeline-statements.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const P = '11111111-1111-4111-8111-111111111111';
const S = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-14T10:00:00.000Z');
const HOSTILE = "x'; DROP TABLE stages;--";
const STAGES = { names: ['A', HOSTILE], types: ['open', 'won'] as ('open' | 'won')[] };

const NEWID = '99999999-9999-4999-8999-999999999999';
/** `{ name, sql }`: the constant text of a statement with `?` where a parameter goes, and its bound values. */
const built: [string, Prisma.Sql, unknown[]][] = [
  ['createPipelineSql', createPipelineSql(WS, HOSTILE, STAGES, NOW, NEWID), [WS, HOSTILE, NOW]],
  ['restorePipelineSql', restorePipelineSql(WS, P, NOW), [WS, P, NOW]],
  ['createStageSql', createStageSql(WS, P, { name: HOSTILE, type: 'won', position: 3 }, NOW), [WS, P, HOSTILE, 'won', 3, NOW]],
  ['deleteStageSql', deleteStageSql(WS, P, S, NOW), [WS, P, S, NOW]],
  ['restoreStageSql', restoreStageSql(WS, P, S, NOW), [WS, P, S, NOW]],
  ['reorderStagesSql', reorderStagesSql(WS, P, [S, P]), [WS, P, [S, P]]],
  ['deletePipelineSql', deletePipelineSql(WS, P, NOW), [WS, P, NOW]],
];
const text = (sql: Prisma.Sql) => sql.strings.join('?');

/** Text of a balanced `( ... )` that starts after `open` (index of the char after the opening paren), and the index after `)`. */
function balanced(t: string, open: number): { body: string; end: number } {
  let depth = 1;
  for (let i = open; i < t.length; i++) {
    if (t[i] === '(') depth++;
    else if (t[i] === ')' && --depth === 0) return { body: t.slice(open, i), end: i + 1 };
  }
  return { body: t.slice(open), end: t.length };
}

/** Removes every parenthesized group (innermost first): what is left is the text of the level itself. */
function topLevel(t: string): string {
  let prev: string;
  let cur = t;
  do {
    prev = cur;
    cur = cur.replace(/\([^()]*\)/g, ' ');
  } while (cur !== prev);
  return cur;
}

/** The top-level CTEs of `WITH a AS (...), b AS (...) <final select>` as `[name, body]`; the final select is `final`. */
function fragments(t: string): [string, string][] {
  const out: [string, string][] = [];
  let rest = '';
  for (let i = 0; i < t.length; ) {
    const m = /^(\w+) AS \(/.exec(t.slice(i));
    if (m && (i === 0 || /[\s,]/.test(t[i - 1]!))) {
      const { body, end } = balanced(t, i + m[0].length);
      out.push([m[1]!, body]);
      i = end;
    } else if (t[i] === '(') {
      const { end } = balanced(t, i + 1);
      rest += t.slice(i, end);
      i = end;
    } else rest += t[i++];
  }
  return [...out, ['final', rest]];
}

interface TableUse {
  where: string;
  kind: 'FROM' | 'JOIN' | 'UPDATE' | 'INSERT INTO';
  table: 'pipelines' | 'stages' | 'deals';
  /** The text of the statement part that starts at the use, up to the end of its own parenthesis, without nested groups. */
  top: string;
}

/** Every `FROM|JOIN|UPDATE|INSERT INTO pipelines|stages` in every CTE and subquery, each with its OWN text. */
function tableUses(t: string): TableUse[] {
  const uses: TableUse[] = [];
  const visit = (where: string, body: string): void => {
    for (const m of body.matchAll(/\b(FROM|JOIN|UPDATE|INSERT INTO)\s+(pipelines|stages|deals)\b/g)) {
      const from = m.index! + m[0].length;
      // up to the paren that closes the group the use sits in (depth goes below zero)
      let depth = 0;
      let end = body.length;
      for (let i = from; i < body.length; i++) {
        if (body[i] === '(') depth++;
        else if (body[i] === ')' && --depth < 0) {
          end = i;
          break;
        }
      }
      uses.push({ where, kind: m[1] as TableUse['kind'], table: m[2] as TableUse['table'], top: topLevel(body.slice(from, end)) });
    }
  };
  for (const [name, body] of fragments(t)) visit(name, body);
  // nested subqueries live inside the fragment bodies, which `visit` scanned whole: their own `top` is cut at their own paren
  return uses;
}

describe.each(built)('%s (AC11.21, R3)', (_name, sql, expectedValues) => {
  it('binds every value as a parameter: no value appears in the SQL text', () => {
    const t = text(sql);
    for (const v of [WS, P, S, HOSTILE, 'Sales']) expect(t).not.toContain(v);
    expect(t).not.toMatch(/\$\{|DROP TABLE/);
    for (const v of expectedValues) expect(sql.values).toContainEqual(v);
  });

  it('filters EVERY use of pipelines/stages (each CTE, subquery, UPDATE and INSERT) by workspace_id, one by one', () => {
    const uses = tableUses(text(sql));
    expect(uses.length, 'the statement uses pipelines/stages').toBeGreaterThan(0);
    for (const u of uses) {
      if (u.kind === 'INSERT INTO') {
        // the inserted rows carry the workspace: the first selected value is `?::uuid` (= ws; checked below)
        expect(u.top, `${u.where}: ${u.kind} ${u.table}`).toMatch(/SELECT\s+\?::uuid\s*,/);
      } else {
        expect(u.top, `${u.where}: ${u.kind} ${u.table} has no workspace_id = ?::uuid`).toMatch(/\bworkspace_id\s*=\s*\?::uuid/);
      }
    }
    expect(sql.values.filter((v) => v === WS).length).toBeGreaterThanOrEqual(uses.length);
  });

  it('names the soft-delete state (deleted_at IS [NOT] NULL) in every read or update of a table, one by one', () => {
    for (const u of tableUses(text(sql))) {
      if (u.kind === 'INSERT INTO') continue; // a new row is active
      expect(u.top, `${u.where}: ${u.kind} ${u.table} names no deleted_at state`).toMatch(/\bdeleted_at IS (NOT )?NULL/);
    }
  });

  it('is one statement without a semicolon', () => {
    expect(text(sql)).not.toContain(';');
  });
});

describe('statements: shape and gates', () => {
  it('createPipelineSql: gate on limit, name and distinct stage names; stages from unnest with ordinality - 1; limit as a parameter', () => {
    const sql = createPipelineSql(WS, 'N', STAGES, NOW, NEWID);
    const t = text(sql);
    expect(t).toMatch(/WHERE "underLimit" AND "nameFree" AND "stagesDistinct"/);
    expect(t).toMatch(/unnest\(\?::text\[\], \?::stage_type\[\]\) WITH ORDINALITY/);
    expect(t).toMatch(/i\.ord - 1/);
    // the distinct-names fact compares in the collation of the unique index (ICU), not the database default (code review m3)
    expect(t).toMatch(/count\(DISTINCT name::citext COLLATE "und-x-icu"\) FROM input/);
    expect(sql.values).toContain(10);
    expect(sql.values).toContainEqual(STAGES.names);
    expect(sql.values).toContainEqual(STAGES.types);
  });

  it('createStageSql: clamps the position to the count, shifts the following stages in the same statement, gate before both', () => {
    const sql = createStageSql(WS, P, { name: 'N', type: 'open', position: undefined }, NOW);
    const t = text(sql);
    expect(t).toMatch(/LEAST\(COALESCE\(\?::int, n\), n\)/);
    expect(t).toMatch(/"pipelineFound" AND "underLimit" AND "nameFree"/);
    expect(t).toMatch(/SET position = stages\.position \+ 1/);
    expect(t).toMatch(/stages\.position >= gate\.at/);
    expect(sql.values).toContain(20);
    expect(sql.values).toContain(null); // an absent position is NULL: the end
  });

  it('deleteStageSql: the gate is the conjunction pipeline AND stage AND no active deals AND not last (AC6.1, AC6.3)', () => {
    const t = text(deleteStageSql(WS, P, S, NOW));
    expect(t).toContain('AND f."pipelineFound" AND f."stageFound" AND f."noDeals" AND f."notLast"');
    // noDeals: an ACTIVE deal of this workspace, this pipeline AND this stage (a deleted deal does not count)
    expect(t).toMatch(
      /NOT EXISTS \(SELECT 1 FROM deals\s+WHERE workspace_id = \?::uuid AND pipeline_id = \?::uuid AND stage_id = \?::uuid\s+AND deleted_at IS NULL\) AS "noDeals"/,
    );
    expect(text(deleteStageSql(WS, P, S, NOW))).toMatch(/SELECT f\."pipelineFound", f\."stageFound", f\."noDeals", f\."notLast" FROM facts f/);
  });

  it('deletePipelineSql: soft delete gated by found AND noDeals (any stage of the pipeline); stages untouched (AC6.2)', () => {
    const t = text(deletePipelineSql(WS, P, NOW));
    expect(t).toContain('AND f.found AND f."noDeals"');
    expect(t).toMatch(
      /NOT EXISTS \(SELECT 1 FROM deals\s+WHERE workspace_id = \?::uuid AND pipeline_id = \?::uuid AND deleted_at IS NULL\) AS "noDeals"/,
    );
    expect(t).toMatch(/UPDATE pipelines SET deleted_at = \?::timestamptz, updated_at = \?::timestamptz/);
    expect(t).toMatch(/pipelines\.deleted_at IS NULL/);
    expect(t).not.toMatch(/UPDATE stages/);
  });

  // U5: a gate is a CONJUNCTION; a mutation AND -> OR must not survive (code review nit CRM-037)
  it.each(built)('%s: no fact is combined with OR', (_name, sql) => {
    const t = text(sql);
    const fact = '(?:f\\.)?(?:"(?:pipelineFound|stageFound|underLimit|nameFree|notLast|noDeals|stagesDistinct)"|found\\b|ok\\b)';
    expect(t).not.toMatch(new RegExp(`${fact}\\s+OR\\b|\\bOR\\s+${fact}`));
  });

  it('deleteStageSql: position NULL for the target, -1 for the following ones, refused for the last stage', () => {
    const t = text(deleteStageSql(WS, P, S, NOW));
    expect(t).toMatch(/position = CASE WHEN stages\.id = t\.id THEN NULL ELSE stages\.position - 1 END/);
    expect(t).toMatch(/"notLast"/);
    expect(t).toMatch(/\) > 1 AS "notLast"/);
  });

  it('restoreStageSql: back to the end (the number of active stages), gated by limit and name', () => {
    const t = text(restoreStageSql(WS, P, S, NOW));
    expect(t).toMatch(/position = f\.n/);
    expect(t).toMatch(/"underLimit" AND f\."nameFree"/);
  });

  it('reorderStagesSql: the ids must be exactly the active set (count, distinct, subset); positions are ordinality - 1; updated_at untouched', () => {
    const t = text(reorderStagesSql(WS, P, [S]));
    expect(t).toMatch(/unnest\(\?::uuid\[\]\) WITH ORDINALITY/);
    expect(t).toMatch(/count\(DISTINCT id\)/);
    expect(t).toMatch(/NOT EXISTS \(SELECT 1 FROM input i WHERE NOT EXISTS/);
    expect(t).toMatch(/SET position = i\.ord - 1/);
    expect(t).not.toMatch(/updated_at\s*=/);
  });

  it('restorePipelineSql: un-deletes only a deleted pipeline of the workspace, gated; the stages are only read', () => {
    const t = text(restorePipelineSql(WS, P, NOW));
    expect(t).toMatch(/pipelines\.deleted_at IS NOT NULL/);
    expect(t).toMatch(/f\.found AND f\."underLimit" AND f\."nameFree"/);
    expect(t).not.toMatch(/UPDATE stages/);
  });

  it('create/delete/restore stage write updated_at only for the row concerned; shifts do not touch it', () => {
    expect(text(createStageSql(WS, P, { name: 'N', type: 'open', position: 0 }, NOW))).not.toMatch(/SET[^)]*updated_at/);
    expect(text(deleteStageSql(WS, P, S, NOW))).toMatch(/updated_at = CASE WHEN stages\.id = t\.id THEN \?::timestamptz ELSE stages\.updated_at END/);
  });
});
