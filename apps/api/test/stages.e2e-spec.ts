import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { activeStages, invariantViolations, resetPipelines, seedPipeline } from './support/pipelines.js';
import { expectDeletedInvisible } from './support/soft-delete.js';
import { MALFORMED_IDS, createTenantFixture, snapshotPipelines, snapshotStages, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const STAGE_KEYS = ['createdAt', 'deletedAt', 'id', 'name', 'pipelineId', 'position', 'type', 'updatedAt'];
const messages = (res: { body: { message: unknown } }) => [res.body.message].flat().join('|');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Stage = { id: string; name: string; type: string; position: number | null; updatedAt: string; deletedAt: string | null };

/** Stages of the CRM-037 spec (S6-S9): create/insert, list, patch, reorder, delete, restore, trash. */
describe('stages (CRM-037)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];
  let W: string;
  let P: string; // the "Sales" pipeline of A, six stages Lead..Lost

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
  beforeEach(async () => {
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    P = (await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: W } })).id;
  });
  afterEach(async () => {
    expect(await invariantViolations(prisma)).toEqual([]); // I1-I6 after every scenario
  });

  type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
  const api = (actor: keyof typeof actors | null, method: Method, path = '', pipeline = P, ws = W) =>
    workspaceRequest(server, actor ? actors[actor] : null, method, ws, `/pipelines/${pipeline}/stages${path}`);
  const create = async (body: Record<string, unknown>, pipeline = P) => (await api('adminA', 'post', '', pipeline).send(body).expect(201)).body as Stage;
  const list = async (pipeline = P) => ((await api('memberA', 'get', '', pipeline).expect(200)).body.items as Stage[]);
  const names = async (pipeline = P) => (await list(pipeline)).map((s) => [s.name, s.position]);
  const byName = async (name: string, pipeline = P) => (await list(pipeline)).find((s) => s.name === name)!;
  const NAMES = ['Lead', 'Qualified', 'Proposal', 'Negotiation', 'Won', 'Lost'];
  const dense = (ns: string[]) => ns.map((n, i) => [n, i]);
  const stageNotFound = (res: { status: number; body: any }) => {
    expect(res.status).toBe(404);
    expect({ ...res.body, path: undefined, timestamp: undefined, requestId: undefined }).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Stage not found' });
  };
  const pipelineNotFound = (res: { status: number; body: any }) => {
    expect(res.status).toBe(404);
    expect({ ...res.body, path: undefined, timestamp: undefined, requestId: undefined }).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Pipeline not found' });
  };
  /** A fresh pipeline of A with the given stages (direct insert, dense positions). */
  const pipelineWith = (stageNames: string[], name = `P-${randomUUID()}`) => seedPipeline(prisma, W, name, stageNames);
  const manyNames = (n: number) => Array.from({ length: n }, (_, i) => `S${i}`);

  describe('S6 create', () => {
    it('AC6.1 AC6.16 without a position the stage goes to the end; the others are unchanged; defaults to open', async () => {
      const before = await list();
      const res = await api('adminA', 'post').send({ name: 'Contract' }).expect(201);
      expect(Object.keys(res.body).sort()).toEqual(STAGE_KEYS);
      expect(res.body).toMatchObject({ name: 'Contract', type: 'open', position: 6, pipelineId: P, deletedAt: null });
      expect(res.body.createdAt).toBe(res.body.updatedAt);
      expect(await list()).toEqual([...before, res.body]);
    });

    it.each([
      ['AC6.2 inserts at 1', 1, ['A', 'X', 'B', 'C']],
      ['AC6.3 position 0', 0, ['X', 'A', 'B', 'C']],
      ['AC6.4 position = count', 3, ['A', 'B', 'C', 'X']],
      ['AC6.5 position 15 is clamped to the end', 15, ['A', 'B', 'C', 'X']],
      ['AC6.6 position 19 is clamped to the end', 19, ['A', 'B', 'C', 'X']],
    ])('%s', async (_t, position, expected) => {
      const p = await pipelineWith(['A', 'B', 'C']);
      const res = await api('adminA', 'post', '', p.id).send({ name: 'X', position }).expect(201);
      expect(res.body.position).toBe(expected.indexOf('X'));
      expect(await names(p.id)).toEqual(dense(expected));
    });

    it('AC6.15 shifted stages keep their updatedAt (only the new stage is written)', async () => {
      const before = await list();
      await sleep(15);
      await create({ name: 'First', position: 0 });
      const after = await list();
      for (const s of before) expect(after.find((x) => x.id === s.id)!.updatedAt).toBe(s.updatedAt);
    });

    it('AC6.6 an invalid position is a 400 naming position', async () => {
      for (const position of [-1, 1.5, '1', null, 20, 100, true, []]) {
        expect(messages(await api('adminA', 'post').send({ name: 'X', position }).expect(400)), JSON.stringify(position)).toMatch(/position/);
      }
      expect((await list()).length).toBe(6);
    });

    it('AC6.7 type: the three values pass, anything else is a 400 naming type', async () => {
      for (const type of ['open', 'won', 'lost']) expect((await create({ name: `T-${type}`, type })).type).toBe(type);
      for (const type of ['done', 'OPEN', '', null, 1]) {
        expect(messages(await api('adminA', 'post').send({ name: 'X', type }).expect(400))).toMatch(/type/);
      }
    });

    it('AC6.8 name: trim, bounds, control characters, missing', async () => {
      expect((await create({ name: '  Trim  ' })).name).toBe('Trim');
      expect((await create({ name: '😀'.repeat(100) })).name).toBe('😀'.repeat(100));
      for (const name of ['', '  ', '😀'.repeat(101), 5, null, 'a\u0000b', 'a\nb', 'a\u200Bb']) {
        expect(messages(await api('adminA', 'post').send({ name }).expect(400))).toMatch(/^name/);
      }
      expect(messages(await api('adminA', 'post').send({}).expect(400))).toMatch(/name/);
    });

    it('AC6.9 a taken active name is a 409 in any case; free in another pipeline and after delete; nothing moves', async () => {
      const before = await list();
      for (const name of ['Won', 'won', ' WON ']) {
        const res = await api('adminA', 'post').send({ name, position: 0 }).expect(409);
        expect(res.body).toMatchObject({ statusCode: 409, message: 'Stage name already exists' });
      }
      expect(await list()).toEqual(before);
      const other = await pipelineWith(['Lead']);
      const free = await api('adminA', 'post', '', other.id).send({ name: 'WON' }).expect(201);
      expect(free.body).toMatchObject({ name: 'WON', position: 1, pipelineId: other.id, deletedAt: null });
      await api('adminA', 'delete', `/${(await byName('Lost')).id}`).expect(204);
      expect(await create({ name: 'Lost' })).toMatchObject({ name: 'Lost', position: 5, deletedAt: null });
    });

    it('AC6.10 AC6.11 at 20 active stages: 409 limit (before the name), nothing moves; 19 + 1 deleted is fine', async () => {
      const p = await pipelineWith(manyNames(19));
      await seedDeleted(p.id, 'Old');
      await api('adminA', 'post', '', p.id).send({ name: 'Twentieth' }).expect(201);
      const before = await names(p.id);
      const res = await api('adminA', 'post', '', p.id).send({ name: 'Twenty-first', position: 0 }).expect(409);
      expect(res.body).toMatchObject({ message: 'Stage limit reached: at most 20 active stages per pipeline' });
      expect(messages(await api('adminA', 'post', '', p.id).send({ name: 's0' }).expect(409))).toBe('Stage limit reached: at most 20 active stages per pipeline');
      expect(await names(p.id)).toEqual(before);
      await create({ name: 'Elsewhere' }); // the limit is per pipeline
    });

    it('AC6.12 404 for an unknown, malformed, foreign or deleted pipeline; a malformed id beats a bad body, a valid unknown id a bad body is 400', async () => {
      const del = await pipelineWith(['A']);
      await prisma.pipeline.update({ where: { id: del.id }, data: { deletedAt: new Date() } });
      const foreign = await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      for (const id of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), foreign.id, del.id]) {
        pipelineNotFound(await api('adminA', 'post', '', id).send({ name: 'X' }));
      }
      pipelineNotFound(await api('adminA', 'post', '', 'abc').send({}));
      await api('adminA', 'post', '', randomUUID()).send({}).expect(400);
      expect(await prisma.stage.count({ where: { name: 'X' } })).toBe(0);
    });

    it('AC6.13 member is 403, nothing created', async () => {
      await api('memberA', 'post').send({ name: 'X' }).expect(403);
      await api(null, 'post').send({ name: 'X' }).expect(401);
      await api('outsider', 'post').send({ name: 'X' }).expect(404);
      expect((await list()).length).toBe(6);
    });

    it('AC6.14 mass assignment is ignored; the stage is created in the pipeline of the path', async () => {
      const other = await pipelineWith(['A']);
      const forged = randomUUID();
      const res = await api('adminA', 'post')
        .send({ name: 'Mass', id: forged, pipelineId: other.id, workspaceId: fx.B.id, deletedAt: '2000-01-01T00:00:00Z', createdAt: '2000-01-01T00:00:00Z', updatedAt: '2000-01-01T00:00:00Z', foo: 1 })
        .expect(201);
      expect(res.body).toMatchObject({ pipelineId: P, deletedAt: null });
      expect(res.body.id).not.toBe(forged);
      expect(await prisma.stage.findUniqueOrThrow({ where: { id: res.body.id } })).toMatchObject({ workspaceId: W, pipelineId: P });
      expect(await names(other.id)).toEqual([['A', 0]]);
    });
  });

  const seedDeleted = (pipelineId: string, name: string) =>
    prisma.stage.create({ data: { workspaceId: W, pipelineId, name, position: null, deletedAt: new Date() } });

  describe('S7 list and patch', () => {
    it('AC7.1 AC7.10 the list: by position, any role, the pagination envelope; sort is ignored', async () => {
      for (const actor of ['memberA', 'adminA', 'ownerA'] as const) {
        const res = await api(actor, 'get', '?sort=name').expect(200);
        expect(Object.keys(res.body)).toEqual(['items', 'total', 'limit', 'offset']);
        expect(res.body).toMatchObject({ total: 6, limit: 20, offset: 0 }); // the default page holds all (at most 20 active)
        expect(res.body.items.map((s: Stage) => [s.name, s.position])).toEqual(dense(NAMES));
        expect(Object.keys(res.body.items[0]).sort()).toEqual(STAGE_KEYS);
        const page = await api(actor, 'get', '?limit=2&offset=3').expect(200);
        expect(page.body).toMatchObject({ total: 6, limit: 2, offset: 3 });
        expect(page.body.items.map((s: Stage) => [s.name, s.position])).toEqual(dense(NAMES).slice(3, 5));
      }
      await api('outsider', 'get').expect(404);
      await api(null, 'get').expect(401);
    });

    it('AC7.2 AC7.3 patches name and/or type; position and service keys are ignored; updatedAt moves', async () => {
      const lead = await byName('Lead');
      await sleep(15);
      const res = await api('adminA', 'patch', `/${lead.id}`).send({ name: ' Inbound ', type: 'open', position: 4, id: randomUUID(), pipelineId: randomUUID() }).expect(200);
      expect(res.body).toMatchObject({ id: lead.id, name: 'Inbound', type: 'open', position: 0, pipelineId: P });
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(lead.updatedAt));
      expect((await api('ownerA', 'patch', `/${lead.id}`).send({ type: 'won' }).expect(200)).body).toMatchObject({ name: 'Inbound', type: 'won' });
      for (const type of ['lost', 'open']) await api('adminA', 'patch', `/${lead.id}`).send({ type }).expect(200);
      expect(await invariantViolations(prisma)).toEqual([]);
    });

    it('AC7.4 stages of a deleted pipeline are not found: list, patch', async () => {
      const lead = await byName('Lead');
      await prisma.pipeline.update({ where: { id: P }, data: { deletedAt: new Date() } });
      pipelineNotFound(await api('memberA', 'get'));
      pipelineNotFound(await api('adminA', 'patch', `/${lead.id}`).send({ name: 'X' }));
      pipelineNotFound(await api('adminA', 'get', '?deleted=only'));
    });

    it('AC7.5 AC7.6 an empty or invalid patch is a 400 and changes nothing', async () => {
      const lead = await byName('Lead');
      const before = await snapshotStages(prisma, W);
      for (const body of [{}, { position: 0 }, { id: randomUUID(), pipelineId: P, workspaceId: W, deletedAt: null, foo: 1 }]) {
        expect(messages(await api('adminA', 'patch', `/${lead.id}`).send(body).expect(400))).toMatch(/name|type|body/);
      }
      await api('adminA', 'patch', `/${lead.id}`).set('Content-Type', 'application/json').send('nope').expect(400);
      for (const body of [{ name: null }, { name: '' }, { name: '  ' }, { name: 'x'.repeat(101) }, { name: 5 }, { name: 'a\u0000b' }, { type: null }, { type: 'done' }, { type: 1 }]) {
        expect(messages(await api('adminA', 'patch', `/${lead.id}`).send(body).expect(400))).toMatch(/name|type/);
      }
      const both = await api('adminA', 'patch', `/${lead.id}`).send({ name: '', type: 'x' }).expect(400);
      expect(messages(both)).toMatch(/name/);
      expect(messages(both)).toMatch(/type/);
      expect(await snapshotStages(prisma, W)).toEqual(before);
    });

    it('AC7.7 a name of another active stage is a 409; the own name in another case and a deleted name are fine', async () => {
      const lead = await byName('Lead');
      const before = await snapshotStages(prisma, W);
      const res = await api('adminA', 'patch', `/${lead.id}`).send({ name: 'won' }).expect(409);
      expect(res.body).toMatchObject({ message: 'Stage name already exists' });
      expect(await snapshotStages(prisma, W)).toEqual(before);
      await api('adminA', 'patch', `/${lead.id}`).send({ name: 'LEAD' }).expect(200);
      await api('adminA', 'delete', `/${(await byName('Lost')).id}`).expect(204);
      await api('adminA', 'patch', `/${lead.id}`).send({ name: 'Lost' }).expect(200);
    });

    it('AC7.8 AC7.9 AC7.11 stage 404 for unknown, malformed, other pipeline, other workspace, deleted ids; order is not a stage id; no GET one', async () => {
      const other = await pipelineWith(['Elsewhere']);
      const foreign = await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      const gone = await seedDeleted(P, 'Gone');
      for (const id of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), other.stages[0]!.id, foreign.id, gone.id, 'order']) {
        stageNotFound(await api('adminA', 'patch', `/${id}`).send({ name: 'Zzz' }));
      }
      await api('adminA', 'get', `/${(await byName('Lead')).id}`).expect(404);
    });

    it('AC7.10 member cannot patch', async () => {
      const lead = await byName('Lead');
      await api('memberA', 'patch', `/${lead.id}`).send({ name: 'X' }).expect(403);
      await api(null, 'patch', `/${lead.id}`).send({ name: 'X' }).expect(401);
      expect((await byName('Lead')).id).toBe(lead.id);
    });
  });

  describe('S8 reorder', () => {
    const order = (ids: string[], actor: keyof typeof actors = 'adminA', pipeline = P) => api(actor, 'put', '/order', pipeline).send({ stageIds: ids });
    const idsOf = async (pipeline = P) => (await list(pipeline)).map((s) => s.id);

    it('AC8.1 AC8.11 reorders; the response and both reads show the new order; updatedAt stays', async () => {
      const p = await pipelineWith(['A', 'B', 'C', 'D']);
      const [a, b, c, d] = await idsOf(p.id);
      const before = await list(p.id);
      const res = await order([c!, a!, d!, b!], 'adminA', p.id).expect(200);
      expect(res.body.items.map((s: Stage) => [s.name, s.position])).toEqual([['C', 0], ['A', 1], ['D', 2], ['B', 3]]);
      expect(await names(p.id)).toEqual([['C', 0], ['A', 1], ['D', 2], ['B', 3]]);
      expect((await workspaceRequest(server, actors.memberA, 'get', W, `/pipelines/${p.id}`).expect(200)).body.stages.map((s: Stage) => s.name)).toEqual(['C', 'A', 'D', 'B']);
      for (const s of res.body.items) expect(s.updatedAt).toBe(before.find((x) => x.id === s.id)!.updatedAt);
      expect((await prisma.pipeline.findUniqueOrThrow({ where: { id: p.id } })).updatedAt).toEqual((await prisma.pipeline.findUniqueOrThrow({ where: { id: p.id } })).createdAt);
    });

    it('AC8.2 AC8.3 AC8.8 the same order is idempotent; one stage; upper-case ids', async () => {
      const ids = await idsOf();
      expect((await order(ids).expect(200)).body.items.map((s: Stage) => s.id)).toEqual(ids);
      expect((await order(ids.map((i) => i.toUpperCase()).reverse()).expect(200)).body.items.map((s: Stage) => s.id)).toEqual([...ids].reverse());
      const one = await pipelineWith(['Only']);
      const [only] = await idsOf(one.id);
      expect((await order([only!], 'adminA', one.id).expect(200)).body.items).toHaveLength(1);
    });

    it('AC8.4 AC8.5 AC8.13 an incomplete list, or one with a foreign/deleted/unknown stage, is the SAME 400 and changes nothing', async () => {
      const ids = await idsOf();
      const other = await pipelineWith(['Elsewhere']);
      const foreignB = await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      const gone = await seedDeleted(P, 'Gone');
      const before = [await snapshotStages(prisma, W), await snapshotStages(prisma, fx.B.id)];
      const bodies = [];
      for (const bad of [ids.slice(1), ids.slice(0, 3), [...ids, other.stages[0]!.id], [...ids, foreignB.id], [...ids, gone.id], [...ids, randomUUID()], [...ids.slice(1), foreignB.id], [...ids.slice(1), other.stages[0]!.id]]) {
        const res = await order(bad).expect(400);
        bodies.push({ ...res.body, path: undefined, timestamp: undefined, requestId: undefined });
      }
      for (const b of bodies) expect(b).toEqual(bodies[0]);
      expect(bodies[0]).toMatchObject({ statusCode: 400, message: ['stageIds: must list every active stage of the pipeline exactly once; reload the stages and retry'] });
      expect([await snapshotStages(prisma, W), await snapshotStages(prisma, fx.B.id)]).toEqual(before);
    });

    it('AC8.6 AC8.7 duplicates (also in another case) and a bad shape are a 400 naming stageIds', async () => {
      const ids = await idsOf();
      const before = await snapshotStages(prisma, W);
      const bad: unknown[] = [
        [ids[0], ids[0], ...ids.slice(1)], [ids[0]!.toUpperCase(), ...ids], undefined, null, [], 'x', {}, ['abc'], [1], [null], Array.from({ length: 21 }, () => randomUUID()),
      ];
      for (const stageIds of bad) {
        expect(messages(await api('adminA', 'put', '/order').send({ stageIds }).expect(400)), JSON.stringify(stageIds)).toMatch(/stageIds/);
      }
      expect(messages(await api('adminA', 'put', '/order').send({}).expect(400))).toMatch(/stageIds/);
      expect(messages(await api('adminA', 'put', '/order').set('Content-Type', 'application/json').send('nope').expect(400))).toBeTruthy();
      expect(await snapshotStages(prisma, W)).toEqual(before);
    });

    it('AC8.9 404 for an unknown, malformed, foreign or deleted pipeline, for any valid body', async () => {
      const del = await pipelineWith(['A']);
      await prisma.pipeline.update({ where: { id: del.id }, data: { deletedAt: new Date() } });
      const foreign = await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: fx.B.id } });
      for (const id of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), foreign.id, del.id]) {
        pipelineNotFound(await order([randomUUID()], 'adminA', id));
      }
    });

    it('AC8.10 a stale list (a stage was added meanwhile) is a 400; reload and retry works', async () => {
      const stale = await idsOf();
      await create({ name: 'Added' });
      await order(stale).expect(400);
      expect((await order(await idsOf()).expect(200)).body.items).toHaveLength(7);
    });

    it('AC8.12 member is 403, order unchanged; AC8.14 twenty stages reorder', async () => {
      const ids = await idsOf();
      await order([...ids].reverse(), 'memberA').expect(403);
      await order(ids, 'outsider').expect(404);
      await api(null, 'put', '/order').send({ stageIds: ids }).expect(401);
      expect(await names()).toEqual(dense(NAMES));
      const p = await pipelineWith(manyNames(20));
      const all = await idsOf(p.id);
      expect((await order([...all].reverse(), 'adminA', p.id).expect(200)).body.items.map((s: Stage) => s.position)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    });

    it('a deleted stage takes no part in a reorder and keeps position null', async () => {
      const gone = await seedDeleted(P, 'Gone');
      const ids = await idsOf();
      const res = await order([...ids].reverse()).expect(200);
      expect(res.body.items).toHaveLength(6);
      expect((await prisma.stage.findUniqueOrThrow({ where: { id: gone.id } })).position).toBeNull();
    });

    it('PATCH on order is a stage 404 (AC7.9); GET and PUT of other shapes do not match', async () => {
      stageNotFound(await api('adminA', 'patch', '/order').send({ name: 'x' }));
      await api('adminA', 'post', '/order').send({}).expect(404);
    });
  });

  describe('S9 delete, restore, trash', () => {
    it.each([
      ['AC9.1 a middle stage', 'Qualified', ['Lead', 'Proposal', 'Negotiation', 'Won', 'Lost']],
      ['AC9.2 the first', 'Lead', ['Qualified', 'Proposal', 'Negotiation', 'Won', 'Lost']],
      ['AC9.2 the last', 'Lost', ['Lead', 'Qualified', 'Proposal', 'Negotiation', 'Won']],
    ])('%s: 204, positions closed up, the stage is in the trash with position null', async (_t, name, expected) => {
      const target = await byName(name);
      const before = await list();
      await api('adminA', 'delete', `/${target.id}`).expect(204).expect((r) => expect(r.text).toBe(''));
      expect(await names()).toEqual(dense(expected));
      for (const s of await list()) expect(s.updatedAt).toBe(before.find((x) => x.id === s.id)!.updatedAt);
      const trash = (await api('adminA', 'get', '?deleted=only').expect(200)).body.items as Stage[];
      expect(trash).toHaveLength(1);
      expect(trash[0]).toMatchObject({ id: target.id, position: null, name });
      expect(trash[0]!.deletedAt).not.toBeNull();
    });

    it('AC9.2a the trash is paginated (ADR 0005): limit 1..100, offset, total, a total order deletedAt desc / id desc', async () => {
      const at = new Date('2026-03-01T00:00:00.000Z');
      const older = new Date('2026-02-01T00:00:00.000Z');
      // 101 deleted stages of P: 100 share one deletedAt (the tie is broken by id desc), one is older; deleted names may repeat
      await prisma.stage.createMany({
        data: Array.from({ length: 101 }, (_, i) => ({ workspaceId: W, pipelineId: P, name: 'Old', position: null, deletedAt: i === 100 ? older : at })),
      });
      const tied = (await prisma.stage.findMany({ where: { pipelineId: P, deletedAt: at }, select: { id: true } })).map((s) => s.id).sort().reverse();
      const trash = (q: string) => api('adminA', 'get', `?deleted=only${q}`);
      const full = (await trash('&limit=100').expect(200)).body;
      expect(full).toMatchObject({ total: 101, limit: 100, offset: 0 });
      expect(full.items.map((s: Stage) => s.id)).toEqual(tied);
      const rest = (await trash('&limit=100&offset=100').expect(200)).body;
      expect(rest).toMatchObject({ total: 101, limit: 100, offset: 100 });
      expect(rest.items.map((s: Stage) => s.deletedAt)).toEqual([older.toISOString()]);
      expect((await trash('&limit=2&offset=98').expect(200)).body.items.map((s: Stage) => s.id)).toEqual(tied.slice(98, 100));
      expect((await trash('&offset=1000000').expect(200)).body).toMatchObject({ items: [], total: 101, offset: 1_000_000 });
      expect((await trash('').expect(200)).body).toMatchObject({ total: 101, limit: 20 });
      expect(await names()).toEqual(dense(NAMES)); // the active list is not affected
      for (const q of ['&limit=0', '&limit=101', '&limit=1.5', '&limit=abc', '&offset=-1', '&offset=1000001', '&limit=1&limit=2']) {
        expect(messages(await trash(q).expect(400)), q).toMatch(/limit|offset/);
      }
      await api('adminA', 'get', '?limit=101').expect(400); // the active list has the same bounds
      await api('memberA', 'get', '?deleted=only&limit=5').expect(403);
      // another pipeline's trash is separate; a foreign workspace or an unknown pipeline is a 404
      const other = await pipelineWith(['A']);
      expect((await api('adminA', 'get', '?deleted=only', other.id).expect(200)).body).toMatchObject({ items: [], total: 0 });
      pipelineNotFound(await api('adminA', 'get', '?deleted=only', randomUUID()));
    });

    it('AC9.3 the last active stage cannot be deleted (deleted ones do not count)', async () => {
      const p = await pipelineWith(['Only']);
      await seedDeleted(p.id, 'Old');
      const [only] = await list(p.id);
      const before = await snapshotStages(prisma, W);
      const res = await api('adminA', 'delete', `/${only!.id}`, p.id).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, message: 'Pipeline must keep at least one stage' });
      expect(await snapshotStages(prisma, W)).toEqual(before);
    });

    it('AC9.4 deleting frees the limit and the name', async () => {
      const p = await pipelineWith(manyNames(20));
      await api('adminA', 'post', '', p.id).send({ name: 'X' }).expect(409);
      const [first] = await list(p.id);
      await api('adminA', 'delete', `/${first!.id}`, p.id).expect(204);
      await api('adminA', 'post', '', p.id).send({ name: 'S0' }).expect(201);
    });

    it('AC9.5 AC9.6 AC9.10 repeated delete, restore of an active, unknown or malformed stage: Stage 404; a bad pipeline: Pipeline 404', async () => {
      const lead = await byName('Lead');
      await api('adminA', 'delete', `/${lead.id}`).expect(204);
      stageNotFound(await api('adminA', 'delete', `/${lead.id}`));
      const qualified = await byName('Qualified');
      stageNotFound(await api('adminA', 'post', `/${qualified.id}/restore`));
      const other = await pipelineWith(['Elsewhere']);
      for (const id of [randomUUID(), 'abc', other.stages[0]!.id]) {
        stageNotFound(await api('adminA', 'delete', `/${id}`));
        stageNotFound(await api('adminA', 'post', `/${id}/restore`));
      }
      pipelineNotFound(await api('adminA', 'delete', `/${qualified.id}`, randomUUID()));
      pipelineNotFound(await api('adminA', 'post', `/${lead.id}/restore`, other.id.replace(/.$/, (c) => (c === '0' ? '1' : '0'))));
      expect((await list()).length).toBe(5);
    });

    it('AC9.7 AC9.14 restore goes to the END; id, name, type, createdAt kept; updatedAt moves; the others unchanged', async () => {
      const b = await byName('Qualified');
      await api('adminA', 'delete', `/${b.id}`).expect(204);
      const mid = await list();
      await sleep(15);
      const res = await api('adminA', 'post', `/${b.id}/restore`).expect(200);
      expect(res.body).toMatchObject({ id: b.id, name: 'Qualified', type: b.type, position: 5, deletedAt: null });
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(b.updatedAt));
      expect((await list()).slice(0, 5)).toEqual(mid);
      expect((await api('adminA', 'get', '?deleted=only').expect(200)).body.items).toEqual([]);
    });

    it('AC9.8 AC9.9 restore: 409 for a taken name and for the limit (limit first); the stage stays deleted', async () => {
      const q = await byName('Qualified');
      await api('adminA', 'delete', `/${q.id}`).expect(204);
      await create({ name: 'qualified' });
      const before = await snapshotStages(prisma, W);
      expect((await api('adminA', 'post', `/${q.id}/restore`).expect(409)).body).toMatchObject({ message: 'Stage name already exists' });
      expect(await snapshotStages(prisma, W)).toEqual(before);
      const p = await pipelineWith(manyNames(20));
      const g = await seedDeleted(p.id, 'S0');
      expect((await api('adminA', 'post', `/${g.id}/restore`, p.id).expect(409)).body).toMatchObject({ message: 'Stage limit reached: at most 20 active stages per pipeline' });
      expect((await prisma.stage.findUniqueOrThrow({ where: { id: g.id } })).deletedAt).not.toBeNull();
    });

    it('AC9.11 restore of a stage in a deleted pipeline is a pipeline 404', async () => {
      const lead = await byName('Lead');
      await api('adminA', 'delete', `/${lead.id}`).expect(204);
      await prisma.pipeline.update({ where: { id: P }, data: { deletedAt: new Date() } });
      pipelineNotFound(await api('adminA', 'post', `/${lead.id}/restore`));
      pipelineNotFound(await api('adminA', 'delete', `/${lead.id}`));
    });

    it('AC9.12 AC9.13 the trash is ordered by deletedAt desc, role-gated and validated; member cannot delete or restore', async () => {
      const b = await byName('Qualified');
      const d = await byName('Negotiation');
      await api('adminA', 'delete', `/${b.id}`).expect(204);
      await prisma.stage.update({ where: { id: b.id }, data: { deletedAt: new Date('2026-01-01') } });
      await api('adminA', 'delete', `/${d.id}`).expect(204);
      const trash = (await api('ownerA', 'get', '?deleted=only').expect(200)).body.items as Stage[];
      expect(trash.map((s) => s.name)).toEqual(['Negotiation', 'Qualified']);
      for (const s of trash) expect(s).toMatchObject({ position: null });
      await api('memberA', 'get', '?deleted=only').expect(403);
      expect(messages(await api('adminA', 'get', '?deleted=all').expect(400))).toMatch(/deleted/);
      const before = await snapshotStages(prisma, W);
      await api('memberA', 'delete', `/${(await byName('Lead')).id}`).expect(403);
      await api('memberA', 'post', `/${b.id}/restore`).expect(403);
      await api(null, 'delete', `/${b.id}`).expect(401);
      await api('outsider', 'post', `/${b.id}/restore`).expect(404);
      expect(await snapshotStages(prisma, W)).toEqual(before);
    });

    it('AC11.20 the soft-delete guard for /pipelines/P/stages', async () => {
      const q = await byName('Qualified');
      await api('adminA', 'delete', `/${q.id}`).expect(204);
      await expectDeletedInvisible({
        server, actor: actors.adminA, workspaceId: W, resource: `/pipelines/${P}/stages`, id: q.id, notFound: 'Stage not found', patchBody: { name: 'x' }, getById: false,
      });
      expect(await names()).toEqual(dense(['Lead', 'Proposal', 'Negotiation', 'Won', 'Lost']));
    });

    it('a pipeline delete does not touch stages; positions are dense after restore (spec clarification 2)', async () => {
      const q = await byName('Qualified');
      await api('adminA', 'delete', `/${q.id}`).expect(204);
      await workspaceRequest(server, actors.adminA, 'delete', W, `/pipelines/${P}`).expect(204);
      await workspaceRequest(server, actors.adminA, 'post', W, `/pipelines/${P}/restore`).expect(200);
      expect(await activeStages(prisma, P)).toEqual(dense(['Lead', 'Proposal', 'Negotiation', 'Won', 'Lost']));
      expect(await snapshotPipelines(prisma, W)).toBeTruthy();
    });
  });
});
