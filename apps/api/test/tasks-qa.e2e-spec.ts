import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createTask, invariantIT } from './support/tasks.js';
import { addMember, createTenantFixture, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const ERROR_KEYS = ['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp'];

/** QA gap-fillers for CRM-038 (added by @qa-engineer): valid boundaries, error format, no-store, assignee/restore edge cases. */
describe('tasks QA gaps (CRM-038)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let W: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    W = fx.A.id;
  });
  afterAll(async () => {
    try {
      expect(await invariantIT(prisma)).toEqual([]);
    } finally {
      await fx.cleanup();
      await app.close();
    }
  });
  beforeEach(async () => {
    await prisma.task.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } });
  });

  const api = (actor: keyof TenantFixture['actors'], method: 'get' | 'post' | 'patch' | 'delete', path = '') =>
    workspaceRequest(server, fx.actors[actor], method, W, `/tasks${path}`);

  it('valid boundaries are accepted: title 200, description 5000 code points, dueAt years 1900 and 2999', async () => {
    const res = await api('memberA', 'post')
      .send({ title: 'я'.repeat(200), description: 'ф'.repeat(5000), dueAt: '1900-01-01T00:00:00Z' })
      .expect(201);
    expect([...res.body.title]).toHaveLength(200);
    expect([...res.body.description]).toHaveLength(5000);
    const late = await api('memberA', 'patch', `/${res.body.id}`).send({ dueAt: '2999-12-31T23:59:59Z' }).expect(200);
    expect(late.body.dueAt).toBe('2999-12-31T23:59:59.000Z');
  });

  it('errors have the standard shape (400 / 403 / 404) and every success of a task route is no-store', async () => {
    const t = await createTask(prisma, W, 'T');
    const shape = (b: Record<string, unknown>, status: number) => {
      expect(Object.keys(b).sort()).toEqual(ERROR_KEYS);
      expect(b.statusCode).toBe(status);
    };
    shape((await api('memberA', 'post').send({}).expect(400)).body, 400);
    shape((await api('memberA', 'delete', `/${t.id}`).expect(403)).body, 403);
    shape((await api('memberA', 'get', `/${randomUUID()}`).expect(404)).body, 404);
    for (const [res] of [
      [await api('memberA', 'get').expect(200)],
      [await api('memberA', 'get', `/${t.id}`).expect(200)],
      [await api('memberA', 'patch', `/${t.id}`).send({ title: 'x' }).expect(200)],
      [await api('adminA', 'delete', `/${t.id}`).expect(204)],
      [await api('adminA', 'post', `/${t.id}/restore`).expect(200)],
    ]) expect(res.headers['cache-control']).toBe('no-store');
  });

  it('role check comes after query validation: member + deleted=only&limit=0 is 400, valid is 403', async () => {
    await api('memberA', 'get', '?deleted=only&limit=0').expect(400);
    await api('memberA', 'get', '?deleted=only').expect(403);
  });

  it('PATCH assigneeId null clears the assignee; a task whose assignee left can be restored and re-assigned', async () => {
    const m = await addMember(prisma, W, 'member');
    const t = await createTask(prisma, W, 'T', { assigneeId: m.userId });
    expect((await api('memberA', 'patch', `/${t.id}`).send({ assigneeId: null }).expect(200)).body).toMatchObject({ assigneeId: null, assignee: null });
    const d = await createTask(prisma, W, 'D', { assigneeId: m.userId, deletedAt: new Date() });
    await workspaceRequest(server, fx.actors.ownerA, 'delete', W, `/members/${m.userId}`).expect(204);
    const restored = await api('adminA', 'post', `/${d.id}/restore`).expect(200);
    expect(restored.body).toMatchObject({ id: d.id, assigneeId: null, assignee: null, deletedAt: null });
    // the former member is now a stranger: assigning them is 404, nothing changes
    expect((await api('memberA', 'patch', `/${d.id}`).send({ assigneeId: m.userId }).expect(404)).body.message).toBe('Assignee not found');
    expect(await invariantIT(prisma)).toEqual([]);
  });

  it('overdue: a task due seconds ago is overdue, due in a minute is not; reopening a done task makes it overdue again', async () => {
    const past = await createTask(prisma, W, 'past', { dueAt: new Date(Date.now() - 5_000) });
    await createTask(prisma, W, 'soon', { dueAt: new Date(Date.now() + 60_000) });
    const done = await createTask(prisma, W, 'done', { dueAt: new Date(Date.now() - 3_600_000), completedAt: new Date() });
    const ids = async () => (await api('memberA', 'get', '?overdue=true').expect(200)).body.items.map((i: { id: string }) => i.id).sort();
    expect(await ids()).toEqual([past.id]);
    await api('memberA', 'patch', `/${done.id}`).send({ status: 'open' }).expect(200);
    expect(await ids()).toEqual([past.id, done.id].sort());
  });

  it('a deleted task cannot be edited or completed, and restore of an active task is 404 Task not found', async () => {
    const gone = await createTask(prisma, W, 'gone', { deletedAt: new Date() });
    const live = await createTask(prisma, W, 'live');
    await api('memberA', 'patch', `/${gone.id}`).send({ status: 'done' }).expect(404);
    expect((await prisma.task.findFirstOrThrow({ where: { id: gone.id } })).completedAt).toBeNull();
    expect((await api('adminA', 'post', `/${live.id}/restore`).expect(404)).body.message).toBe('Task not found');
  });
});
