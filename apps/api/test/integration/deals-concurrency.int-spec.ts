import { randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { DealsService } from '../../src/deals/deals.service.js';
import { CreateDealBody, MoveDealBody, RestoreDealBody } from '../../src/deals/deals.schemas.js';
import { PipelinesService } from '../../src/pipelines/pipelines.service.js';
import { StagesService } from '../../src/pipelines/stages.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import type { WorkspaceContext } from '../../src/workspaces/workspace-context.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';
import { createDeal, invariantID } from '../support/deals.js';
import { invariantViolations, seedPipeline } from '../support/pipelines.js';

const ROUNDS = 10;

/**
 * The races R1-R5 of CRM-040 S8 against PostgreSQL through the services: the pipeline advisory lock (deal writers SHARED,
 * stage/pipeline deletion EXCLUSIVE) + the gated CTE statements (ADR 0008). Every scenario runs ROUNDS times on fresh
 * data and allows exactly the outcome pairs of the spec; after EVERY round the invariant I-D (no active deal in a
 * deleted stage or pipeline) and the pipeline invariants I1-I6 must hold. Any other outcome (a raw Prisma error would be
 * a 500) fails the test.
 */
describe('deals races against PostgreSQL (CRM-040, ADR 0008)', () => {
  let prisma: PrismaService;
  let deals: DealsService;
  let stages: StagesService;
  let pipelines: PipelinesService;
  let ctx: WorkspaceContext;
  let workspaceId: string;
  let actorId: string;

  beforeAll(() => {
    prisma = createTestPrisma();
    deals = new DealsService(prisma);
    stages = new StagesService(prisma);
    pipelines = new PipelinesService(prisma);
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    workspaceId = (await prisma.workspace.create({ data: { name: 'W' } })).id;
    actorId = (await prisma.user.create({ data: { email: `actor-${randomUUID()}@race.test` } })).id; // events carry the actor (FK)
    ctx = { workspaceId, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
  });

  type Outcome = { ok: true; value: unknown } | { ok: false; error: Error };
  const run = async (p: Promise<unknown>): Promise<Outcome> => p.then((value) => ({ ok: true as const, value }), (error: Error) => ({ ok: false as const, error }));
  const expectConflict = (o: Outcome, message: string) => {
    expect(o.ok, `expected 409 ${message}`).toBe(false);
    if (!o.ok) {
      expect(o.error).toBeInstanceOf(ConflictException);
      expect(o.error.message).toBe(message);
    }
  };
  const expectNotFound = (o: Outcome, message: string) => {
    expect(o.ok, `expected 404 ${message}`).toBe(false);
    if (!o.ok) {
      expect(o.error).toBeInstanceOf(NotFoundException);
      expect(o.error.message).toBe(message);
    }
  };
  const expectInvariants = async () => {
    expect(await invariantID(prisma)).toEqual([]);
    expect(await invariantViolations(prisma)).toEqual([]);
  };
  const fresh = async (names = ['A', 'B', 'C']) => {
    await prisma.activity.deleteMany({ where: { workspaceId } });
    await prisma.deal.deleteMany({ where: { workspaceId } });
    await prisma.stage.deleteMany({ where: { workspaceId } });
    await prisma.pipeline.deleteMany({ where: { workspaceId } });
    return seedPipeline(prisma, workspaceId, 'Main', names);
  };
  const newDeal = (stageId: string, title = 'D') => deals.create(ctx, actorId, CreateDealBody.parse({ title, stageId }));

  it('R1 DELETE stage || create deal in it: (409 Stage has deals + 201) or (204 + 404 Stage not found)', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh();
      const target = p.stages[1]!.id;
      const [del, create] = await Promise.all([run(stages.remove(ctx, p.id, target)), run(newDeal(target))]);
      if (del.ok) {
        expectNotFound(create, 'Stage not found');
      } else {
        expectConflict(del, 'Stage has deals');
        expect(create.ok).toBe(true);
      }
      await expectInvariants();
    }
  });

  it('R2 DELETE stage || move a deal into it: (409 + 200) or (204 + 404 Stage not found)', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh();
      const deal = await createDeal(prisma, workspaceId, p.stages[0]!.id);
      const target = p.stages[1]!.id;
      const [del, move] = await Promise.all([run(stages.remove(ctx, p.id, target)), run(deals.move(ctx, actorId, deal.id, MoveDealBody.parse({ stageId: target })))]);
      if (del.ok) expectNotFound(move, 'Stage not found');
      else {
        expectConflict(del, 'Stage has deals');
        expect(move.ok).toBe(true);
      }
      await expectInvariants();
    }
  });

  it('R3 DELETE pipeline || create a deal in its stage: (409 Pipeline has deals + 201) or (204 + 404 Stage not found)', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh();
      const [del, create] = await Promise.all([run(pipelines.remove(ctx, p.id)), run(newDeal(p.stages[2]!.id))]);
      if (del.ok) expectNotFound(create, 'Stage not found');
      else {
        expectConflict(del, 'Pipeline has deals');
        expect(create.ok).toBe(true);
      }
      await expectInvariants();
    }
  });

  it('R4 DELETE stage || restore a deal into it: (409 Stage has deals + 200) or (204 + 409 Stage is deleted)', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh();
      const target = p.stages[1]!.id;
      const deal = await createDeal(prisma, workspaceId, target, 'D', { deletedAt: new Date() });
      const explicit = round % 2 === 0; // into the saved stage, or into the same stage given explicitly
      const [del, restore] = await Promise.all([
        run(stages.remove(ctx, p.id, target)),
        run(deals.restore(ctx, deal.id, RestoreDealBody.parse(explicit ? { stageId: target } : {}))),
      ]);
      if (del.ok) {
        // an explicit deleted stage is "not found" for the caller, the saved one is "deleted"
        if (explicit) expectNotFound(restore, 'Stage not found');
        else expectConflict(restore, 'Stage is deleted');
      } else {
        expectConflict(del, 'Stage has deals');
        expect(restore.ok).toBe(true);
      }
      await expectInvariants();
    }
  });

  it('R5 two creates in one pipeline: both 201 and both rows exist; two moves of one deal into different stages: both 200, the final stage is one of them', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh();
      const [a, b] = await Promise.all([run(newDeal(p.stages[0]!.id, 'one')), run(newDeal(p.stages[1]!.id, 'two'))]);
      expect([a.ok, b.ok]).toEqual([true, true]);
      expect(await prisma.deal.count({ where: { workspaceId } })).toBe(2);
      const deal = await createDeal(prisma, workspaceId, p.stages[0]!.id);
      const targets = [p.stages[1]!.id, p.stages[2]!.id];
      const moves = await Promise.all(targets.map((stageId) => run(deals.move(ctx, actorId, deal.id, MoveDealBody.parse({ stageId })))));
      expect(moves.map((m) => m.ok)).toEqual([true, true]);
      expect(targets).toContain((await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })).stageId);
      await expectInvariants();
    }
  });

  it('R3 (CRM-038 AC0.1) move || DELETE of the deal: (200 with the target stage) or 404 Deal not found, never a 500', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh();
      const deal = await createDeal(prisma, workspaceId, p.stages[0]!.id);
      const target = p.stages[1]!.id;
      const [move, del] = await Promise.all([run(deals.move(ctx, actorId, deal.id, MoveDealBody.parse({ stageId: target }))), run(deals.remove(ctx, deal.id))]);
      expect(del.ok).toBe(true);
      if (move.ok) expect(move.value).toMatchObject({ id: deal.id, stageId: target });
      else expectNotFound(move, 'Deal not found');
      await expectInvariants();
    }
  });

  it('R3 (AC0.1) two moves of one deal into the SAME stage: both 200 and both answer the target stage', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh();
      const deal = await createDeal(prisma, workspaceId, p.stages[0]!.id);
      const target = p.stages[1]!.id;
      const moves = await Promise.all([1, 2, 3].map(() => run(deals.move(ctx, actorId, deal.id, MoveDealBody.parse({ stageId: target })))));
      for (const m of moves) {
        expect(m.ok).toBe(true);
        if (m.ok) expect(m.value).toMatchObject({ stageId: target, stage: { id: target } });
      }
      await expectInvariants();
    }
  });

  it('R3 (AC0.2) restore || restore of one deal: exactly one 200 and one 404 Deal not found', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const p = await fresh();
      const deal = await createDeal(prisma, workspaceId, p.stages[0]!.id, 'D', { deletedAt: new Date() });
      const results = await Promise.all([run(deals.restore(ctx, deal.id, RestoreDealBody.parse({}))), run(deals.restore(ctx, deal.id, RestoreDealBody.parse({})))]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expectNotFound(results.find((r) => !r.ok)!, 'Deal not found');
      await expectInvariants();
    }
  });

  it('R5 shared does not block shared: a deal write completes while another transaction holds the same key SHARED', async () => {
    const p = await fresh();
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(6137, hashtext(${workspaceId}::uuid::text || ':' || ${p.id}::uuid::text))`;
      const created = await Promise.race([newDeal(p.stages[0]!.id), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('blocked by a shared lock')), 3_000))]);
      return created;
    });
    await expect(holder).resolves.toMatchObject({ title: 'D' });
    await expectInvariants();
  });

  it('a stage write (EXCLUSIVE) waits for an open deal write (SHARED) and then sees its deal: 409 Stage has deals', async () => {
    const p = await fresh();
    const target = p.stages[1]!.id;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(6137, hashtext(${workspaceId}::uuid::text || ':' || ${p.id}::uuid::text))`;
      await tx.$executeRaw`INSERT INTO deals (workspace_id, pipeline_id, stage_id, title) VALUES (${workspaceId}::uuid, ${p.id}::uuid, ${target}::uuid, 'in flight')`;
      locked();
      await gate;
    });
    await lockTaken;
    const del = run(stages.remove(ctx, p.id, target));
    // the EXCLUSIVE request is queued behind the open SHARED holder: an advisory lock of this class with granted = false
    const deadline = Date.now() + 5_000;
    let waiting = false;
    while (!waiting && Date.now() < deadline) {
      const rows = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND classid = 6137 AND NOT granted`;
      waiting = rows[0]!.n > 0;
      if (!waiting) await new Promise((r) => setTimeout(r, 20));
    }
    expect(waiting, 'the exclusive lock request never showed up as granted = false in pg_locks').toBe(true);
    release();
    await holder;
    expectConflict(await del, 'Stage has deals');
    await expectInvariants();
  });
});
