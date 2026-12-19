import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import { isActorStatement } from '../../test/support/audit-fake.js';
import { expectScopedCalls, guardedPrisma, type PrismaCall } from '../../test/support/prisma-fake.js';
import { Prisma } from '../generated/prisma/client.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { DEFAULT_PIPELINE } from './default-pipeline.js';
import { PIPELINE_NAME_UNIQUE } from './pipelines.constants.js';
import { CreatePipelineBody, ListPipelinesQuery, UpdatePipelineBody } from './pipelines.schemas.js';
import { PipelinesService } from './pipelines.service.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';
const member: WorkspaceContext = { workspaceId: WS, role: 'member', userId: '00000000-0000-4000-8000-0000000000aa' };
const admin: WorkspaceContext = { workspaceId: WS, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
const T0 = new Date('2026-12-14T10:00:00.000Z');
const row = { id: ID, name: 'Sales', createdAt: T0, updatedAt: T0, deletedAt: null };
const stageRow = { id: SID, pipelineId: ID, name: 'Lead', type: 'open', position: 0, createdAt: T0, updatedAt: T0, deletedAt: null };
const json = (r: Record<string, unknown>) => ({ ...r, createdAt: T0.toISOString(), updatedAt: T0.toISOString() });
const FACTS_OK = { underLimit: true, nameFree: true, stagesDistinct: true, pipeline: json(row), stages: [json(stageRow)] };

const p2002 = (index: string, code = 'P2002') =>
  new Prisma.PrismaClientKnownRequestError('dup', {
    code,
    clientVersion: 'test',
    meta: { driverAdapterError: { cause: { originalCode: '23505', constraint: { index } } } },
  });

/**
 * `prisma.pipeline` and `prisma.stage` are recording fakes behind the guarded Proxy; `$transaction`, `$queryRaw` and
 * `$executeRaw` are the ONLY raw members allowed: each raw statement is checked in pipeline-statements.spec.ts
 * (workspace_id and every value as a parameter).
 */
function setup() {
  const pipeline: Record<string, unknown> = { findMany: [row], count: 1, findFirst: row, updateManyAndReturn: [row], updateMany: { count: 1 } };
  const stage: Record<string, unknown> = { findMany: [stageRow] };
  const locks: { sql: unknown; promise: Promise<number> }[] = [];
  const raw = { queryRaw: vi.fn().mockResolvedValue([FACTS_OK]) };
  const transaction = vi.fn(async (ops: Promise<unknown>[], _options?: unknown) => Promise.all(ops));
  const allow = {
    $transaction: transaction,
    $queryRaw: (sql: unknown) => {
      calls.push({ model: '$queryRaw', method: 'sql', args: sql });
      return raw.queryRaw(sql);
    },
    // the lock promises, in call order: `ops[0]` of a batch must be one of them (checked by identity)
    $executeRaw: (sql: unknown) => {
      if (isActorStatement(sql)) return Promise.resolve(1); // auditActor, the first statement of every batch (CRM-046)
      const p = Promise.resolve(1);
      locks.push({ sql, promise: p });
      return p;
    },
  };
  const { prisma, calls, delegates } = guardedPrisma({ pipeline, stage }, { allow });
  return { service: new PipelinesService(prisma), calls: calls as PrismaCall[], pipeline, stage, raw, transaction, delegates, locks };
}
/** The model calls only: `$queryRaw` entries are not Prisma delegate calls (the guard walks delegates). */
const modelCalls = (calls: PrismaCall[]) => calls.filter((c) => !c.model.startsWith('$'));
const query = (q: Record<string, unknown> = {}) => ListPipelinesQuery.parse(q);

describe('PipelinesService tenant guard (ADR 0006/0007/0008, AC11.21)', () => {
  const invocations: [string, (s: PipelinesService) => Promise<unknown>, (h: ReturnType<typeof setup>) => void][] = [
    ['list', (s) => s.list(member, query()), () => undefined],
    ['list deleted=only', (s) => s.list(admin, query({ deleted: 'only' })), () => undefined],
    ['get', (s) => s.get(member, ID), () => undefined],
    ['rename', (s) => s.rename(admin, ID, UpdatePipelineBody.parse({ name: 'X' })), () => undefined],
    ['remove', (s) => s.remove(admin, ID), (h) => h.raw.queryRaw.mockResolvedValue([{ found: true, noDeals: true }])],
    ['create', (s) => s.create(admin, CreatePipelineBody.parse({ name: 'X' })), () => undefined],
    ['restore', (s) => s.restore(admin, ID), (h) => h.raw.queryRaw.mockResolvedValue([{ found: true, underLimit: true, nameFree: true, pipeline: json(row), stages: [] }])],
  ];

  it.each(invocations)('%s: every Prisma model call is scoped to the workspace and names a deletedAt state', async (name, run, prepare) => {
    const h = setup();
    prepare(h);
    await run(h.service);
    const calls = modelCalls(h.calls);
    if (calls.length > 0) expectScopedCalls(calls, WS, name);
  });

  it('the stage read of a view is ONE scoped findMany with the pipeline ids, and none for an empty page', async () => {
    const h = setup();
    h.pipeline.findMany = [row, { ...row, id: ID2 }];
    await h.service.list(member, query());
    const reads = h.calls.filter((c) => c.model === 'stage');
    expect(reads).toHaveLength(1);
    expect(reads[0]!.args.where).toEqual({ workspaceId: WS, deletedAt: null, pipelineId: { in: [ID, ID2] } });
    expect(reads[0]!.args.orderBy).toEqual([{ pipelineId: 'asc' }, { position: 'asc' }]);
    const empty = setup();
    empty.pipeline.findMany = [];
    empty.pipeline.count = 0;
    await expect(empty.service.list(member, query())).resolves.toEqual({ items: [], total: 0, limit: 20, offset: 0 });
    expect(empty.calls.filter((c) => c.model === 'stage')).toHaveLength(0);
    expectScopedCalls(reads, WS, 'stage read');
  });

  it('the guard rejects what the service must not use', () => {
    const { prisma } = guardedPrisma({ pipeline: {}, stage: {} });
    expect(() => (prisma as any).membership).toThrow(/Unexpected prisma\.membership access/);
    expect(() => (prisma as any).$transaction).toThrow(/Unexpected prisma\.\$transaction access/);
    expect(() => (prisma as any).pipeline.findUnique({})).toThrow(/Unexpected prisma\.pipeline\.findUnique call/);
  });
});

describe('PipelinesService reads', () => {
  it('list: the trash needs admin (403 before the database), orders and states differ', async () => {
    const h = setup();
    await expect(h.service.list(member, query({ deleted: 'only' }))).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.calls).toHaveLength(0);
    await expect(h.service.list(member, query())).resolves.toMatchObject({ total: 1, limit: 20, offset: 0 });
    expect(h.calls[0]!.args).toMatchObject({ where: { workspaceId: WS, deletedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: 0, take: 20 });
    const t = setup();
    await t.service.list(admin, query({ deleted: 'only' }));
    expect(t.calls[0]!.args).toMatchObject({ where: { workspaceId: WS, deletedAt: { not: null } }, orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }] });
  });

  it('list: limit/offset reach skip/take, total comes from a count with the SAME scoped where, the envelope echoes them', async () => {
    const h = setup();
    h.pipeline.count = 137;
    await expect(h.service.list(admin, query({ deleted: 'only', limit: '100', offset: '40' }))).resolves.toMatchObject({
      total: 137,
      limit: 100,
      offset: 40,
    });
    const find = h.calls.find((c) => c.method === 'findMany')!;
    const count = h.calls.find((c) => c.method === 'count')!;
    expect(find.args).toMatchObject({ skip: 40, take: 100 });
    expect(count.args).toEqual({ where: find.args.where });
    expectScopedCalls([find, count], WS, 'trash page');
  });

  it('get: a view with the stages; null is a 404 Pipeline not found', async () => {
    const h = setup();
    const view = await h.service.get(member, ID);
    expect(view).toMatchObject({ id: ID, name: 'Sales', deletedAt: null, createdAt: T0.toISOString() });
    expect(view.stages).toEqual([{ ...stageRow, createdAt: T0.toISOString(), updatedAt: T0.toISOString() }]);
    h.pipeline.findFirst = null;
    await expect(h.service.get(member, ID)).rejects.toEqual(new NotFoundException('Pipeline not found'));
  });
});

