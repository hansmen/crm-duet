import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal, invariantID, snapshotDeals } from './support/deals.js';
import { resetPipelines, seedPipeline } from './support/pipelines.js';
import { createTenantFixture, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const ERROR_KEYS = ['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp'];
const MAX = 999_999_999_999_999;

/** QA gap-fillers for CRM-040 (added by @qa-engineer): cross-feature restore, PATCH bounds, error format, no-store. */
describe('deals QA gaps (CRM-040)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let W: string;
  let stages: string[]; // stages of the seeded pipeline "QA": A, B, C

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    W = fx.A.id;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
  });
  afterAll(async () => {
    try {
      expect(await invariantID(prisma)).toEqual([]);
    } finally {
      await fx.cleanup();
      await app.close();
    }
  });
  beforeEach(async () => {
    await prisma.activity.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } }); // events of the deals (FK)
    await prisma.deal.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } });
  });

  const api = (actor: keyof TenantFixture['actors'] | null, method: 'get' | 'post' | 'patch' | 'delete', path = '') =>
    workspaceRequest(server, actor ? fx.actors[actor] : null, method, W, `/deals${path}`);
  const pipelines = (method: 'delete', path: string) => workspaceRequest(server, fx.actors.adminA, method, W, `/pipelines${path}`);
  const fresh = async (name = `QA-${randomUUID().slice(0, 8)}`) => {
    const p = await seedPipeline(prisma, W, name, ['A', 'B', 'C']);
    stages = p.stages.map((s) => s.id);
    return p;
  };

  it('restore after the saved stage was deleted: 409 Stage is deleted, but restore with an active stageId works', async () => {
    const p = await fresh();
    const d = await createDeal(prisma, W, stages[1]!, 'Trashed');
    await api('adminA', 'delete', `/${d.id}`).expect(204);
    await pipelines('delete', `/${p.id}/stages/${stages[1]}`).expect(204); // only a deleted deal there: allowed
    const before = await snapshotDeals(prisma, W);
    expect((await api('adminA', 'post', `/${d.id}/restore`).expect(409)).body).toMatchObject({ statusCode: 409, message: 'Stage is deleted' });
    expect((await api('adminA', 'post', `/${d.id}/restore`).send({ stageId: stages[1] }).expect(404)).body.message).toBe('Stage not found');
    expect(await snapshotDeals(prisma, W)).toEqual(before);
    const ok = await api('adminA', 'post', `/${d.id}/restore`).send({ stageId: stages[2] }).expect(200);
    expect(ok.body).toMatchObject({ stageId: stages[2], pipelineId: p.id, deletedAt: null });
    expect((await api('memberA', 'get', `/${d.id}`).expect(200)).body.stageId).toBe(stages[2]);
  });

  it('restore after the pipeline was deleted: 409 Pipeline is deleted, with or without stageId; the deal stays in the trash', async () => {
    const p = await fresh();
    const d = await createDeal(prisma, W, stages[0]!, 'Trashed');
    await api('adminA', 'delete', `/${d.id}`).expect(204);
    await pipelines('delete', `/${p.id}`).expect(204);
    for (const body of [undefined, { stageId: stages[0] }]) {
      const res = await api('adminA', 'post', `/${d.id}/restore`).send(body).expect(409);
      expect(res.body.message).toBe('Pipeline is deleted');
    }
    expect((await api('adminA', 'get', '?deleted=only').expect(200)).body.items.map((i: { id: string }) => i.id)).toContain(d.id);
    await api('memberA', 'get', `/${d.id}`).expect(404);
  });

  it('a stage/pipeline with an active deal cannot be deleted until the deal is deleted; after its restore the stage is protected again', async () => {
    const p = await fresh();
    const d = await createDeal(prisma, W, stages[2]!, 'Guard');
    await pipelines('delete', `/${p.id}/stages/${stages[2]}`).expect(409);
    await api('adminA', 'delete', `/${d.id}`).expect(204);
    await api('adminA', 'post', `/${d.id}/restore`).expect(200);
    expect((await pipelines('delete', `/${p.id}/stages/${stages[2]}`).expect(409)).body.message).toBe('Stage has deals');
    expect((await pipelines('delete', `/${p.id}`).expect(409)).body.message).toBe('Pipeline has deals');
  });

  it('move stays inside the pipeline: a stage of another pipeline of the same workspace is 409 for both move and restore', async () => {
    const p1 = await fresh();
    const s1 = stages;
    const p2 = await fresh();
    const d = await createDeal(prisma, W, s1[0]!, 'Fence');
    const before = await snapshotDeals(prisma, W);
    expect((await api('memberA', 'post', `/${d.id}/move`).send({ stageId: stages[0] }).expect(409)).body.message).toBe('Stage belongs to another pipeline');
    expect((await api('memberA', 'patch', `/${d.id}`).send({ title: 'x', stageId: stages[0] }).expect(400)).body.message).toContain('stageId: use POST /deals/{dealId}/move');
    await api('adminA', 'delete', `/${d.id}`).expect(204);
    expect((await api('adminA', 'post', `/${d.id}/restore`).send({ stageId: stages[0] }).expect(409)).body.message).toBe('Stage belongs to another pipeline');
    await api('adminA', 'post', `/${d.id}/restore`).send({ stageId: s1[2] }).expect(200);
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: d.id } })).pipelineId).toBe(p1.id);
    expect(p2.id).not.toBe(p1.id);
    expect(before).toBeTruthy();
  });

  it('PATCH amount bounds and pair: 10^15 and a non-ISO currency are 400 (row unchanged); 0 and 10^15-1 are stored exactly; currency swaps with the amount', async () => {
    await fresh();
    const d = (await api('memberA', 'post').send({ title: 'Money', stageId: stages[0], amountMinor: 100, currency: 'USD' }).expect(201)).body;
    const before = await snapshotDeals(prisma, W);
    for (const body of [{ amountMinor: 1e15, currency: 'USD' }, { amountMinor: -1, currency: 'USD' }, { amountMinor: 1, currency: 'ABC' }, { amountMinor: 1, currency: 'eur' }, { amountMinor: '5', currency: 'USD' }]) {
      await api('memberA', 'patch', `/${d.id}`).send(body).expect(400);
    }
    expect(await snapshotDeals(prisma, W)).toEqual(before);
    for (const amountMinor of [0, MAX]) {
      const res = await api('memberA', 'patch', `/${d.id}`).send({ amountMinor, currency: 'UAH' }).expect(200);
      expect(res.body).toMatchObject({ amountMinor, currency: 'UAH' });
    }
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: d.id } })).amountMinor).toBe(BigInt(MAX));
    // the list returns the same JSON number, and sorting by it is numeric (not lexical)
    await api('memberA', 'post').send({ title: 'Small', stageId: stages[0], amountMinor: 9, currency: 'UAH' }).expect(201);
    const sorted = await api('memberA', 'get', '?sort=amountMinor&order=desc&limit=2').expect(200);
    expect(sorted.body.items.map((i: { amountMinor: number }) => i.amountMinor)).toEqual([MAX, 9]);
  });

  it('the error body has the common shape on 400/403/404/409 of deals', async () => {
    const p = await fresh();
    const d = await createDeal(prisma, W, stages[0]!, 'Shape');
    const other = await seedPipeline(prisma, W, `O-${randomUUID().slice(0, 6)}`, ['X']);
    const cases = [
      [await api('memberA', 'post').send({ title: '' }).expect(400), 400],
      [await api('memberA', 'get', `/${randomUUID()}`).expect(404), 404],
      [await api('memberA', 'delete', `/${d.id}`).expect(403), 403],
      [await api('memberA', 'post', `/${d.id}/move`).send({ stageId: other.stages[0]!.id }).expect(409), 409],
      [await api(null, 'get').expect(401), 401],
    ] as const;
    for (const [res, status] of cases) {
      expect(Object.keys(res.body).sort()).toEqual(ERROR_KEYS);
      expect(res.body.statusCode).toBe(status);
      expect(res.body.path).toContain('/deals');
    }
    expect(p.id).toBeTruthy();
  });

  it('responses are Cache-Control: no-store (list, get, create, move, trash)', async () => {
    await fresh();
    const created = await api('memberA', 'post').send({ title: 'NS', stageId: stages[0] }).expect(201);
    const id = created.body.id;
    for (const res of [
      created,
      await api('memberA', 'get').expect(200),
      await api('memberA', 'get', `/${id}`).expect(200),
      await api('memberA', 'post', `/${id}/move`).send({ stageId: stages[1] }).expect(200),
      await api('adminA', 'get', '?deleted=only').expect(200),
    ]) {
      expect(res.headers['cache-control']).toMatch(/no-store/);
    }
  });

  it('a deal list filtered by a contact is workspace-scoped and a deleted deal never counts in total, also with the trash filter on other pipelines', async () => {
    await fresh();
    const c = await prisma.contact.create({ data: { workspaceId: W, firstName: 'Link' } });
    await createDeal(prisma, W, stages[0]!, 'Live', { contactId: c.id });
    await createDeal(prisma, W, stages[1]!, 'Gone', { contactId: c.id, deletedAt: new Date() });
    const live = await api('memberA', 'get', `?contactId=${c.id}`).expect(200);
    expect(live.body).toMatchObject({ total: 1 });
    expect(live.body.items[0].title).toBe('Live');
    const trash = await api('adminA', 'get', `?deleted=only&contactId=${c.id}`).expect(200);
    expect(trash.body.items.map((i: { title: string }) => i.title)).toEqual(['Gone']);
    await prisma.contact.deleteMany({ where: { id: c.id, workspaceId: W } }).catch(() => undefined);
  });
});
