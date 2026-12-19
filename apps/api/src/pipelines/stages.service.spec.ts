import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import { isActorStatement } from '../../test/support/audit-fake.js';
import { expectScopedCalls, guardedPrisma, type PrismaCall } from '../../test/support/prisma-fake.js';
import { Prisma } from '../generated/prisma/client.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { STAGE_NAME_UNIQUE } from './pipelines.constants.js';
import { CreateStageBody, ListStagesQuery, ReorderStagesBody, UpdateStageBody } from './pipelines.schemas.js';
import { StagesService } from './stages.service.js';

const WS = '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e';
const P = '11111111-1111-4111-8111-111111111111';
const S = '33333333-3333-4333-8333-333333333333';
const member: WorkspaceContext = { workspaceId: WS, role: 'member', userId: '00000000-0000-4000-8000-0000000000aa' };
const admin: WorkspaceContext = { workspaceId: WS, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
const T0 = new Date('2026-12-14T10:00:00.000Z');
const stageRow = { id: S, pipelineId: P, name: 'Lead', type: 'open', position: 0, createdAt: T0, updatedAt: T0, deletedAt: null };
const stageJson = { ...stageRow, createdAt: T0.toISOString(), updatedAt: T0.toISOString() };
const view = { ...stageJson };

const p2002 = (index: string) =>
  new Prisma.PrismaClientKnownRequestError('dup', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { driverAdapterError: { cause: { originalCode: '23505', constraint: { index } } } },
  });

function setup() {
  const pipeline: Record<string, unknown> = { findFirst: { id: P } };
  const stage: Record<string, unknown> = { findMany: [stageRow], count: 1, updateManyAndReturn: [stageRow] };
  const queryRaw = vi.fn().mockResolvedValue([]);
  const transaction = vi.fn(async (ops: Promise<unknown>[], _options?: unknown) => Promise.all(ops));
  const executeRaw = vi.fn((..._tagged: unknown[]) => Promise.resolve(1));
  const { prisma, calls } = guardedPrisma(
    { pipeline, stage },
    { allow: { $transaction: transaction, $queryRaw: queryRaw, $executeRaw: executeRaw } },
  );
  return { service: new StagesService(prisma), calls: calls as PrismaCall[], pipeline, stage, queryRaw, transaction, executeRaw };
}
const query = (q: Record<string, unknown> = {}) => ListStagesQuery.parse(q);
const lastSql = (h: ReturnType<typeof setup>) => h.queryRaw.mock.calls.at(-1)![0] as Prisma.Sql;

describe('StagesService tenant guard (T5, ADR 0007/0008, AC11.21)', () => {
  const invocations: [string, (s: StagesService) => Promise<unknown>, (h: ReturnType<typeof setup>) => void][] = [
    ['list', (s) => s.list(member, P, query()), () => undefined],
    ['list deleted=only', (s) => s.list(admin, P, query({ deleted: 'only' })), () => undefined],
    ['update', (s) => s.update(admin, P, S, UpdateStageBody.parse({ name: 'X' })), () => undefined],
    ['update (error path: pipeline lookup)', async (s) => {
      await expect(s.update(admin, P, S, UpdateStageBody.parse({ name: 'X' }))).rejects.toEqual(new NotFoundException('Stage not found'));
    }, (h) => { h.stage.updateManyAndReturn = []; }],
    ['update (error path: pipeline missing)', async (s) => {
      await expect(s.update(admin, P, S, UpdateStageBody.parse({ name: 'X' }))).rejects.toEqual(new NotFoundException('Pipeline not found'));
    }, (h) => { h.stage.updateManyAndReturn = []; h.pipeline.findFirst = null; }],
  ];

  it.each(invocations)('%s: every Prisma model call is scoped to the workspace and names a deletedAt state', async (name, run, prepare) => {
    const h = setup();
    prepare(h);
    await run(h.service);
    expectScopedCalls(h.calls, WS, name);
  });

  it('PATCH carries the pipeline in the filter: stage id AND pipelineId AND an active pipeline of the workspace (T5)', async () => {
    const h = setup();
    await h.service.update(admin, P, S, UpdateStageBody.parse({ name: 'X', type: 'won' }));
    expect(h.calls[0]!.args.where).toEqual({
      workspaceId: WS, deletedAt: null, id: S, pipelineId: P, pipeline: { is: { workspaceId: WS, deletedAt: null } },
    });
    expect(h.calls[0]!.args.data).toEqual({ name: 'X', type: 'won' });
    const only = setup();
    await only.service.update(admin, P, S, UpdateStageBody.parse({ type: 'lost' }));
    expect(only.calls[0]!.args.data).toEqual({ type: 'lost' }); // absent keys are not written
  });

  it('every write is a batch [pipelineStagesLock, statement] at READ COMMITTED; a read is not', async () => {
    const h = setup();
    h.queryRaw.mockResolvedValue([{ pipelineFound: true, underLimit: true, nameFree: true, stage: stageJson }]);
    await h.service.create(admin, P, CreateStageBody.parse({ name: 'X' }));
    h.queryRaw.mockResolvedValue([{ pipelineFound: true, stageFound: true, noDeals: true, notLast: true }]);
    await h.service.remove(admin, P, S);
    h.queryRaw.mockResolvedValue([{ pipelineFound: true, stageFound: true, underLimit: true, nameFree: true, stage: stageJson }]);
    await h.service.restore(admin, P, S);
    h.queryRaw.mockResolvedValue([{ pipelineFound: true, ok: true, stages: [stageJson] }]);
    await h.service.reorder(admin, P, ReorderStagesBody.parse({ stageIds: [S] }));
    await h.service.update(admin, P, S, UpdateStageBody.parse({ name: 'X' }));
    expect(h.transaction).toHaveBeenCalledTimes(5);
    // the lock is the FIRST element of every batch, keyed by the workspace AND the pipeline (security review #2)
    const locks = (h.executeRaw.mock.calls as [Prisma.Sql][]).filter(([sql]) => !isActorStatement(sql));
    expect(locks).toHaveLength(5);
    for (const [sql] of locks) {
      // CRM-040 S0: the key is read in SQL from the pipeline's OWN row of this workspace; EXCLUSIVE for stage writes
      expect(sql.strings.join('?')).toBe(
        "SELECT pg_advisory_xact_lock(?, hashtext(?::uuid::text || ':' || (SELECT id FROM pipelines WHERE workspace_id = ?::uuid AND id = ?::uuid)::text))",
      );
      expect(sql.values).toEqual([6137, WS, WS, P]);
    }
    for (const [ops, options] of h.transaction.mock.calls) {
      expect(ops).toHaveLength(3); // [auditActor, lock, statement]
      expect(options).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    }
    h.transaction.mockClear();
    await h.service.list(member, P, query());
    expect(h.transaction).not.toHaveBeenCalled();
  });
});

