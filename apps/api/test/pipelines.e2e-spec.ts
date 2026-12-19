import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DEFAULT_PIPELINE } from '../src/pipelines/default-pipeline.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { invariantViolations, resetPipelines } from './support/pipelines.js';
import { expectDeletedInvisible } from './support/soft-delete.js';
import { MALFORMED_IDS, createTenantFixture, snapshotPipelines, snapshotStages, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const PIPELINE_KEYS = ['createdAt', 'deletedAt', 'id', 'name', 'stages', 'updatedAt'];
const STAGE_KEYS = ['createdAt', 'deletedAt', 'id', 'name', 'pipelineId', 'position', 'type', 'updatedAt'];
const DEFAULT_STAGES = DEFAULT_PIPELINE.stages.map((s, position) => ({ name: s.name, type: s.type, position }));
const messages = (res: { body: { message: unknown } }) => [res.body.message].flat().join('|');
const pick = (stages: { name: string; type: string; position: number }[]) => stages.map(({ name, type, position }) => ({ name, type, position }));
type View = Record<string, any> & { id: string; stages: any[] };

/** Pipelines of the CRM-037 spec: create, read, rename, delete, restore, trash (stages: stages.e2e-spec, isolation: pipelines-isolation). */
describe('pipelines (CRM-037)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  let W: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    W = fx.A.id;
  });
  afterAll(async () => {
    expect(await invariantViolations(prisma)).toEqual([]);
    await fx.cleanup();
    await app.close();
  });
  beforeEach(() => resetPipelines(prisma, [fx.A.id, fx.B.id]));

  const api = (actor: keyof typeof actors | null, method: 'get' | 'post' | 'patch' | 'delete', path = '', ws = W) =>
    workspaceRequest(server, actor ? actors[actor] : null, method, ws, `/pipelines${path}`);
  const create = async (body: Record<string, unknown>, actor: keyof typeof actors = 'adminA') =>
    (await api(actor, 'post').send(body).expect(201)).body as View;
  const sales = () => prisma.pipeline.findFirstOrThrow({ where: { workspaceId: W, name: 'Sales' } });
  const count = (where: Record<string, unknown> = {}) => prisma.pipeline.count({ where: { workspaceId: W, ...where } });
  const softDelete = (id: string) => prisma.pipeline.update({ where: { id }, data: { deletedAt: new Date() } });
  const notFound = (res: { status: number; body: any }) => {
    expect(res.status).toBe(404);
    expect({ ...res.body, path: undefined, timestamp: undefined, requestId: undefined }).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Pipeline not found' });
  };

  describe('S1 create', () => {
    it('AC1.1 AC1.15 without stages: the six default stages, exact keys, positions 0..5; GET returns the same', async () => {
      const res = await api('adminA', 'post').send({ name: 'Support' }).expect(201);
      expect(Object.keys(res.body).sort()).toEqual(PIPELINE_KEYS);
      expect(res.body).toMatchObject({ name: 'Support', deletedAt: null });
      expect(res.body.createdAt).toBe(res.body.updatedAt);
      expect(pick(res.body.stages)).toEqual(DEFAULT_STAGES);
      for (const s of res.body.stages) {
        expect(Object.keys(s).sort()).toEqual(STAGE_KEYS);
        expect(s).toMatchObject({ pipelineId: res.body.id, deletedAt: null });
      }
      expect(new Set(res.body.stages.map((s: any) => s.id)).size).toBe(6);
      expect((await api('memberA', 'get', `/${res.body.id}`).expect(200)).body).toEqual(res.body);
      const list = (await api('memberA', 'get').expect(200)).body;
      expect(list.items.map((p: View) => p.name)).toEqual(['Sales', 'Support']);
      expect(await invariantViolations(prisma)).toEqual([]);
    });

    it('AC1.2 own stages: order, positions, default type; nothing else is added', async () => {
      const res = await create({ name: 'Hiring', stages: [{ name: 'Applied' }, { name: 'Interview', type: 'open' }, { name: 'Hired', type: 'won' }, { name: 'Rejected', type: 'lost' }] });
      expect(pick(res.stages)).toEqual([
        { name: 'Applied', type: 'open', position: 0 },
        { name: 'Interview', type: 'open', position: 1 },
        { name: 'Hired', type: 'won', position: 2 },
        { name: 'Rejected', type: 'lost', position: 3 },
      ]);
      expect(await prisma.stage.count({ where: { pipelineId: res.id } })).toBe(4);
    });

    it('AC1.3 AC1.4 name: trim, 1 and 100 code points, 101 / empty / mistyped / control characters are a 400', async () => {
      expect((await create({ name: '  Sales 2  ' })).name).toBe('Sales 2');
      await create({ name: 'x' });
      await create({ name: '😀'.repeat(100) });
      expect((await create({ name: 'a\u200Db\u200Cc' })).name).toBe('a\u200Db\u200Cc');
      const before = await count();
      for (const name of ['😀'.repeat(101), '', '   ', 123, null, [], {}, 'a\u0000b', 'a\nb', 'a\tb', 'a\u200Bb', 'a\u202Eb', 'a\uFEFFb']) {
        expect(messages(await api('adminA', 'post').send({ name }).expect(400)), JSON.stringify(name)).toMatch(/^name/);
      }
      expect(await count()).toBe(before);
    });

    it('AC1.5 a taken active name is a 409 in any case, also in Cyrillic; nothing is created', async () => {
      const before = await prisma.stage.count({ where: { workspaceId: W } });
      for (const name of ['Sales', 'sales', 'SALES', '  Sales  ']) {
        const res = await api('adminA', 'post').send({ name }).expect(409);
        expect(res.body).toMatchObject({ statusCode: 409, error: 'CONFLICT', message: 'Pipeline name already exists' });
      }
      await create({ name: 'Продажі' });
      await api('adminA', 'post').send({ name: 'продажі' }).expect(409);
      await api('adminA', 'post').send({ name: 'ПРОДАЖІ' }).expect(409);
      expect(await count()).toBe(2);
      expect(await prisma.stage.count({ where: { workspaceId: W } })).toBe(before + 6);
    });

    it('AC1.6 AC1.7 the name of a deleted pipeline and a name of another workspace are free', async () => {
      await softDelete((await sales()).id);
      await create({ name: 'Sales' });
      await api('ownerB', 'post', '', fx.B.id).send({ name: 'Support' }).expect(201);
      await create({ name: 'Support' });
    });

    it('AC1.8 AC1.9 the limit of 10 active: a deleted one is not counted, the limit message beats the name', async () => {
      for (let i = 1; i < 9; i++) await create({ name: `P${i}` }); // Sales + 8 = 9
      const deleted = await create({ name: 'P9' });
      await api('adminA', 'delete', `/${deleted.id}`).expect(204);
      await create({ name: 'P10' }); // 10 active, 1 deleted
      expect(await count({ deletedAt: null })).toBe(10);
      const stages = await prisma.stage.count({ where: { workspaceId: W } });
      const res = await api('adminA', 'post').send({ name: 'P11' }).expect(409);
      expect(res.body).toMatchObject({ message: 'Pipeline limit reached: at most 10 active pipelines' });
      expect(messages(await api('adminA', 'post').send({ name: 'sales' }).expect(409))).toBe('Pipeline limit reached: at most 10 active pipelines');
      expect(await count()).toBe(11);
      expect(await prisma.stage.count({ where: { workspaceId: W } })).toBe(stages);
      // another workspace has its own limit
      await api('ownerB', 'post', '', fx.B.id).send({ name: 'B2' }).expect(201);
    });

    it('AC1.10 invalid stages are a 400 whose messages start with stages; nothing is created', async () => {
      const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `S${i}` }));
      const bad: unknown[] = [[], many(21), 'x', {}, ['a'], [null], [{}], [{ name: '' }], [{ name: 'x'.repeat(101) }], [{ name: 'a', type: 'done' }], [{ name: 'a', type: 1 }], [{ name: 'Won' }, { name: 'won' }], null];
      for (const stages of bad) {
        const res = await api('adminA', 'post').send({ name: 'Bad', stages }).expect(400);
        for (const m of res.body.message as string[]) expect(m, JSON.stringify(stages)).toMatch(/^stages/);
      }
      expect(await count()).toBe(1);
      expect((await create({ name: 'Twenty', stages: many(20) })).stages).toHaveLength(20);
    });

    it('AC1.11 a missing or non-JSON body names name', async () => {
      for (const body of [{}, { stages: [{ name: 'a' }] }]) expect(messages(await api('adminA', 'post').send(body).expect(400))).toMatch(/name/);
      // an array is not an object: 400 with the generic Zod message (same as contacts)
      expect(messages(await api('adminA', 'post').send([]).expect(400))).toMatch(/object/);
      expect(messages(await api('adminA', 'post').set('Content-Type', 'application/json').send('not json').expect(400))).toBeTruthy();
      expect(messages(await api('adminA', 'post').expect(400))).toMatch(/name/);
    });

    it('AC1.12 mass assignment: service fields of the pipeline and of its stages are ignored', async () => {
      const forged = randomUUID();
      const res = await api('adminA', 'post', `?workspaceId=${fx.B.id}`)
        .set('X-Workspace-Id', fx.B.id)
        .send({
          name: 'Mass', id: forged, workspaceId: fx.B.id, deletedAt: '2000-01-01T00:00:00Z', createdAt: '2000-01-01T00:00:00Z', updatedAt: '2000-01-01T00:00:00Z', position: 9, isDefault: true, foo: 1,
          stages: [{ name: 'One', id: forged, position: 5, pipelineId: forged, deletedAt: '2000-01-01T00:00:00Z' }, { name: 'Two', position: 0 }],
        })
        .expect(201);
      expect(res.body.id).not.toBe(forged);
      expect(res.body).toMatchObject({ deletedAt: null });
      expect(res.body).not.toHaveProperty('workspaceId');
      expect(Date.parse(res.body.createdAt)).toBeGreaterThan(Date.parse('2001-01-01'));
      expect(pick(res.body.stages)).toEqual([{ name: 'One', type: 'open', position: 0 }, { name: 'Two', type: 'open', position: 1 }]);
      expect((await prisma.pipeline.findUniqueOrThrow({ where: { id: res.body.id } })).workspaceId).toBe(W);
      expect(await prisma.stage.count({ where: { pipelineId: res.body.id, workspaceId: W } })).toBe(2);
      expect(await prisma.pipeline.count({ where: { workspaceId: fx.B.id } })).toBe(1);
    });

    it('AC1.13 member is 403 before 400/409, a non-member 404, anonymous 401; nothing is created', async () => {
      await api('memberA', 'post').send({ name: 'M' }).expect(403);
      await api('memberA', 'post').send({}).expect(403);
      await api('memberA', 'post').send({ name: 'Sales' }).expect(403);
      await api('outsider', 'post').send({ name: 'M' }).expect(404);
      await api(null, 'post').send({ name: 'M' }).expect(401);
      expect(await count()).toBe(1);
    });

    it('a body over 100 KB is a 413', async () => {
      await api('adminA', 'post').send({ name: 'x', foo: 'x'.repeat(200_000) }).expect(413);
    });
  });

  describe('S2 read', () => {
    it('AC2.1 AC2.2 AC2.8 the list: order createdAt/id, active stages only, the pagination envelope, any role', async () => {
      const support = await create({ name: 'Support' });
      const s = await sales();
      await prisma.stage.updateMany({ where: { pipelineId: s.id, name: 'Lead' }, data: { deletedAt: new Date(), position: null } });
      await prisma.stage.updateMany({ where: { pipelineId: s.id, position: { gt: 0 } }, data: { position: { decrement: 1 } } });
      const gone = await create({ name: 'Gone' });
      await softDelete(gone.id);
      for (const actor of ['memberA', 'adminA', 'ownerA'] as const) {
        const res = await api(actor, 'get').expect(200);
        expect(Object.keys(res.body)).toEqual(['items', 'total', 'limit', 'offset']);
        expect(res.body).toMatchObject({ total: 2, limit: 20, offset: 0 }); // the default page holds all (at most 10 active)
        expect(res.body.items.map((p: View) => p.name)).toEqual(['Sales', 'Support']);
        expect(res.body.items[0].stages.map((x: any) => [x.name, x.position])).toEqual([['Qualified', 0], ['Proposal', 1], ['Negotiation', 2], ['Won', 3], ['Lost', 4]]);
        expect(res.body.items[1].id).toBe(support.id);
        // limit/offset paginate; sort and q are not parameters (stripped)
        const page = await api(actor, 'get', '?limit=1&offset=1&sort=name&q=x').expect(200);
        expect(page.body).toMatchObject({ total: 2, limit: 1, offset: 1 });
        expect(page.body.items.map((p: View) => p.id)).toEqual([support.id]);
      }
      await api('outsider', 'get').expect(404);
      await api(null, 'get').expect(401);
    });

    it('AC2.3 AC2.6 AC2.9 get with stages by position; upper-case id; reading changes nothing', async () => {
      const s = await sales();
      const before = [await snapshotPipelines(prisma, W), await snapshotStages(prisma, W)];
      const res = await api('memberA', 'get', `/${s.id.toUpperCase()}`).expect(200);
      expect(Object.keys(res.body).sort()).toEqual(PIPELINE_KEYS);
      expect(pick(res.body.stages)).toEqual(DEFAULT_STAGES);
      await api('memberA', 'get').expect(200);
      expect([await snapshotPipelines(prisma, W), await snapshotStages(prisma, W)]).toEqual(before);
    });

    it('AC2.4 AC2.5 unknown, malformed, foreign and deleted ids are one and the same 404', async () => {
      const del = await create({ name: 'Del' });
      await softDelete(del.id);
      const foreign = await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      const bodies = [];
      for (const id of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), foreign.id, del.id]) {
        const res = await api('ownerA', 'get', `/${id}`).expect(404);
        bodies.push({ ...res.body, path: undefined, timestamp: undefined, requestId: undefined });
        await api('ownerA', 'get', `/${id}/stages`).expect(404);
      }
      for (const b of bodies) expect(b).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Pipeline not found' });
    });

    it('AC2.7 a workspace without pipelines lists an empty array', async () => {
      await prisma.pipeline.updateMany({ where: { workspaceId: W }, data: { deletedAt: new Date() } });
      expect((await api('memberA', 'get').expect(200)).body).toEqual({ items: [], total: 0, limit: 20, offset: 0 });
    });
  });

  describe('S3 rename', () => {
    it('AC3.1 AC3.7 renames; updatedAt changes, createdAt/id/stages do not; the stages are not touched', async () => {
      const p = await create({ name: 'Old' });
      await new Promise((r) => setTimeout(r, 15));
      const res = await api('adminA', 'patch', `/${p.id}`).send({ name: ' Enterprise ' }).expect(200);
      expect(res.body).toMatchObject({ id: p.id, name: 'Enterprise', createdAt: p.createdAt, stages: p.stages, deletedAt: null });
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(p.updatedAt));
    });

    it('AC3.2 the same name or only the case is not a conflict with itself', async () => {
      const s = await sales();
      expect((await api('adminA', 'patch', `/${s.id}`).send({ name: 'Sales' }).expect(200)).body.name).toBe('Sales');
      expect((await api('adminA', 'patch', `/${s.id}`).send({ name: 'SALES' }).expect(200)).body.name).toBe('SALES');
    });

    it('AC3.3 a name of another active pipeline is a 409 (any case) and changes nothing; a deleted name is free', async () => {
      const s = await sales();
      const sup = await create({ name: 'Support' });
      const old = await create({ name: 'Old' });
      await softDelete(old.id);
      const before = await snapshotPipelines(prisma, W);
      const res = await api('adminA', 'patch', `/${s.id}`).send({ name: 'support' }).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, message: 'Pipeline name already exists' });
      expect(JSON.stringify(res.body)).not.toContain(sup.id);
      expect(await snapshotPipelines(prisma, W)).toEqual(before);
      await api('adminA', 'patch', `/${s.id}`).send({ name: 'Old' }).expect(200);
    });

    it('AC3.4 an invalid body names name; stages and service keys are ignored', async () => {
      const s = await sales();
      const before = await snapshotPipelines(prisma, W);
      for (const body of [{}, { id: randomUUID(), workspaceId: fx.B.id, deletedAt: null, stages: [], foo: 1 }, { name: null }, { name: '' }, { name: '  ' }, { name: 'x'.repeat(101) }, { name: 5 }, { name: 'a\u0000b' }, { name: 'a\u200Bb' }]) {
        expect(messages(await api('adminA', 'patch', `/${s.id}`).send(body).expect(400))).toMatch(/name/);
      }
      expect(await snapshotPipelines(prisma, W)).toEqual(before);
      const res = await api('adminA', 'patch', `/${s.id}`).send({ name: 'Keep', stages: [], id: randomUUID() }).expect(200);
      expect(res.body.id).toBe(s.id);
      expect(res.body.stages).toHaveLength(6);
    });

    it('AC3.5 404 for unknown, malformed, foreign and deleted ids, before 409; a malformed id beats a bad body', async () => {
      const del = await create({ name: 'Del' });
      await softDelete(del.id);
      const foreign = await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      for (const id of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), foreign.id, del.id]) {
        notFound(await api('adminA', 'patch', `/${id}`).send({ name: 'Sales' }));
      }
      notFound(await api('adminA', 'patch', '/abc').send({}));
    });

    it('AC3.6 member is 403 and the pipeline is unchanged', async () => {
      const s = await sales();
      await api('memberA', 'patch', `/${s.id}`).send({ name: 'X' }).expect(403);
      expect((await sales()).name).toBe('Sales');
      await api('ownerA', 'patch', `/${s.id}`).send({ name: 'Owner' }).expect(200);
    });
  });

  describe('S4 delete', () => {
    it('AC4.1 AC4.4 AC4.5 deletes (204, no body); the stages stay as they were; it is in the trash with its stages; a second delete is 404', async () => {
      const s = await sales();
      const stagesBefore = await snapshotStages(prisma, W);
      await api('adminA', 'delete', `/${s.id}`).expect(204).expect((r) => expect(r.text).toBe(''));
      notFound(await api('memberA', 'get', `/${s.id}`));
      expect((await api('memberA', 'get').expect(200)).body.items).toEqual([]);
      const trash = (await api('adminA', 'get', '?deleted=only').expect(200)).body;
      expect(trash.items).toHaveLength(1);
      expect(trash.items[0]).toMatchObject({ id: s.id, deletedAt: expect.any(String) });
      expect(pick(trash.items[0].stages)).toEqual(DEFAULT_STAGES);
      expect(await snapshotStages(prisma, W)).toEqual(stagesBefore);
      notFound(await api('adminA', 'delete', `/${s.id}`));
      await api('adminA', 'get', `/${s.id}/stages`).expect(404);
    });

    it('AC4.2 AC4.3 the last pipeline can be deleted; deleting frees the limit and the name', async () => {
      for (let i = 1; i < 10; i++) await create({ name: `P${i}` });
      await api('adminA', 'post').send({ name: 'P10' }).expect(409);
      const s = await sales();
      await api('adminA', 'delete', `/${s.id}`).expect(204);
      await create({ name: 'Sales' });
      await prisma.pipeline.updateMany({ where: { workspaceId: W }, data: { deletedAt: new Date() } });
      expect((await api('memberA', 'get').expect(200)).body).toEqual({ items: [], total: 0, limit: 20, offset: 0 });
    });

    it('AC4.6 AC4.7 404 for foreign and unknown ids; member 403; anonymous 401', async () => {
      const foreign = await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      for (const id of [randomUUID(), foreign.id, 'abc']) notFound(await api('adminA', 'delete', `/${id}`));
      const s = await sales();
      await api('memberA', 'delete', `/${s.id}`).expect(403);
      await api(null, 'delete', `/${s.id}`).expect(401);
      await api('outsider', 'delete', `/${s.id}`).expect(404);
      expect(await count({ deletedAt: null })).toBe(1);
      expect(await prisma.pipeline.count({ where: { workspaceId: fx.B.id, deletedAt: null } })).toBe(1);
    });

    it('AC11.20 the soft-delete guard for /pipelines', async () => {
      const p = await create({ name: 'Guard' });
      await api('adminA', 'delete', `/${p.id}`).expect(204);
      await expectDeletedInvisible({ server, actor: actors.adminA, workspaceId: W, resource: '/pipelines', id: p.id, notFound: 'Pipeline not found', patchBody: { name: 'x' } });
    });
  });

  describe('S5 restore and trash', () => {
    it('AC5.1 AC5.9 AC5.11 round trip: same id, stages and positions; an earlier deleted stage stays deleted; updatedAt moves', async () => {
      const p = await create({ name: 'Round' });
      const gone = p.stages[2];
      await workspaceRequest(server, actors.adminA, 'delete', W, `/pipelines/${p.id}/stages/${gone.id}`).expect(204);
      const before = (await api('memberA', 'get', `/${p.id}`).expect(200)).body as View;
      expect(before.stages.map((s: any) => s.position)).toEqual([0, 1, 2, 3, 4]);
      await api('adminA', 'delete', `/${p.id}`).expect(204);
      await new Promise((r) => setTimeout(r, 15));
      const res = await api('adminA', 'post', `/${p.id}/restore`).expect(200);
      expect(res.body).toMatchObject({ ...before, updatedAt: expect.any(String) });
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(before.updatedAt));
      expect(res.body.createdAt).toBe(before.createdAt);
      expect((await api('memberA', 'get', `/${p.id}`).expect(200)).body).toEqual(res.body);
      expect(await prisma.stage.findUniqueOrThrow({ where: { id: gone.id } })).toMatchObject({ position: null });
      expect(await invariantViolations(prisma)).toEqual([]);
    });

    it('AC5.2 a taken name is a 409 (any case) and the pipeline stays deleted', async () => {
      const s = await sales();
      await api('adminA', 'delete', `/${s.id}`).expect(204);
      await create({ name: 'sales' });
      const before = await snapshotPipelines(prisma, W);
      const res = await api('adminA', 'post', `/${s.id}/restore`).expect(409);
      expect(res.body).toMatchObject({ message: 'Pipeline name already exists' });
      expect(await snapshotPipelines(prisma, W)).toEqual(before);
    });

    it('AC5.3 the limit is a 409 and beats the name; the pipeline stays deleted', async () => {
      const s = await sales();
      await api('adminA', 'delete', `/${s.id}`).expect(204);
      for (let i = 0; i < 10; i++) await create({ name: `P${i}` });
      const res = await api('adminA', 'post', `/${s.id}/restore`).expect(409);
      expect(res.body).toMatchObject({ message: 'Pipeline limit reached: at most 10 active pipelines' });
      expect(await count({ id: s.id, deletedAt: { not: null } })).toBe(1);
      await softDelete((await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: W, name: 'P0' } })).id);
      await create({ name: 'sales' }); // name taken AND limit reached again
      expect(messages(await api('adminA', 'post', `/${s.id}/restore`).expect(409))).toBe('Pipeline limit reached: at most 10 active pipelines');
    });

    it('AC5.4 AC5.5 restoring an active, unknown, malformed or foreign pipeline is a 404; nothing changes', async () => {
      const s = await sales();
      const before = await snapshotPipelines(prisma, W);
      const foreign = await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      for (const id of [s.id, randomUUID(), 'abc', foreign.id]) notFound(await api('adminA', 'post', `/${id}/restore`));
      expect(await snapshotPipelines(prisma, W)).toEqual(before);
    });

    it('AC5.6 the trash lists deleted pipelines by deletedAt desc; AC5.7 AC5.8 roles and deleted values', async () => {
      const p1 = await create({ name: 'P1' });
      const p2 = await create({ name: 'P2' });
      await create({ name: 'Q' });
      await prisma.pipeline.update({ where: { id: p1.id }, data: { deletedAt: new Date('2026-01-01') } });
      await prisma.pipeline.update({ where: { id: p2.id }, data: { deletedAt: new Date('2026-02-01') } });
      const trash = (await api('ownerA', 'get', '?deleted=only').expect(200)).body;
      expect(trash.items.map((p: View) => p.name)).toEqual(['P2', 'P1']);
      expect(trash).toMatchObject({ total: 2, limit: 20, offset: 0 });
      for (const p of trash.items) expect(p.deletedAt).not.toBeNull();
      await api('memberA', 'get', '?deleted=only').expect(403);
      await api('outsider', 'get', '?deleted=only').expect(404);
      await api(null, 'get', '?deleted=only').expect(401);
      for (const q of ['?deleted=', '?deleted=all', '?deleted=true', '?deleted=ONLY', '?deleted=only&deleted=only']) {
        expect(messages(await api('adminA', 'get', q).expect(400))).toMatch(/deleted/);
      }
    });

    it('AC5.6a the trash is paginated (ADR 0005): limit 1..100, offset, total, a total order deletedAt desc / id desc', async () => {
      const at = new Date('2026-03-01T00:00:00.000Z');
      const older = new Date('2026-02-01T00:00:00.000Z');
      // 101 deleted pipelines: 100 share one deletedAt (the tie is broken by id desc), one is older. Deleted names may repeat.
      await prisma.pipeline.createMany({
        data: Array.from({ length: 101 }, (_, i) => ({ workspaceId: W, name: 'Old', deletedAt: i === 100 ? older : at })),
      });
      const tied = (await prisma.pipeline.findMany({ where: { workspaceId: W, deletedAt: at }, select: { id: true } })).map((p) => p.id).sort().reverse();
      const trash = (q: string) => api('adminA', 'get', `?deleted=only${q}`);
      const full = (await trash('&limit=100').expect(200)).body;
      expect(full).toMatchObject({ total: 101, limit: 100, offset: 0 });
      expect(full.items.map((p: View) => p.id)).toEqual(tied);
      for (const p of full.items) expect(p.stages).toEqual([]); // the stage read is ONE query for the page
      const rest = (await trash('&limit=100&offset=100').expect(200)).body;
      expect(rest).toMatchObject({ total: 101, limit: 100, offset: 100 });
      expect(rest.items.map((p: View) => p.deletedAt)).toEqual([older.toISOString()]);
      const mid = (await trash('&limit=2&offset=98').expect(200)).body;
      expect(mid.items.map((p: View) => p.id)).toEqual(tied.slice(98, 100));
      expect((await trash('&offset=1000000').expect(200)).body).toMatchObject({ items: [], total: 101, offset: 1_000_000 });
      expect((await trash('&limit=1').expect(200)).body.items).toHaveLength(1);
      // the default page is 20; the active list is not affected by the trash
      expect((await trash('').expect(200)).body).toMatchObject({ total: 101, limit: 20 });
      expect((await api('adminA', 'get').expect(200)).body).toMatchObject({ total: 1, items: [{ name: 'Sales' }] });
      for (const q of ['&limit=0', '&limit=101', '&limit=1.5', '&limit=abc', '&offset=-1', '&offset=1000001', '&limit=1&limit=2']) {
        expect(messages(await trash(q).expect(400)), q).toMatch(/limit|offset/);
      }
      await api('adminA', 'get', '?limit=101').expect(400); // the active list has the same bounds
      await api('memberA', 'get', '?deleted=only&limit=5').expect(403);
    });

    it('AC5.10 member cannot restore', async () => {
      const s = await sales();
      await softDelete(s.id);
      await api('memberA', 'post', `/${s.id}/restore`).expect(403);
      expect(await count({ id: s.id, deletedAt: { not: null } })).toBe(1);
    });
  });

  describe('S10 defaults', () => {
    it('AC10.6 AC10.7 the default pipeline is an ordinary pipeline: rename, edit, delete; 9 more fit before the limit', async () => {
      const s = await sales();
      await api('adminA', 'patch', `/${s.id}`).send({ name: 'Main' }).expect(200);
      for (let i = 0; i < 9; i++) await create({ name: `P${i}` });
      await api('adminA', 'post').send({ name: 'Last' }).expect(409);
      await api('adminA', 'delete', `/${s.id}`).expect(204);
      await create({ name: 'Last' });
    });
  });

  describe('contract', () => {
    it('AC11.19 the OpenAPI document describes the 12 operations of pipelines and stages', async () => {
      const doc = (await request(server).get('/docs-json').expect(200)).body;
      const base = '/v1/workspaces/{workspaceId}/pipelines';
      const ops = Object.entries(doc.paths as Record<string, Record<string, any>>)
        .filter(([path]) => path.startsWith(base))
        .flatMap(([path, methods]) => Object.entries(methods).map(([method, op]) => ({ key: `${method.toUpperCase()} ${path.slice(base.length)}`, op })));
      expect(ops.map((o) => o.key).sort()).toEqual(
        [
          'GET ', 'POST ', 'GET /{pipelineId}', 'PATCH /{pipelineId}', 'DELETE /{pipelineId}', 'POST /{pipelineId}/restore',
          'GET /{pipelineId}/stages', 'POST /{pipelineId}/stages', 'PUT /{pipelineId}/stages/order',
          'PATCH /{pipelineId}/stages/{stageId}', 'DELETE /{pipelineId}/stages/{stageId}', 'POST /{pipelineId}/stages/{stageId}/restore',
        ].sort(),
      );
      const status = (key: string) => Object.keys(ops.find((o) => o.key === key)!.op.responses);
      expect(status('POST ')).toEqual(expect.arrayContaining(['201', '400', '401', '403', '404', '409', '413']));
      expect(status('PATCH /{pipelineId}')).toEqual(expect.arrayContaining(['200', '400', '403', '409']));
      expect(status('POST /{pipelineId}/restore')).toEqual(expect.arrayContaining(['200', '403', '409']));
      expect(status('POST /{pipelineId}/stages')).toEqual(expect.arrayContaining(['201', '400', '409']));
      expect(status('PUT /{pipelineId}/stages/order')).toEqual(expect.arrayContaining(['200', '400', '403']));
      expect(status('DELETE /{pipelineId}/stages/{stageId}')).toEqual(expect.arrayContaining(['204', '404', '409']));
      expect(status('GET ')).toEqual(expect.arrayContaining(['200', '400', '401', '403', '404']));
    });
  });
});
