import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { pipelineStagesLock } from '../../src/common/advisory-locks.js';
import { CreatePipelineBody, CreateStageBody, ReorderStagesBody, UpdatePipelineBody } from '../../src/pipelines/pipelines.schemas.js';
import { PipelinesService } from '../../src/pipelines/pipelines.service.js';
import { StagesService } from '../../src/pipelines/stages.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import type { WorkspaceContext } from '../../src/workspaces/workspace-context.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';
import { invariantViolations, seedPipeline } from '../support/pipelines.js';

const ROUNDS = 10;
const STAGE_LIMIT = 'Stage limit reached: at most 20 active stages per pipeline';
const PIPELINE_LIMIT = 'Pipeline limit reached: at most 10 active pipelines';

/**
 * The races of CRM-037 S12 (AC12.1-12.15, 12.17) against PostgreSQL through the services: advisory lock + gated CTE
 * (ADR 0008). Every scenario runs ROUNDS times on fresh data; after EVERY round the SQL invariants I1-I6 must hold
 * (dense positions, >= 1 stage, limits, unique names, one workspace per stage) and any outcome other than the
 * documented ones (a result, 400/404/409) fails the test - a raw Prisma error would be a 500.
 */
describe('pipelines and stages races against PostgreSQL (CRM-037, ADR 0008)', () => {
  let prisma: PrismaService;
  let pipelines: PipelinesService;
  let stages: StagesService;
  let ctx: WorkspaceContext;
  let workspaceId: string;

  beforeAll(() => {
    prisma = createTestPrisma();
    pipelines = new PipelinesService(prisma);
    stages = new StagesService(prisma);
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    workspaceId = (await prisma.workspace.create({ data: { name: 'W' } })).id;
    ctx = { workspaceId, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
  });

  const settle = (promises: Promise<unknown>[]) => Promise.allSettled(promises);
  const ok = <T>(rs: PromiseSettledResult<T>[]) => rs.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  const reasons = (rs: PromiseSettledResult<unknown>[]) => rs.flatMap((r) => (r.status === 'rejected' ? [r.reason as Error] : []));
  const messageOf = (e: Error) => (e instanceof BadRequestException ? String((e.getResponse() as { message: unknown }).message) : e.message);
  /** Every rejection is a documented HTTP error (a raw Prisma error would be a 500). */
  const onlyHttp = (rs: PromiseSettledResult<unknown>[]) => {
    for (const e of reasons(rs)) {
      expect(e instanceof ConflictException || e instanceof NotFoundException || e instanceof BadRequestException, String(e)).toBe(true);
    }
  };
  const expectInvariants = async () => expect(await invariantViolations(prisma)).toEqual([]);
  const names = (n: number, prefix = 'S') => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
  /** A fresh pipeline (everything of the workspace is wiped first) with `n` active stages. */
  const fresh = async (n: number, extra: string[] = []) => {
    await prisma.stage.deleteMany({ where: { workspaceId } });
    await prisma.pipeline.deleteMany({ where: { workspaceId } });
    const p = await seedPipeline(prisma, workspaceId, 'Main', names(n));
    for (const [i, name] of extra.entries()) {
      await prisma.stage.create({ data: { workspaceId, pipelineId: p.id, name, position: null, deletedAt: new Date(1_000 + i) } });
    }
    return p;
  };
  const createStage = (p: string, name: string, position?: number) => stages.create(ctx, p, CreateStageBody.parse({ name, position }));
  const order = (p: string, ids: string[]) => stages.reorder(ctx, p, ReorderStagesBody.parse({ stageIds: ids }));
  const activeIds = async (p: string) => (await prisma.stage.findMany({ where: { pipelineId: p, deletedAt: null }, orderBy: { position: 'asc' } })).map((s) => s.id);
  const activeNames = async (p: string) => (await prisma.stage.findMany({ where: { pipelineId: p, deletedAt: null }, orderBy: { position: 'asc' } })).map((s) => s.name);
  const createPipeline = (name: string) => pipelines.create(ctx, CreatePipelineBody.parse({ name }));
  const activePipelines = () => prisma.pipeline.count({ where: { workspaceId, deletedAt: null } });
  const shuffle = <T>(a: T[], seed: number): T[] => {
    const out = [...a];
    for (let i = out.length - 1; i > 0; i--) {
      const j = (seed * 7 + i * 13) % (i + 1);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };

  it('AC12.1 AC12.17 ten parallel creates at the end: all 201, ten different positions 5..14', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh(5);
      const results = await settle(names(10, 'N').map((n) => createStage(p.id, n)));
      expect(ok(results)).toHaveLength(10);
      expect((ok(results) as { position: number }[]).map((s) => s.position).sort((a, b) => a - b)).toEqual(Array.from({ length: 10 }, (_, i) => i + 5));
      expect(await prisma.stage.count({ where: { pipelineId: p.id } })).toBe(15);
      await expectInvariants();
    }
  });

  it('AC12.2 17 active + ten parallel creates: exactly 3 succeed, 7 are the stage limit 409; never 21', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh(17);
      const results = await settle(names(10, 'N').map((n) => createStage(p.id, n)));
      expect(ok(results)).toHaveLength(3);
      expect(reasons(results)).toHaveLength(7);
      for (const e of reasons(results)) expect(e).toBeInstanceOf(ConflictException);
      for (const e of reasons(results)) expect(e.message).toBe(STAGE_LIMIT);
      expect(await prisma.stage.count({ where: { pipelineId: p.id, deletedAt: null } })).toBe(20);
      await expectInvariants();
    }
  });

  it('AC12.3 eight parallel creates at position 0: all 201, positions are 0..10 unique', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh(3);
      const results = await settle(names(8, 'N').map((n) => createStage(p.id, n, 0)));
      expect(ok(results)).toHaveLength(8);
      onlyHttp(results);
      expect(await prisma.stage.count({ where: { pipelineId: p.id, deletedAt: null } })).toBe(11);
      await expectInvariants();
    }
  });

  it('AC12.4 six parallel creates of one name in different case: exactly one 201, five name 409', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh(3);
      const results = await settle(['Dup', 'dup', 'DUP', 'dUp', 'Dup', 'DUp'].map((n) => createStage(p.id, n)));
      expect(ok(results)).toHaveLength(1);
      for (const e of reasons(results)) expect(e).toBeInstanceOf(ConflictException);
      for (const e of reasons(results)) expect(e.message).toBe('Stage name already exists');
      expect(reasons(results)).toHaveLength(5);
      await expectInvariants();
    }
  });

  it('AC12.5 reorder vs create: (a) reorder 200 then the new stage, or (b) create first and reorder 400; never 500, never a hole', async () => {
    // Both interleavings are valid and neither is guaranteed in a run, so only what holds in EVERY round is asserted.
    for (let round = 0; round < ROUNDS * 2; round++) {
      const p = await fresh(4);
      const ids = await activeIds(p.id);
      const wanted = shuffle(ids, round);
      const [o, c] = await settle([order(p.id, wanted), createStage(p.id, 'Added')]);
      expect(c!.status).toBe('fulfilled');
      if (o!.status === 'fulfilled') {
        expect((await activeIds(p.id)).slice(0, 4)).toEqual(wanted);
      } else {
        expect((o as PromiseRejectedResult).reason).toBeInstanceOf(BadRequestException);
        expect(messageOf((o as PromiseRejectedResult).reason)).toMatch(/^stageIds/);
      }
      expect(await prisma.stage.count({ where: { pipelineId: p.id, name: 'Added' } })).toBe(1);
      await expectInvariants();
    }
  });

  it('AC12.6 two parallel reorders: both 200, the final order is EXACTLY one of the two lists', async () => {
    for (let round = 0; round < ROUNDS * 3; round++) {
      const p = await fresh(6);
      const ids = await activeIds(p.id);
      const l1 = shuffle(ids, round + 1);
      const l2 = [...ids].reverse();
      const results = await settle([order(p.id, l1), order(p.id, l2)]);
      expect(ok(results)).toHaveLength(2);
      const final = await activeIds(p.id);
      expect([l1, l2].some((l) => JSON.stringify(l) === JSON.stringify(final))).toBe(true);
      await expectInvariants();
    }
  });

  it('AC12.7 reorder vs delete: both succeed (any order) or the reorder is a 400; no hole', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh(5);
      const ids = await activeIds(p.id);
      const [o, d] = await settle([order(p.id, [...ids].reverse()), stages.remove(ctx, p.id, ids[2]!)]);
      expect(d!.status).toBe('fulfilled');
      if (o!.status === 'rejected') expect((o as PromiseRejectedResult).reason).toBeInstanceOf(BadRequestException);
      expect(await prisma.stage.count({ where: { pipelineId: p.id, deletedAt: null } })).toBe(4);
      await expectInvariants();
    }
  });

  it('AC12.8 delete vs create: both succeed', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh(5);
      const ids = await activeIds(p.id);
      const results = await settle([stages.remove(ctx, p.id, ids[1]!), createStage(p.id, 'Added', 0)]);
      expect(ok(results)).toHaveLength(2);
      expect(await prisma.stage.count({ where: { pipelineId: p.id, deletedAt: null } })).toBe(5);
      await expectInvariants();
    }
  });

  it('AC12.9 two deletes of different stages: both 204, the rest is dense; of the last two stages: one 204, one 409', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh(6);
      const ids = await activeIds(p.id);
      const results = await settle([stages.remove(ctx, p.id, ids[1]!), stages.remove(ctx, p.id, ids[4]!)]);
      expect(ok(results)).toHaveLength(2);
      expect(await activeNames(p.id)).toEqual(['S0', 'S2', 'S3', 'S5']);
      await expectInvariants();
      const two = await fresh(2);
      const [a, b] = await activeIds(two.id);
      const last = await settle([stages.remove(ctx, two.id, a!), stages.remove(ctx, two.id, b!)]);
      expect(ok(last)).toHaveLength(1);
      expect(reasons(last)).toHaveLength(1);
      expect(reasons(last)[0]).toBeInstanceOf(ConflictException);
      expect(reasons(last)[0]!.message).toBe('Pipeline must keep at least one stage');
      await expectInvariants();
    }
  });

  it('AC12.10 restore vs create at 19 active: exactly one succeeds, the other is the stage limit 409', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh(19, ['Old']);
      const old = await prisma.stage.findFirstOrThrow({ where: { pipelineId: p.id, name: 'Old' } });
      const results = await settle([stages.restore(ctx, p.id, old.id), createStage(p.id, 'New')]);
      expect(ok(results)).toHaveLength(1);
      expect(reasons(results)).toHaveLength(1);
      expect(reasons(results)[0]).toBeInstanceOf(ConflictException);
      expect(reasons(results)[0]!.message).toBe(STAGE_LIMIT);
      expect(await prisma.stage.count({ where: { pipelineId: p.id, deletedAt: null } })).toBe(20);
      await expectInvariants();
    }
  });

  it.each([
    [9, 6, 1],
    [8, 5, 2],
  ])('AC12.11 %i active pipelines + %i parallel creates: exactly %i succeed, the rest are the pipeline limit 409; never 11', async (active, parallel, expected) => {
    for (let round = 0; round < ROUNDS; round++) {
      await prisma.stage.deleteMany({ where: { workspaceId } });
      await prisma.pipeline.deleteMany({ where: { workspaceId } });
      for (let i = 0; i < active; i++) await seedPipeline(prisma, workspaceId, `P${i}`, ['Only']);
      const results = await settle(names(parallel, 'New').map(createPipeline));
      expect(ok(results)).toHaveLength(expected);
      for (const e of reasons(results)) expect(e).toBeInstanceOf(ConflictException);
      for (const e of reasons(results)) expect(e.message).toBe(PIPELINE_LIMIT);
      expect(await activePipelines()).toBe(active + expected);
      await expectInvariants();
    }
  });

  it('AC12.12 six parallel pipelines named Support/support: exactly one 201, five name 409, no orphan stages', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await prisma.stage.deleteMany({ where: { workspaceId } });
      await prisma.pipeline.deleteMany({ where: { workspaceId } });
      const results = await settle(['Support', 'support', 'SUPPORT', 'Support', 'sUpport', 'support'].map(createPipeline));
      expect(ok(results)).toHaveLength(1);
      expect(reasons(results)).toHaveLength(5);
      for (const e of reasons(results)) expect(e.message).toBe('Pipeline name already exists');
      expect(await prisma.stage.count({ where: { workspaceId } })).toBe(6);
      await expectInvariants();
    }
  });

  it('AC12.13 restore vs create of a pipeline at 9 active: exactly one succeeds', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await prisma.stage.deleteMany({ where: { workspaceId } });
      await prisma.pipeline.deleteMany({ where: { workspaceId } });
      for (let i = 0; i < 9; i++) await seedPipeline(prisma, workspaceId, `P${i}`, ['Only']);
      const gone = await seedPipeline(prisma, workspaceId, 'Gone', ['Only']);
      await prisma.pipeline.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
      const results = await settle([pipelines.restore(ctx, gone.id), createPipeline('Fresh')]);
      expect(ok(results)).toHaveLength(1);
      expect(reasons(results)[0]).toBeInstanceOf(ConflictException);
      expect(await activePipelines()).toBe(10);
      await expectInvariants();
    }
  });

  it('AC12.14 parallel renames to X and x: one 200, one 409; create X vs rename to X likewise', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await prisma.stage.deleteMany({ where: { workspaceId } });
      await prisma.pipeline.deleteMany({ where: { workspaceId } });
      const p1 = await seedPipeline(prisma, workspaceId, 'P1', ['Only']);
      const p2 = await seedPipeline(prisma, workspaceId, 'P2', ['Only']);
      const renames = await settle([pipelines.rename(ctx, p1.id, UpdatePipelineBody.parse({ name: 'X' })), pipelines.rename(ctx, p2.id, UpdatePipelineBody.parse({ name: 'x' }))]);
      expect(ok(renames)).toHaveLength(1);
      expect(reasons(renames)[0]).toBeInstanceOf(ConflictException);
      await expectInvariants();
      const mixed = await settle([createPipeline('Y'), pipelines.rename(ctx, p1.id, UpdatePipelineBody.parse({ name: 'y' }))]);
      expect(ok(mixed)).toHaveLength(1);
      expect(reasons(mixed)[0]).toBeInstanceOf(ConflictException);
      await expectInvariants();
    }
  });

  it('AC12.15 delete of a pipeline vs create of a stage: 201 then 204, or 404; after a restore the positions are dense', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh(4);
      const [d, c] = await settle([pipelines.remove(ctx, p.id), createStage(p.id, 'Added')]);
      expect(d!.status).toBe('fulfilled');
      if (c!.status === 'rejected') expect((c as PromiseRejectedResult).reason).toBeInstanceOf(NotFoundException);
      await pipelines.restore(ctx, p.id);
      await expectInvariants();
    }
  });

  it('a stage write racing a pipeline rename or restore never errors out (different locks, no deadlock)', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh(5);
      const ids = await activeIds(p.id);
      const results = await settle([
        pipelines.rename(ctx, p.id, UpdatePipelineBody.parse({ name: `Renamed${round}` })),
        createStage(p.id, 'Added'),
        order(p.id, [...ids].reverse()),
        stages.remove(ctx, p.id, ids[0]!),
      ]);
      onlyHttp(results);
      await expectInvariants();
    }
  });
});

