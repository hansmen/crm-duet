import { vi } from 'vitest';
import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { pipelineStagesLock } from './advisory-locks.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const ID = '11111111-1111-4111-8111-111111111111';
const HOSTILE = "x'; DROP TABLE deals;--";

function lockSql(...args: Parameters<typeof pipelineStagesLock> extends [unknown, ...infer R] ? R : never): Prisma.Sql {
  const executeRaw = vi.fn((sql: Prisma.Sql) => Promise.resolve(sql) as never);
  void pipelineStagesLock({ $executeRaw: executeRaw } as unknown as PrismaService, ...args);
  return executeRaw.mock.calls[0]![0];
}
const text = (sql: Prisma.Sql) => sql.strings.join('?');

describe('pipelineStagesLock (CRM-040 S0, D3, AC0.1)', () => {
  it.each([
    ['pipelineId', { pipelineId: ID }, 'SELECT id FROM pipelines WHERE workspace_id = ?::uuid AND id = ?::uuid'],
    ['stageId', { stageId: ID }, 'SELECT pipeline_id FROM stages WHERE workspace_id = ?::uuid AND id = ?::uuid'],
    ['dealId', { dealId: ID }, 'SELECT pipeline_id FROM deals WHERE workspace_id = ?::uuid AND id = ?::uuid'],
  ])('%s: the key is hashed in SQL from a row of THIS workspace; the same key text for all three sources', (_n, target, source) => {
    const sql = lockSql(WS, target);
    expect(text(sql)).toBe(`SELECT pg_advisory_xact_lock(?, hashtext(?::uuid::text || ':' || (${source})::text))`);
    expect(sql.values).toEqual([6137, WS, WS, ID]);
  });

  it('exclusive is the default; shared uses the shared function (and nothing else changes)', () => {
    expect(text(lockSql(WS, { pipelineId: ID }))).toContain('pg_advisory_xact_lock(');
    expect(text(lockSql(WS, { pipelineId: ID }, 'exclusive'))).toContain('pg_advisory_xact_lock(');
    const shared = lockSql(WS, { dealId: ID }, 'shared');
    expect(text(shared)).toMatch(/^SELECT pg_advisory_xact_lock_shared\(\?, hashtext\(/);
    expect(shared.values).toEqual([6137, WS, WS, ID]);
  });

  it('no id reaches the SQL text (only the two constant function names are raw); every value is a parameter', () => {
    for (const mode of ['exclusive', 'shared'] as const) {
      const sql = lockSql(WS, { stageId: HOSTILE }, mode);
      expect(text(sql)).not.toContain('DROP');
      expect(text(sql)).not.toContain(WS);
      expect(sql.values).toContain(HOSTILE);
      expect(text(sql)).not.toMatch(/\$\{|;/);
    }
  });

  it('no deleted_at condition on purpose: restore must be able to read the deleted row', () => {
    for (const target of [{ pipelineId: ID }, { stageId: ID }, { dealId: ID }]) {
      expect(text(lockSql(WS, target))).not.toContain('deleted_at');
    }
  });
});
