import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { CreateTaskBody, UpdateTaskBody } from '../../src/tasks/tasks.schemas.js';
import { TasksService } from '../../src/tasks/tasks.service.js';
import type { WorkspaceContext } from '../../src/workspaces/workspace-context.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';
import { createTask, invariantIT } from '../support/tasks.js';

const ROUNDS = 20;

/**
 * The races R1-R2 of CRM-038 S7 against PostgreSQL through the service: an assignee leaving (the membership row is
 * deleted physically) while a task is created / updated with that assignee. No lock and no transaction: the composite
 * foreign key (workspace_id, assignee_id) -> memberships is the invariant. Every scenario runs ROUNDS times on fresh data
 * and allows exactly the outcome pairs of the spec; after EVERY round the invariant I-T (an assignee is a member of the
 * task's workspace) must hold. Any other outcome (a raw Prisma error would be a 500) fails the test.
 * R3 (the races of deals: move || delete, move || move, restore || restore) lives in deals-concurrency.int-spec.ts.
 */
describe('tasks races against PostgreSQL (CRM-038, D6)', () => {
  let prisma: PrismaService;
  let tasks: TasksService;
  let ctx: WorkspaceContext;
  let workspaceId: string;

  beforeAll(() => {
    prisma = createTestPrisma();
    tasks = new TasksService(prisma);
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    workspaceId = (await prisma.workspace.create({ data: { name: 'W' } })).id;
    ctx = { workspaceId, role: 'admin', userId: '00000000-0000-4000-8000-0000000000aa' };
  });

  type Outcome = { ok: true; value: any } | { ok: false; error: Error };
  const run = async (p: Promise<unknown>): Promise<Outcome> => p.then((value) => ({ ok: true as const, value }), (error: Error) => ({ ok: false as const, error }));
  const addMember = async (): Promise<string> => {
    const u = await prisma.user.create({ data: { email: `u-${randomUUID()}@race.test` } });
    await prisma.membership.create({ data: { userId: u.id, workspaceId, role: 'member' } });
    return u.id;
  };
  const leave = (userId: string) => prisma.membership.delete({ where: { workspaceId_userId: { workspaceId, userId } } });
  const expectAssigneeNotFound = (o: Outcome) => {
    expect(o.ok, 'expected 404 Assignee not found').toBe(false);
    if (!o.ok) {
      expect(o.error).toBeInstanceOf(NotFoundException);
      expect(o.error.message).toBe('Assignee not found');
    }
  };

  it('R1 create with assigneeId = U || U leaves: (201 and then assigneeId null) or 404 Assignee not found; never a 500', async () => {
    const seen = { created: 0, refused: 0 };
    for (let round = 0; round < ROUNDS; round++) {
      const u = await addMember();
      const [create, left] = await Promise.all([run(tasks.create(ctx, CreateTaskBody.parse({ title: `R1-${round}`, assigneeId: u }))), run(leave(u))]);
      expect(left.ok).toBe(true);
      if (create.ok) {
        seen.created++;
        const row = await prisma.task.findFirstOrThrow({ where: { id: create.value.id } });
        expect(row).toMatchObject({ workspaceId, assigneeId: null }); // SET NULL ran after the insert; workspace_id intact
      } else {
        seen.refused++;
        expectAssigneeNotFound(create);
        expect(await prisma.task.count({ where: { title: `R1-${round}` } })).toBe(0);
      }
      expect(await invariantIT(prisma)).toEqual([]);
    }
    expect(seen.created + seen.refused).toBe(ROUNDS);
  });

  it('R2 PATCH assigneeId = U || U leaves: (200 and then null) or 404 Assignee not found with the task unchanged; never a 500', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const u = await addMember();
      const t = await createTask(prisma, workspaceId, `R2-${round}`, { description: 'keep' });
      const before = await prisma.task.findFirstOrThrow({ where: { id: t.id } });
      const [patch, left] = await Promise.all([run(tasks.update(ctx, t.id, UpdateTaskBody.parse({ assigneeId: u, title: `R2b-${round}` }))), run(leave(u))]);
      expect(left.ok).toBe(true);
      const after = await prisma.task.findFirstOrThrow({ where: { id: t.id } });
      if (patch.ok) {
        expect(after).toMatchObject({ workspaceId, assigneeId: null, title: `R2b-${round}` });
      } else {
        expectAssigneeNotFound(patch);
        expect(after).toEqual(before);
      }
      expect(await invariantIT(prisma)).toEqual([]);
    }
  });

  it('R1/R2 variants: several writers assign the same leaving member at once; the survivors end with assigneeId null', async () => {
    for (let round = 0; round < ROUNDS / 2; round++) {
      const u = await addMember();
      const existing = await createTask(prisma, workspaceId, 'existing');
      const results = await Promise.all([
        run(tasks.create(ctx, CreateTaskBody.parse({ title: `a-${round}`, assigneeId: u }))),
        run(tasks.create(ctx, CreateTaskBody.parse({ title: `b-${round}`, assigneeId: u }))),
        run(tasks.update(ctx, existing.id, UpdateTaskBody.parse({ assigneeId: u }))),
        run(leave(u)),
      ]);
      for (const r of results.slice(0, 3)) if (!r.ok) expectAssigneeNotFound(r);
      expect(await prisma.task.count({ where: { workspaceId, assigneeId: u } })).toBe(0);
      expect(await invariantIT(prisma)).toEqual([]);
    }
  });

  it('a task whose assignee never leaves keeps them: the foreign key does not null other members', async () => {
    const stays = await addMember();
    const leaves = await addMember();
    const t = await createTask(prisma, workspaceId, 'stays', { assigneeId: stays });
    await leave(leaves);
    expect((await prisma.task.findFirstOrThrow({ where: { id: t.id } })).assigneeId).toBe(stays);
  });
});