describe('StagesService list', () => {
  it('403 for the trash of a member before any query; the pipeline is checked (404) before the stages are read', async () => {
    const h = setup();
    await expect(h.service.list(member, P, query({ deleted: 'only' }))).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.calls).toHaveLength(0);
    h.pipeline.findFirst = null;
    await expect(h.service.list(member, P, query())).rejects.toEqual(new NotFoundException('Pipeline not found'));
    expect(h.calls.map((c) => c.model)).toEqual(['pipeline']);
  });

  it('active stages by position, the trash by deletedAt desc; views carry ISO dates', async () => {
    const h = setup();
    await expect(h.service.list(member, P, query())).resolves.toEqual({ items: [view], total: 1, limit: 20, offset: 0 });
    expect(h.calls[1]!.args).toMatchObject({ where: { workspaceId: WS, deletedAt: null, pipelineId: P }, orderBy: [{ position: 'asc' }], skip: 0, take: 20 });
    const t = setup();
    await t.service.list(admin, P, query({ deleted: 'only' }));
    expect(t.calls[1]!.args).toMatchObject({ where: { workspaceId: WS, deletedAt: { not: null }, pipelineId: P }, orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }] });
  });

  it('list: limit/offset reach skip/take, total comes from a count with the SAME scoped where, the envelope echoes them', async () => {
    const h = setup();
    h.stage.count = 250;
    await expect(h.service.list(admin, P, query({ deleted: 'only', limit: '100', offset: '200' }))).resolves.toMatchObject({
      total: 250,
      limit: 100,
      offset: 200,
    });
    const find = h.calls.find((c) => c.method === 'findMany')!;
    const count = h.calls.find((c) => c.method === 'count')!;
    expect(find.args).toMatchObject({ skip: 200, take: 100 });
    expect(count.args).toEqual({ where: find.args.where });
    expectScopedCalls([find, count], WS, 'trash page');
  });
});