describe('PipelinesService writes (facts of the statement -> errors, BR12)', () => {
  it('create: the view comes from the rows of the statement; one batch [lock, statement] at READ COMMITTED', async () => {
    const h = setup();
    const view = await h.service.create(admin, CreatePipelineBody.parse({ name: 'X' }));
    expect(view).toMatchObject({ id: ID, name: 'Sales' });
    expect(view.stages).toHaveLength(1);
    const [ops, options] = h.transaction.mock.calls[0]!;
    expect(ops).toHaveLength(3); // [auditActor, lock, statement]
    expect(ops[1]).toBe(h.locks[0]!.promise); // the lock itself is the FIRST element of the batch
    expect(options).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    // the statement carries the default template when the body has no stages
    const sql = h.raw.queryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.values).toContainEqual(DEFAULT_PIPELINE.stages.map((s) => s.name));
  });

  it('create: own stages replace the template', async () => {
    const h = setup();
    await h.service.create(admin, CreatePipelineBody.parse({ name: 'X', stages: [{ name: 'A' }, { name: 'B', type: 'won' }] }));
    const sql = h.raw.queryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.values).toContainEqual(['A', 'B']);
    expect(sql.values).toContainEqual(['open', 'won']);
  });

  it('create: limit before name (409), then distinct stage names (400)', async () => {
    const h = setup();
    h.raw.queryRaw.mockResolvedValue([{ ...FACTS_OK, underLimit: false, nameFree: false, pipeline: null, stages: null }]);
    await expect(h.service.create(admin, CreatePipelineBody.parse({ name: 'X' }))).rejects.toEqual(
      new ConflictException('Pipeline limit reached: at most 10 active pipelines'),
    );
    h.raw.queryRaw.mockResolvedValue([{ ...FACTS_OK, nameFree: false, pipeline: null, stages: null }]);
    await expect(h.service.create(admin, CreatePipelineBody.parse({ name: 'X' }))).rejects.toEqual(new ConflictException('Pipeline name already exists'));
    h.raw.queryRaw.mockResolvedValue([{ ...FACTS_OK, stagesDistinct: false, pipeline: null, stages: null }]);
    const err = await h.service.create(admin, CreatePipelineBody.parse({ name: 'X' })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({ message: ['stages: must not contain duplicate names'] });
  });

  it('create: a unique violation of the active-name index (P2010 from the raw statement) is the name 409; any other error is rethrown', async () => {
    const h = setup();
    h.transaction.mockRejectedValueOnce(p2002(PIPELINE_NAME_UNIQUE, 'P2010'));
    await expect(h.service.create(admin, CreatePipelineBody.parse({ name: 'X' }))).rejects.toEqual(new ConflictException('Pipeline name already exists'));
    const other = p2002('some_other_key', 'P2010');
    h.transaction.mockRejectedValueOnce(other);
    await expect(h.service.create(admin, CreatePipelineBody.parse({ name: 'X' }))).rejects.toBe(other);
    const boom = new Error('boom');
    h.transaction.mockRejectedValueOnce(boom);
    await expect(h.service.create(admin, CreatePipelineBody.parse({ name: 'X' }))).rejects.toBe(boom);
  });

  it('rename: lock first in the batch; an empty result is 404; P2002 of the name index is 409 and nothing else is', async () => {
    const h = setup();
    await expect(h.service.rename(admin, ID, UpdatePipelineBody.parse({ name: 'N' }))).resolves.toMatchObject({ id: ID });
    const [ops, options] = h.transaction.mock.calls[0]!;
    expect(ops).toHaveLength(3); // [auditActor, lock, statement]
    expect(ops[1]).toBe(h.locks[0]!.promise); // the lock itself is the FIRST element of the batch
    expect(options).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    expect(h.calls[0]!.args).toEqual({ where: { workspaceId: WS, deletedAt: null, id: ID }, data: { name: 'N' }, select: expect.any(Object) });
    h.pipeline.updateManyAndReturn = [];
    await expect(h.service.rename(admin, ID, UpdatePipelineBody.parse({ name: 'N' }))).rejects.toEqual(new NotFoundException('Pipeline not found'));
    h.pipeline.updateManyAndReturn = () => {
      throw p2002(PIPELINE_NAME_UNIQUE);
    };
    await expect(h.service.rename(admin, ID, UpdatePipelineBody.parse({ name: 'N' }))).rejects.toEqual(new ConflictException('Pipeline name already exists'));
    const other = p2002('another_key');
    h.pipeline.updateManyAndReturn = () => {
      throw other;
    };
    await expect(h.service.rename(admin, ID, UpdatePipelineBody.parse({ name: 'N' }))).rejects.toBe(other);
  });

  it('remove: batch [pipelineStagesLock exclusive, deletePipelineSql] at READ COMMITTED; 404 before 409 has deals', async () => {
    const h = setup();
    h.raw.queryRaw.mockResolvedValue([{ found: true, noDeals: true }]);
    await expect(h.service.remove(admin, ID)).resolves.toBeUndefined();
    const [ops, options] = h.transaction.mock.calls[0]!;
    expect(ops).toHaveLength(3); // [auditActor, lock, statement]
    expect(ops[1]).toBe(h.locks[0]!.promise);
    expect(options).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    const lock = h.locks[0]!.sql as Prisma.Sql;
    expect(lock.strings.join('?')).toContain('pg_advisory_xact_lock(');
    expect(lock.strings.join('?')).not.toContain('_shared');
    expect(lock.values).toEqual([6137, WS, WS, ID]);
    expect(h.calls.filter((c) => !c.model.startsWith('$'))).toHaveLength(0); // no model call: one statement
    h.raw.queryRaw.mockResolvedValue([{ found: false, noDeals: true }]);
    await expect(h.service.remove(admin, ID)).rejects.toEqual(new NotFoundException('Pipeline not found'));
    h.raw.queryRaw.mockResolvedValue([{ found: false, noDeals: false }]);
    await expect(h.service.remove(admin, ID)).rejects.toEqual(new NotFoundException('Pipeline not found'));
    h.raw.queryRaw.mockResolvedValue([{ found: true, noDeals: false }]);
    await expect(h.service.remove(admin, ID)).rejects.toEqual(new ConflictException('Pipeline has deals'));
  });

  it('restore: 404 first, then limit, then name (BR12); success returns the pipeline and its active stages', async () => {
    const h = setup();
    const facts = (f: object) => h.raw.queryRaw.mockResolvedValue([{ found: true, underLimit: true, nameFree: true, pipeline: json(row), stages: [json(stageRow)], ...f }]);
    facts({ found: false, underLimit: false, nameFree: false, pipeline: null, stages: null });
    await expect(h.service.restore(admin, ID)).rejects.toEqual(new NotFoundException('Pipeline not found'));
    facts({ underLimit: false, nameFree: false });
    await expect(h.service.restore(admin, ID)).rejects.toEqual(new ConflictException('Pipeline limit reached: at most 10 active pipelines'));
    facts({ nameFree: false });
    await expect(h.service.restore(admin, ID)).rejects.toEqual(new ConflictException('Pipeline name already exists'));
    facts({});
    const view = await h.service.restore(admin, ID);
    expect(view.stages).toHaveLength(1);
    expect(view.deletedAt).toBeNull();
  });
});
