import { Prisma } from '../generated/prisma/client.js';
import {
  createPipelineSql,
  createStageSql,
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

/** `{ name, sql }`: the constant text of a statement with `?` where a parameter goes, and its bound values. */
const built: [string, Prisma.Sql, unknown[]][] = [
  ['createPipelineSql', createPipelineSql(WS, HOSTILE, STAGES, NOW), [WS, HOSTILE, NOW]],
  ['restorePipelineSql', restorePipelineSql(WS, P, NOW), [WS, P, NOW]],
  ['createStageSql', createStageSql(WS, P, { name: HOSTILE, type: 'won', position: 3 }, NOW), [WS, P, HOSTILE, 'won', 3, NOW]],
  ['deleteStageSql', deleteStageSql(WS, P, S, NOW), [WS, P, S, NOW]],
  ['restoreStageSql', restoreStageSql(WS, P, S, NOW), [WS, P, S, NOW]],
  ['reorderStagesSql', reorderStagesSql(WS, P, [S, P]), [WS, P, [S, P]]],
];
const text = (sql: Prisma.Sql) => sql.strings.join('?');

describe.each(built)('%s (AC11.21, R3)', (_name, sql, expectedValues) => {
  it('binds every value as a parameter: no value appears in the SQL text', () => {
    const t = text(sql);
    for (const v of [WS, P, S, HOSTILE, 'Sales']) expect(t).not.toContain(v);
    expect(t).not.toMatch(/\$\{|DROP TABLE/);
    for (const v of expectedValues) expect(sql.values).toContainEqual(v);
  });

  it('filters every table it reads or writes by workspace_id', () => {
    const t = text(sql);
    for (const table of ['pipelines', 'stages'] as const) {
      // every FROM/UPDATE/INSERT INTO of a table is followed by a workspace_id condition or value in the same statement part
      const uses = [...t.matchAll(new RegExp(`(?:FROM|UPDATE|JOIN)\\s+${table}\\b`, 'g'))].length;
      if (uses === 0) continue;
      const filters = [...t.matchAll(new RegExp(`${table}?\\.?workspace_id\\s*=\\s*\\?::uuid|workspace_id = \\?::uuid`, 'g'))].length;
      expect(filters, `${table} reads/writes vs workspace_id filters`).toBeGreaterThanOrEqual(uses);
    }
    expect(sql.values.filter((v) => v === WS).length).toBeGreaterThanOrEqual(1);
  });

  it('names the soft-delete state of every read of a table (deleted_at IS [NOT] NULL)', () => {
    const t = text(sql);
    expect(t).toMatch(/deleted_at IS (NOT )?NULL/);
  });

  it('is one statement without a semicolon', () => {
    expect(text(sql)).not.toContain(';');
  });
});

describe('statements: shape and gates', () => {
  it('createPipelineSql: gate on limit, name and distinct stage names; stages from unnest with ordinality - 1; limit as a parameter', () => {
    const sql = createPipelineSql(WS, 'N', STAGES, NOW);
    const t = text(sql);
    expect(t).toMatch(/WHERE "underLimit" AND "nameFree" AND "stagesDistinct"/);
    expect(t).toMatch(/unnest\(\?::text\[\], \?::stage_type\[\]\) WITH ORDINALITY/);
    expect(t).toMatch(/i\.ord - 1/);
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