describe('StagesService facts -> errors', () => {
  it('create: pipeline 404, then limit 409, then name 409 (BR12); success is the row of the statement', async () => {
    const h = setup();
    const facts = (f: object) => h.queryRaw.mockResolvedValue([{ pipelineFound: true, underLimit: true, nameFree: true, stage: stageJson, ...f }]);
    const body = CreateStageBody.parse({ name: 'X', position: 2 });
    facts({ pipelineFound: false, underLimit: false, nameFree: false, stage: null });
    await expect(h.service.create(admin, P, body)).rejects.toEqual(new NotFoundException('Pipeline not found'));
    facts({ underLimit: false, nameFree: false, stage: null });
    await expect(h.service.create(admin, P, body)).rejects.toEqual(new ConflictException('Stage limit reached: at most 20 active stages per pipeline'));
    facts({ nameFree: false, stage: null });
    await expect(h.service.create(admin, P, body)).rejects.toEqual(new ConflictException('Stage name already exists'));
    facts({});
    await expect(h.service.create(admin, P, body)).resolves.toEqual(view);
    expect(lastSql(h).values).toEqual(expect.arrayContaining([WS, P, 'X', 2]));
  });

  it('remove: pipeline 404, stage 404, "has deals" 409 before last-stage 409 (AC6.3)', async () => {
    const h = setup();
    const facts = (f: object) => h.queryRaw.mockResolvedValue([{ pipelineFound: true, stageFound: true, noDeals: true, notLast: true, ...f }]);
    facts({ pipelineFound: false });
    await expect(h.service.remove(admin, P, S)).rejects.toEqual(new NotFoundException('Pipeline not found'));
    facts({ stageFound: false });
    await expect(h.service.remove(admin, P, S)).rejects.toEqual(new NotFoundException('Stage not found'));
    facts({ noDeals: false, notLast: false });
    await expect(h.service.remove(admin, P, S)).rejects.toEqual(new ConflictException('Stage has deals'));
    facts({ notLast: false });
    await expect(h.service.remove(admin, P, S)).rejects.toEqual(new ConflictException('Pipeline must keep at least one stage'));
    facts({});
    await expect(h.service.remove(admin, P, S)).resolves.toBeUndefined();
  });

  it('restore: pipeline 404, stage 404, limit 409 before name 409', async () => {
    const h = setup();
    const facts = (f: object) => h.queryRaw.mockResolvedValue([{ pipelineFound: true, stageFound: true, underLimit: true, nameFree: true, stage: stageJson, ...f }]);
    facts({ pipelineFound: false });
    await expect(h.service.restore(admin, P, S)).rejects.toEqual(new NotFoundException('Pipeline not found'));
    facts({ stageFound: false });
    await expect(h.service.restore(admin, P, S)).rejects.toEqual(new NotFoundException('Stage not found'));
    facts({ underLimit: false, nameFree: false });
    await expect(h.service.restore(admin, P, S)).rejects.toEqual(new ConflictException('Stage limit reached: at most 20 active stages per pipeline'));
    facts({ nameFree: false });
    await expect(h.service.restore(admin, P, S)).rejects.toEqual(new ConflictException('Stage name already exists'));
    facts({});
    await expect(h.service.restore(admin, P, S)).resolves.toEqual(view);
  });

  it('reorder: pipeline 404; a mismatch is ONE 400 whatever the reason; success returns the rows of the statement', async () => {
    const h = setup();
    const body = ReorderStagesBody.parse({ stageIds: [S] });
    h.queryRaw.mockResolvedValue([{ pipelineFound: false, ok: false, stages: null }]);
    await expect(h.service.reorder(admin, P, body)).rejects.toEqual(new NotFoundException('Pipeline not found'));
    h.queryRaw.mockResolvedValue([{ pipelineFound: true, ok: false, stages: null }]);
    const err = await h.service.reorder(admin, P, body).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      statusCode: 400,
      message: ['stageIds: must list every active stage of the pipeline exactly once; reload the stages and retry'],
    });
    h.queryRaw.mockResolvedValue([{ pipelineFound: true, ok: true, stages: [stageJson] }]);
    await expect(h.service.reorder(admin, P, body)).resolves.toEqual({ items: [view] });
    expect(lastSql(h).values).toEqual(expect.arrayContaining([WS, P, [S]]));
  });

  it('update: P2002 of the stage-name index is 409, anything else is rethrown; an empty result is 404 Pipeline before 404 Stage', async () => {
    const h = setup();
    h.stage.updateManyAndReturn = () => {
      throw p2002(STAGE_NAME_UNIQUE);
    };
    await expect(h.service.update(admin, P, S, UpdateStageBody.parse({ name: 'X' }))).rejects.toEqual(new ConflictException('Stage name already exists'));
    const other = p2002('other_key');
    h.stage.updateManyAndReturn = () => {
      throw other;
    };
    await expect(h.service.update(admin, P, S, UpdateStageBody.parse({ name: 'X' }))).rejects.toBe(other);
    h.stage.updateManyAndReturn = [];
    await expect(h.service.update(admin, P, S, UpdateStageBody.parse({ name: 'X' }))).rejects.toEqual(new NotFoundException('Stage not found'));
    h.pipeline.findFirst = null;
    await expect(h.service.update(admin, P, S, UpdateStageBody.parse({ name: 'X' }))).rejects.toEqual(new NotFoundException('Pipeline not found'));
  });

  it('a database failure is not swallowed (a 500)', async () => {
    const h = setup();
    const boom = new Error('boom');
    h.transaction.mockRejectedValueOnce(boom);
    await expect(h.service.remove(admin, P, S)).rejects.toBe(boom);
  });
});