/**
 * CRM-040 S0 (AC0.1, D3): the lock key is read in SQL from a row of the caller's own workspace; an unknown or foreign id
 * gives NULL and takes NO lock, so it can neither queue behind nor hold up the writers of a pipeline it does not own.
 */
describe('pipelineStagesLock takes no lock for a foreign or unknown id (CRM-040 S0, AC0.1)', () => {
  let prisma: PrismaService;
  let stages: StagesService;
  let pipelines: PipelinesService;
  let a: string;
  let b: string;
  let pA: string;
  let pB: string;
  let sA: string;
  let sB: string;

  beforeAll(() => {
    prisma = createTestPrisma();
    stages = new StagesService(prisma);
    pipelines = new PipelinesService(prisma);
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    a = (await prisma.workspace.create({ data: { name: 'A' } })).id;
    b = (await prisma.workspace.create({ data: { name: 'B' } })).id;
    const A = await seedPipeline(prisma, a, 'Main', ['X', 'Y']);
    const B = await seedPipeline(prisma, b, 'Main', ['X', 'Y']);
    pA = A.id;
    pB = B.id;
    sA = A.stages[0]!.id;
    sB = B.stages[0]!.id;
    await prisma.deal.create({ data: { workspaceId: a, pipelineId: pA, stageId: sA, title: 'D' } });
  });

  /** Locks of the 6137 space held by the transaction after `take` ran inside it: `[mode]` per key. */
  async function held(take: (tx: PrismaService) => Promise<unknown>): Promise<string[]> {
    return prisma.$transaction(async (tx) => {
      await take(tx as unknown as PrismaService);
      const rows = await tx.$queryRaw<{ mode: string }[]>`
        SELECT mode FROM pg_locks WHERE locktype = 'advisory' AND classid = 6137 AND pid = pg_backend_pid() ORDER BY mode`;
      return rows.map((r) => r.mode);
    });
  }
  const dealId = async () => (await prisma.deal.findFirstOrThrow({ where: { workspaceId: a } })).id;

  it('an id of the workspace takes the key (exclusive by default, shared on request), whichever source names the pipeline', async () => {
    const d = await dealId();
    expect(await held((tx) => pipelineStagesLock(tx, a, { pipelineId: pA }))).toEqual(['ExclusiveLock']);
    expect(await held((tx) => pipelineStagesLock(tx, a, { stageId: sA }, 'exclusive'))).toEqual(['ExclusiveLock']);
    expect(await held((tx) => pipelineStagesLock(tx, a, { dealId: d }, 'shared'))).toEqual(['ShareLock']);
    // one key per pipeline: the three sources lock the SAME key (taking two of them is one lock, not two)
    expect(await held(async (tx) => {
      await pipelineStagesLock(tx, a, { pipelineId: pA }, 'shared');
      await pipelineStagesLock(tx, a, { stageId: sA }, 'shared');
      await pipelineStagesLock(tx, a, { dealId: d }, 'shared');
    })).toEqual(['ShareLock']);
  });

  it('a pipeline, stage or deal id of ANOTHER workspace, an unknown id, takes no lock at all', async () => {
    const dB = await prisma.deal.create({ data: { workspaceId: b, pipelineId: pB, stageId: sB, title: 'B' } });
    for (const mode of ['exclusive', 'shared'] as const) {
      expect(await held((tx) => pipelineStagesLock(tx, a, { pipelineId: pB }, mode))).toEqual([]);
      expect(await held((tx) => pipelineStagesLock(tx, a, { stageId: sB }, mode))).toEqual([]);
      expect(await held((tx) => pipelineStagesLock(tx, a, { dealId: dB.id }, mode))).toEqual([]);
      expect(await held((tx) => pipelineStagesLock(tx, a, { pipelineId: '99999999-0000-4000-8000-000000000000' }, mode))).toEqual([]);
    }
  });

  it('a request with a foreign pipeline id does not wait for the writers of that pipeline (it is a plain 404)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    // the owner of pB holds its key EXCLUSIVE, as a long stage write would
    const holder = prisma.$transaction(async (tx) => {
      await pipelineStagesLock(tx as unknown as PrismaService, b, { pipelineId: pB });
      locked();
      await gate;
    });
    await lockTaken;
    const timeout = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('waited for a foreign lock')), 3_000))]);
    try {
      await expect(timeout(stages.create({ workspaceId: a, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' }, pB, CreateStageBody.parse({ name: 'Hack' })))).rejects.toEqual(new NotFoundException('Pipeline not found'));
      await expect(timeout(pipelines.remove({ workspaceId: a, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' }, pB))).rejects.toEqual(new NotFoundException('Pipeline not found'));
    } finally {
      release();
      await holder;
    }
    expect(await prisma.stage.count({ where: { pipelineId: pB } })).toBe(2);
    expect((await prisma.pipeline.findUniqueOrThrow({ where: { id: pB } })).deletedAt).toBeNull();
  });

  it('DELETE of a pipeline with a deal is 409 Pipeline has deals; of a stage with a deal 409 Stage has deals; both leave the rows', async () => {
    const ctx: WorkspaceContext = { workspaceId: a, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
    await expect(pipelines.remove(ctx, pA)).rejects.toEqual(new ConflictException('Pipeline has deals'));
    await expect(stages.remove(ctx, pA, sA)).rejects.toEqual(new ConflictException('Stage has deals'));
    expect((await prisma.pipeline.findUniqueOrThrow({ where: { id: pA } })).deletedAt).toBeNull();
    expect((await prisma.stage.findUniqueOrThrow({ where: { id: sA } })).deletedAt).toBeNull();
  });
});
