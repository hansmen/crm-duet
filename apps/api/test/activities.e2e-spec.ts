import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createNote, invariantIA, snapshotActivities } from './support/activities.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import { resetPipelines } from './support/pipelines.js';
import { addMember, createTenantFixture, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const KEYS = [
  'author', 'authorId', 'body', 'company', 'companyId', 'contact', 'contactId', 'createdAt', 'deal', 'dealId', 'deletedAt', 'id', 'payload',
  'type', 'updatedAt',
];
const messages = (res: { body: { message: unknown } }) => [res.body.message].flat().map(String);
type View = Record<string, any> & { id: string };
type Actors = TenantFixture['actors'];
type Method = 'get' | 'post' | 'patch' | 'delete';

/** Activities of the CRM-039 spec: notes, system events of deals, the cursor feed, roles (isolation: activities-isolation). */
describe('activities (CRM-039)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: Actors;
  let W: string;
  let st: { Lead: string; Qualified: string; Won: string };
  let otherPipelineStage: string;
  const createdDeals: string[] = [];

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    W = fx.A.id;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    const stage = async (name: string) => (await prisma.stage.findFirstOrThrow({ where: { workspaceId: W, name, deletedAt: null } })).id;
    st = { Lead: await stage('Lead'), Qualified: await stage('Qualified'), Won: await stage('Won') };
    const p2 = await prisma.pipeline.create({ data: { workspaceId: W, name: 'Second' } });
    otherPipelineStage = (await prisma.stage.create({ data: { workspaceId: W, pipelineId: p2.id, name: 'Other', position: 0 } })).id;
  });
  afterAll(async () => {
    try {
      expect(await invariantIA(prisma, createdDeals)).toEqual([]);
    } finally {
      await fx.cleanup();
      await app.close();
    }
  });
  beforeEach(async () => {
    const both = { in: [fx.A.id, fx.B.id] };
    await prisma.activity.deleteMany({ where: { workspaceId: both } });
    await prisma.task.deleteMany({ where: { workspaceId: both } });
    await prisma.deal.deleteMany({ where: { workspaceId: both } });
    await prisma.contact.deleteMany({ where: { workspaceId: both } });
    await prisma.company.deleteMany({ where: { workspaceId: both } });
    createdDeals.length = 0;
  });

  const api = (actor: keyof Actors | null, method: Method, path = '', ws = W) =>
    workspaceRequest(server, actor ? actors[actor] : null, method, ws, `/activities${path}`);
  const other = (actor: keyof Actors, method: Method, resource: string, ws = W) => workspaceRequest(server, actors[actor], method, ws, resource);
  const contact = (firstName: string, extra: Record<string, unknown> = {}) => prisma.contact.create({ data: { workspaceId: W, firstName, ...extra } });
  const company = (name: string) => prisma.company.create({ data: { workspaceId: W, name } });
  const seedDeal = (title: string) => createDeal(prisma, W, st.Lead, title); // direct insert: no events
  const note = async (body: Record<string, unknown>, actor: keyof Actors = 'memberA') =>
    (await api(actor, 'post').send({ body: 'Hello', ...body }).expect(201)).body as View;
  const newDeal = async (body: Record<string, unknown> = {}, actor: keyof Actors = 'memberA') => {
    const res = await other(actor, 'post', '/deals').send({ title: 'Deal', stageId: st.Lead, ...body }).expect(201);
    createdDeals.push(res.body.id);
    return res.body as View;
  };
  const move = (dealId: string, stageId: string, actor: keyof Actors = 'memberA') => other(actor, 'post', `/deals/${dealId}/move`).send({ stageId });
  const feed = async (query: string, actor: keyof Actors = 'memberA') =>
    (await api(actor, 'get', `?${query}`).expect(200)).body as { items: View[]; nextCursor: string | null; limit: number };
  const row = (id: string) => prisma.activity.findFirstOrThrow({ where: { id } });
  const count = (where: Record<string, unknown> = {}) => prisma.activity.count({ where: { workspaceId: W, ...where } });

  describe('S1 create a note', () => {
    it('AC1.1 minimum: 201, exact keys, type note, trimmed body, the caller is the author, one row, Cache-Control: no-store', async () => {
      const d = await seedDeal('Big deal');
      const res = await api('memberA', 'post').send({ body: '  Called the client  ', dealId: d.id }).expect(201);
      expect(Object.keys(res.body).sort()).toEqual(KEYS);
      expect(res.body).toMatchObject({
        type: 'note', body: 'Called the client', payload: null, authorId: actors.memberA.userId,
        author: { userId: actors.memberA.userId, email: actors.memberA.email }, contactId: null, contact: null, companyId: null, company: null,
        dealId: d.id, deal: { id: d.id, title: 'Big deal' }, deletedAt: null,
      });
      expect(res.body.createdAt).toBe(res.body.updatedAt);
      expect(Math.abs(Date.now() - Date.parse(res.body.createdAt))).toBeLessThan(10_000);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(await count()).toBe(1);
    });

    it('AC1.2 any combination of 1-3 targets, projections filled, ids canonicalized; a note shows in each target feed', async () => {
      const c = await contact('Олена', { lastName: 'Коваль' });
      const co = await company('Acme');
      const d = await seedDeal('Deal');
      const res = await api('memberA', 'post').send({ body: 'Рядок 1\nРядок 2', contactId: c.id.toUpperCase(), companyId: co.id, dealId: d.id }).expect(201);
      expect(res.body).toMatchObject({
        body: 'Рядок 1\nРядок 2', contactId: c.id, contact: { id: c.id, firstName: 'Олена', lastName: 'Коваль' },
        companyId: co.id, company: { id: co.id, name: 'Acme' }, dealId: d.id, deal: { id: d.id, title: 'Deal' },
      });
      for (const q of [`contactId=${c.id}`, `companyId=${co.id}`, `dealId=${d.id}`]) expect((await feed(q)).items.map((i) => i.id)).toEqual([res.body.id]);
      const onlyContact = await note({ contactId: c.id });
      expect(onlyContact).toMatchObject({ contactId: c.id, companyId: null, dealId: null });
    });

    it('AC1.2 no target is a 400 "body: must contain at least one of: contactId, companyId, dealId"; nothing is created', async () => {
      const res = await api('memberA', 'post').send({ body: 'x' }).expect(400);
      expect(messages(res)).toEqual(['body: must contain at least one of: contactId, companyId, dealId']);
      expect(await count()).toBe(0);
    });

    const bad: [string, Record<string, unknown>, string][] = [
      ['body missing', { body: undefined }, 'body'],
      ['body empty', { body: '' }, 'body'],
      ['body spaces', { body: '   ' }, 'body'],
      ['body 5001 code points', { body: 'я'.repeat(5001) }, 'body'],
      ['body Cc', { body: 'a\u0007b' }, 'body'],
      ['body Cf (bidi)', { body: 'a\u202Eb' }, 'body'],
      ['body not a string', { body: 123 }, 'body'],
      ['contactId not a UUID', { contactId: 'nope' }, 'contactId'],
      ['companyId not a UUID', { companyId: 5 }, 'companyId'],
      ['dealId not a UUID', { dealId: 'nope' }, 'dealId'],
    ];
    it.each(bad)('AC1.3 %s is a 400 that names the field; nothing is created', async (_n, body, field) => {
      const res = await api('memberA', 'post').send({ body: 'ok', dealId: randomUUID(), ...body }).expect(400);
      expect(messages(res).every((m) => m.startsWith(field))).toBe(true);
      expect(await count()).toBe(0);
    });

    it('AC1.3 an empty body and a non-JSON body are a 400 that names body; 5000 code points are fine', async () => {
      for (const send of [api('memberA', 'post'), api('memberA', 'post').type('text/plain').send('nope'), api('memberA', 'post').send('{"body":')]) {
        const res = await send.expect(400);
        expect(messages(res).some((m) => m.startsWith('body'))).toBe(true);
      }
      expect(await count()).toBe(0);
      const d = await seedDeal('D');
      await api('memberA', 'post').send({ body: 'я'.repeat(5000), dealId: d.id }).expect(201);
    });

    it('AC1.4 an unknown, foreign or deleted target is a 404 in the order Contact, Company, Deal; nothing is created', async () => {
      const cB = await prisma.contact.create({ data: { workspaceId: fx.B.id, firstName: 'B' } });
      const delC = await contact('Deleted', { deletedAt: new Date() });
      const co = await company('Co');
      const d = await seedDeal('D');
      const nf = (what: string) => expect.objectContaining({ statusCode: 404, message: `${what} not found` });
      expect((await api('memberA', 'post').send({ body: 'x', contactId: randomUUID() }).expect(404)).body).toEqual(nf('Contact'));
      expect((await api('memberA', 'post').send({ body: 'x', contactId: cB.id }).expect(404)).body).toEqual(nf('Contact'));
      expect((await api('memberA', 'post').send({ body: 'x', contactId: delC.id }).expect(404)).body).toEqual(nf('Contact'));
      expect((await api('memberA', 'post').send({ body: 'x', contactId: randomUUID(), companyId: randomUUID(), dealId: randomUUID() }).expect(404)).body).toEqual(nf('Contact'));
      expect((await api('memberA', 'post').send({ body: 'x', companyId: randomUUID(), dealId: randomUUID() }).expect(404)).body).toEqual(nf('Company'));
      expect((await api('memberA', 'post').send({ body: 'x', companyId: co.id, dealId: randomUUID() }).expect(404)).body).toEqual(nf('Deal'));
      await prisma.deal.update({ where: { id: d.id }, data: { deletedAt: new Date() } });
      expect((await api('memberA', 'post').send({ body: 'x', dealId: d.id }).expect(404)).body).toEqual(nf('Deal'));
      expect(await count()).toBe(0);
    });

    it('AC1.5 type, payload, authorId, id, workspaceId, createdAt, deletedAt in the body are ignored', async () => {
      const d = await seedDeal('D');
      const forged = randomUUID();
      const res = await api('memberA', 'post')
        .send({ body: 'x', dealId: d.id, type: 'deal_created', payload: { stage: {} }, authorId: actors.ownerA.userId, id: forged, workspaceId: fx.B.id, createdAt: '2001-01-01T00:00:00Z', deletedAt: '2001-01-01T00:00:00Z' })
        .expect(201);
      expect(res.body).toMatchObject({ type: 'note', payload: null, authorId: actors.memberA.userId, deletedAt: null });
      expect(res.body.id).not.toBe(forged);
      expect(await row(res.body.id)).toMatchObject({ workspaceId: W, type: 'note', payload: null, deletedAt: null });
      expect(Date.parse(res.body.createdAt)).toBeGreaterThan(Date.parse('2020-01-01'));
    });
  });

  describe('S2 edit, delete, trash, restore', () => {
    let d: { id: string };
    beforeEach(async () => {
      d = await seedDeal('D');
    });

    it('AC2.1 the author edits the text: 200, new body (trimmed), updatedAt > createdAt, targets and author unchanged (target keys ignored)', async () => {
      const c = await contact('C');
      const n = await note({ dealId: d.id });
      await new Promise((r) => setTimeout(r, 15));
      const res = await api('memberA', 'patch', `/${n.id}`).send({ body: ' Edited ', contactId: c.id, dealId: randomUUID(), authorId: actors.ownerA.userId, type: 'deal_created' }).expect(200);
      expect(res.body).toMatchObject({ id: n.id, body: 'Edited', type: 'note', dealId: d.id, contactId: null, authorId: actors.memberA.userId, createdAt: n.createdAt });
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(res.body.createdAt));
      expect((await row(n.id)).body).toBe('Edited');
      for (const bad of [{}, { body: '' }, { body: '  ' }, { body: null }, { body: 'x'.repeat(5001) }]) {
        const r = await api('memberA', 'patch', `/${n.id}`).send(bad).expect(400);
        expect(messages(r).some((m) => m.startsWith('body'))).toBe(true);
      }
      expect((await row(n.id)).body).toBe('Edited');
    });

    it('AC2.2 nobody but the author edits a note: another member, an admin and the owner get 403, the text is unchanged', async () => {
      const mine = await note({ dealId: d.id }, 'memberA');
      const theirs = await note({ dealId: d.id, body: 'admin note' }, 'adminA');
      for (const actor of ['adminA', 'ownerA'] as const) {
        const res = await api(actor, 'patch', `/${mine.id}`).send({ body: 'hijack' }).expect(403);
        expect(res.body).toMatchObject({ statusCode: 403, message: 'Insufficient role' });
      }
      await api('memberA', 'patch', `/${theirs.id}`).send({ body: 'hijack' }).expect(403);
      await api('ownerA', 'patch', `/${theirs.id}`).send({ body: 'hijack' }).expect(403);
      expect([(await row(mine.id)).body, (await row(theirs.id)).body]).toEqual(['Hello', 'admin note']);
    });

    it('AC2.3 DELETE: the author (any role) or an admin/owner: 204 and gone from the feed; another member 403; a repeat is 404', async () => {
      const a = await note({ dealId: d.id }, 'memberA');
      const b = await note({ dealId: d.id }, 'adminA');
      const c = await note({ dealId: d.id }, 'memberA');
      await api('memberA', 'delete', `/${b.id}`).expect(403);
      expect((await row(b.id)).deletedAt).toBeNull();
      await api('memberA', 'delete', `/${a.id}`).expect(204);
      await api('adminA', 'delete', `/${b.id}`).expect(204); // the author, an admin
      await api('ownerA', 'delete', `/${c.id}`).expect(204); // not the author, the owner
      for (const id of [a.id, b.id, c.id]) {
        expect((await row(id)).deletedAt).not.toBeNull();
        await api('memberA', 'delete', `/${id}`).expect(404);
      }
      expect((await feed(`dealId=${d.id}`)).items).toEqual([]);
    });

    it('AC2.4 a system event cannot be edited or deleted by anyone (409), not even by its actor or the owner; the row is unchanged', async () => {
      const deal = await newDeal();
      const [ev] = (await feed(`dealId=${deal.id}`)).items;
      expect(ev).toMatchObject({ type: 'deal_created' });
      const before = await snapshotActivities(prisma, W);
      for (const actor of ['memberA', 'adminA', 'ownerA'] as const) {
        expect((await api(actor, 'patch', `/${ev!.id}`).send({ body: 'x' }).expect(409)).body).toMatchObject({ statusCode: 409, message: 'System activities cannot be changed' });
        expect((await api(actor, 'delete', `/${ev!.id}`).expect(409)).body).toMatchObject({ message: 'System activities cannot be changed' });
      }
      expect(await snapshotActivities(prisma, W)).toEqual(before);
    });

    it('AC2.5 unknown / foreign / deleted / malformed ids are 404 "Activity not found"; the order is 404, 409, 403', async () => {
      const foreignDeal = await createDeal(prisma, fx.B.id, (await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.B.id, position: 0 } })).id, 'B');
      const foreign = await createNote(prisma, fx.B.id, 'secret-B', { dealId: foreignDeal.id });
      const gone = await note({ dealId: d.id });
      await api('memberA', 'delete', `/${gone.id}`).expect(204);
      const expect404 = (res: { status: number; body: unknown }) => {
        expect(res.status).toBe(404);
        expect(res.body).toMatchObject({ statusCode: 404, message: 'Activity not found' });
      };
      for (const id of [randomUUID(), foreign.id, gone.id, 'not-a-uuid', '123']) {
        expect404(await api('memberA', 'patch', `/${id}`).send({ body: 'x' }));
        expect404(await api('memberA', 'delete', `/${id}`));
        if (id !== gone.id) expect404(await api('adminA', 'post', `/${id}/restore`)); // the deleted one IS restorable
      }
      // a malformed id wins over an invalid body (the param is validated first)
      expect404(await api('memberA', 'patch', '/not-a-uuid').send({}));
      // 404 before 409 before 403: an event is 409 for a non-author (not 403)
      const deal = await newDeal({}, 'adminA');
      const [ev] = (await feed(`dealId=${deal.id}`)).items;
      await api('memberA', 'patch', `/${ev!.id}`).send({ body: 'x' }).expect(409);
      expect(await row(foreign.id)).toMatchObject({ body: 'secret-B', deletedAt: null });
    });

    it('AC2.6 the trash: admin and owner see the deleted notes of ONE target (same cursor); a member gets 403', async () => {
      const keep = await note({ dealId: d.id });
      const del = await note({ dealId: d.id, body: 'to trash' });
      await api('memberA', 'delete', `/${del.id}`).expect(204);
      for (const actor of ['adminA', 'ownerA'] as const) {
        const page = await feed(`dealId=${d.id}&deleted=only`, actor);
        expect(page.items.map((i) => i.id)).toEqual([del.id]);
        expect(page.items[0]!.deletedAt).not.toBeNull();
        expect(page).toMatchObject({ nextCursor: null, limit: 20 });
      }
      expect((await feed(`dealId=${d.id}`)).items.map((i) => i.id)).toEqual([keep.id]);
      expect((await api('memberA', 'get', `?dealId=${d.id}&deleted=only`).expect(403)).body).toMatchObject({ message: 'Insufficient role' });
    });

    it('AC2.7 restore (admin or owner): 200, the note is back in the feed with the same fields; member 403; not in the trash / foreign / unknown / system 404', async () => {
      const n = await note({ dealId: d.id });
      await api('memberA', 'delete', `/${n.id}`).expect(204);
      await api('memberA', 'post', `/${n.id}/restore`).expect(403);
      expect((await row(n.id)).deletedAt).not.toBeNull();
      const res = await api('adminA', 'post', `/${n.id}/restore`).expect(200);
      expect(res.body).toMatchObject({ id: n.id, body: 'Hello', authorId: actors.memberA.userId, deletedAt: null, createdAt: n.createdAt });
      expect((await feed(`dealId=${d.id}`)).items.map((i) => i.id)).toEqual([n.id]);
      await api('adminA', 'post', `/${n.id}/restore`).expect(404); // no longer in the trash
      await api('adminA', 'post', `/${randomUUID()}/restore`).expect(404);
      const deal = await newDeal();
      const [ev] = (await feed(`dealId=${deal.id}`)).items;
      await api('ownerA', 'post', `/${ev!.id}/restore`).expect(404);
    });
  });

  describe('S3 system events of deals', () => {
    it('AC3.1 POST /deals writes exactly one deal_created (actor, stage snapshot, the deal contact/company); it is in the deal, contact and company feeds', async () => {
      const c = await contact('Олена');
      const co = await company('Acme');
      const deal = await newDeal({ contactId: c.id, companyId: co.id }, 'memberA');
      expect(await count()).toBe(1);
      for (const q of [`dealId=${deal.id}`, `contactId=${c.id}`, `companyId=${co.id}`]) {
        const { items } = await feed(q);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
          type: 'deal_created', body: null, payload: { stage: { id: st.Lead, name: 'Lead' } }, authorId: actors.memberA.userId,
          author: { userId: actors.memberA.userId, email: actors.memberA.email }, contactId: c.id, companyId: co.id, dealId: deal.id,
          deal: { id: deal.id, title: 'Deal' }, deletedAt: null,
        });
      }
    });

    it('AC3.1 a failed create (400, 404) writes no event', async () => {
      await other('memberA', 'post', '/deals').send({ title: 'x', stageId: randomUUID() }).expect(404);
      await other('memberA', 'post', '/deals').send({ title: 'x', stageId: st.Lead, contactId: randomUUID() }).expect(404);
      await other('memberA', 'post', '/deals').send({ title: '', stageId: st.Lead }).expect(400);
      expect(await count()).toBe(0);
    });

    it('AC3.2 a move into another stage writes exactly one deal_stage_changed (actor, both stages, the CURRENT contact of the deal); a chain keeps the order', async () => {
      const c = await contact('C');
      const deal = await newDeal({ contactId: c.id });
      await move(deal.id, st.Qualified, 'adminA').expect(200);
      await move(deal.id, st.Won, 'memberA').expect(200);
      const { items } = await feed(`dealId=${deal.id}`);
      expect(items.map((i) => i.type)).toEqual(['deal_stage_changed', 'deal_stage_changed', 'deal_created']);
      expect(items[1]).toMatchObject({
        payload: { fromStage: { id: st.Lead, name: 'Lead' }, toStage: { id: st.Qualified, name: 'Qualified' } },
        authorId: actors.adminA.userId, contactId: c.id, companyId: null,
      });
      expect(items[0]).toMatchObject({ payload: { fromStage: { id: st.Qualified }, toStage: { id: st.Won, name: 'Won' } }, authorId: actors.memberA.userId });
      expect((await feed(`contactId=${c.id}`)).items).toHaveLength(3);
      expect(items[0]!.createdAt >= items[1]!.createdAt && items[1]!.createdAt >= items[2]!.createdAt).toBe(true);
    });

    it('AC3.2 a move into the same stage (no-op), an unknown deal or stage (404) and another pipeline (409) write no event', async () => {
      const deal = await newDeal();
      expect(await count()).toBe(1);
      await move(deal.id, st.Lead).expect(200);
      await move(randomUUID(), st.Won).expect(404);
      await move(deal.id, randomUUID()).expect(404);
      await move(deal.id, otherPipelineStage).expect(409);
      expect(await count()).toBe(1);
    });

    it('AC3.3 renaming a stage does not change the payload of earlier events; changing the contact of the deal does not move its old events', async () => {
      const c1 = await contact('One');
      const c2 = await contact('Two');
      const deal = await newDeal({ contactId: c1.id });
      await move(deal.id, st.Qualified).expect(200);
      await prisma.stage.update({ where: { id: st.Qualified }, data: { name: 'Renamed' } });
      try {
        const items = (await feed(`dealId=${deal.id}`)).items;
        expect(items[0]!.payload).toMatchObject({ toStage: { id: st.Qualified, name: 'Qualified' } });
      } finally {
        await prisma.stage.update({ where: { id: st.Qualified }, data: { name: 'Qualified' } });
      }
      await other('memberA', 'patch', `/deals/${deal.id}`).send({ contactId: c2.id }).expect(200);
      expect((await feed(`contactId=${c1.id}`)).items).toHaveLength(2);
      expect((await feed(`contactId=${c2.id}`)).items).toHaveLength(0);
      await move(deal.id, st.Won).expect(200); // the new event follows the CURRENT contact
      expect((await feed(`contactId=${c2.id}`)).items.map((i) => i.type)).toEqual(['deal_stage_changed']);
      expect((await feed(`contactId=${c1.id}`)).items).toHaveLength(2);
    });

    it('AC3.4 PATCH / DELETE / restore of a deal and operations on tasks, contacts and companies write no event', async () => {
      const c = await contact('C');
      const deal = await newDeal({ contactId: c.id });
      const base = await count();
      await other('memberA', 'patch', `/deals/${deal.id}`).send({ title: 'Renamed' }).expect(200);
      await other('adminA', 'delete', `/deals/${deal.id}`).expect(204);
      await other('adminA', 'post', `/deals/${deal.id}/restore`).send({}).expect(200);
      const t = (await other('memberA', 'post', '/tasks').send({ title: 'T', dealId: deal.id, contactId: c.id }).expect(201)).body;
      await other('memberA', 'patch', `/tasks/${t.id}`).send({ status: 'done' }).expect(200);
      await other('adminA', 'delete', `/tasks/${t.id}`).expect(204);
      await other('memberA', 'patch', `/contacts/${c.id}`).send({ firstName: 'D' }).expect(200);
      const co = (await other('memberA', 'post', '/companies').send({ name: 'Co' }).expect(201)).body;
      await other('adminA', 'delete', `/companies/${co.id}`).expect(204);
      expect(await count()).toBe(base);
    });
  });

  describe('S4 the feed', () => {
    it('AC4.1 exactly one of contactId | companyId | dealId (UUID); none, two or three, a malformed or repeated one are 400', async () => {
      const id = randomUUID();
      const exactly = 'query: must contain exactly one of contactId, companyId, dealId';
      for (const q of ['', `contactId=${id}&dealId=${id}`, `contactId=${id}&companyId=${id}&dealId=${id}`, 'limit=5']) {
        expect(messages(await api('memberA', 'get', q ? `?${q}` : '').expect(400))).toContain(exactly);
      }
      for (const q of ['dealId=nope', 'dealId=', `dealId=${id}&dealId=${id}`, `dealId=${id}&limit=0`, `dealId=${id}&limit=101`, `dealId=${id}&limit=x`, `dealId=${id}&deleted=all`]) {
        await api('memberA', 'get', `?${q}`).expect(400);
      }
    });

    it('AC4.2 an unknown, foreign or deleted target gives an empty page; after the target is restored the feed is back', async () => {
      const d = await seedDeal('D');
      await note({ dealId: d.id });
      const empty = { items: [], nextCursor: null, limit: 20 };
      expect((await api('memberA', 'get', `?dealId=${randomUUID()}`).expect(200)).body).toEqual(empty);
      expect((await api('memberA', 'get', `?contactId=${randomUUID()}`).expect(200)).body).toEqual(empty);
      await prisma.deal.update({ where: { id: d.id }, data: { deletedAt: new Date() } });
      expect((await api('memberA', 'get', `?dealId=${d.id}`).expect(200)).body).toEqual(empty);
      await prisma.deal.update({ where: { id: d.id }, data: { deletedAt: null } });
      expect((await feed(`dealId=${d.id}`)).items).toHaveLength(1);
    });

    it('AC4.3 newest first; rows with the SAME createdAt by id desc; notes and events mixed', async () => {
      const d = await seedDeal('D');
      const same = new Date(Date.now() - 60_000);
      const tied = [];
      for (let i = 0; i < 4; i++) tied.push((await createNote(prisma, W, `tie ${i}`, { dealId: d.id, createdAt: same })).id);
      const newest = await note({ dealId: d.id });
      const oldest = await createNote(prisma, W, 'oldest', { dealId: d.id, createdAt: new Date(Date.now() - 3_600_000) });
      const { items } = await feed(`dealId=${d.id}`);
      expect(items.map((i) => i.id)).toEqual([newest.id, ...[...tied].sort().reverse(), oldest.id]);
    });

    it('AC4.3 a deal feed mixes the event and notes by time', async () => {
      const deal = await newDeal();
      const n = await note({ dealId: deal.id });
      await move(deal.id, st.Qualified).expect(200);
      const n2 = await note({ dealId: deal.id });
      expect((await feed(`dealId=${deal.id}`)).items.map((i) => i.type)).toEqual(['note', 'deal_stage_changed', 'note', 'deal_created']);
      expect((await feed(`dealId=${deal.id}`)).items.map((i) => i.id)).toEqual(expect.arrayContaining([n.id, n2.id]));
    });

    it('AC4.4 a walk of >= 3 pages returns every row exactly once, in order; a note added between the pages is neither a duplicate nor a gap', async () => {
      const d = await seedDeal('D');
      const same = new Date(Date.now() - 120_000);
      const ids: string[] = [];
      for (let i = 0; i < 9; i++) ids.push((await createNote(prisma, W, `n${i}`, { dealId: d.id, createdAt: i < 4 ? same : new Date(same.getTime() - i * 1000) })).id);
      const expected = (await prisma.activity.findMany({ where: { dealId: d.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })).map((a) => a.id);
      const first = await feed(`dealId=${d.id}&limit=4`);
      expect(first.items).toHaveLength(4);
      expect(first.nextCursor).toEqual(expect.any(String));
      const added = await note({ dealId: d.id, body: 'added meanwhile' });
      const seen = first.items.map((i) => i.id);
      let cursor = first.nextCursor;
      let pages = 1;
      while (cursor) {
        const page = await feed(`dealId=${d.id}&limit=4&cursor=${encodeURIComponent(cursor)}`);
        pages++;
        seen.push(...page.items.map((i) => i.id));
        expect(page.limit).toBe(4);
        cursor = page.nextCursor;
      }
      expect(pages).toBe(3);
      expect(seen).toEqual(expected.filter((id) => ids.includes(id)));
      expect(seen).not.toContain(added.id);
      expect(new Set(seen).size).toBe(seen.length);
      expect((await feed(`dealId=${d.id}`)).items[0]!.id).toBe(added.id); // a reload shows it at the head
    });

    it('AC4.4 limit: default 20; exactly `limit` rows leave nextCursor null; a deleted row of the cursor does not break the next page', async () => {
      const d = await seedDeal('D');
      const made = [];
      for (let i = 0; i < 3; i++) made.push((await createNote(prisma, W, `n${i}`, { dealId: d.id, createdAt: new Date(Date.now() - i * 1000) })).id);
      expect((await feed(`dealId=${d.id}`)).limit).toBe(20);
      expect((await feed(`dealId=${d.id}&limit=3`)).nextCursor).toBeNull();
      const p1 = await feed(`dealId=${d.id}&limit=2`);
      await api('adminA', 'delete', `/${p1.items[1]!.id}`).expect(204); // the row the cursor points at
      const p2 = await feed(`dealId=${d.id}&limit=2&cursor=${encodeURIComponent(p1.nextCursor!)}`);
      expect(p2.items.map((i) => i.id)).toEqual([made[2]]);
      expect(p2.nextCursor).toBeNull();
    });

    it('AC4.5 an invalid cursor is a 400 "cursor: Invalid cursor"; offset is ignored', async () => {
      const d = await seedDeal('D');
      await note({ dealId: d.id });
      const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const t = new Date().toISOString();
      for (const bad of ['garbage', 'a+b/c==', enc({ v: 1, t }), enc({ v: 2, t, i: randomUUID() }), enc({ v: 1, t: 'x', i: randomUUID() }), enc({ v: 1, t, i: 'x' }), enc({ v: 1, t, i: randomUUID(), x: 1 }), 'A'.repeat(201)]) {
        expect(messages(await api('memberA', 'get', `?dealId=${d.id}&cursor=${bad}`).expect(400))).toEqual(['cursor: Invalid cursor']);
      }
      expect((await feed(`dealId=${d.id}&offset=5`)).items).toHaveLength(1);
    });

    it('AC4.6 a deleted target is null with its id kept; a former member is author null with authorId kept; the view never leaks a name', async () => {
      const c = await contact('Secret name');
      const d = await seedDeal('D');
      const ex = await addMember(prisma, W, 'member');
      await createNote(prisma, W, 'by ex-member', { dealId: d.id, contactId: c.id, authorId: ex.userId });
      let [item] = (await feed(`dealId=${d.id}`)).items;
      expect(item).toMatchObject({ author: { userId: ex.userId, email: ex.email }, contact: { id: c.id, firstName: 'Secret name' } });
      await prisma.membership.deleteMany({ where: { workspaceId: W, userId: ex.userId } });
      await prisma.contact.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      [item] = (await feed(`dealId=${d.id}`)).items;
      expect(item).toMatchObject({ authorId: ex.userId, author: null, contactId: c.id, contact: null, deal: { id: d.id } });
      expect(JSON.stringify(item)).not.toContain('Secret name');
      expect(JSON.stringify(item)).not.toContain(ex.email);
    });

    it('a deleted deal keeps its events in the contact feed with deal: null (D12)', async () => {
      const c = await contact('C');
      const deal = await newDeal({ contactId: c.id });
      await other('adminA', 'delete', `/deals/${deal.id}`).expect(204);
      const { items } = await feed(`contactId=${c.id}`);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ type: 'deal_created', dealId: deal.id, deal: null });
    });

    it('401 without a session; every role reads the feed', async () => {
      const d = await seedDeal('D');
      await api(null, 'get', `?dealId=${d.id}`).expect(401);
      await api(null, 'post').send({ body: 'x', dealId: d.id }).expect(401);
      for (const actor of ['memberA', 'adminA', 'ownerA'] as const) await api(actor, 'get', `?dealId=${d.id}`).expect(200);
    });
  });

  describe('S6 Swagger', () => {
    it('AC6.3 the five activity routes are documented with schemas, error codes, the cursor rule and the one-target rule', async () => {
      const doc = (await request(server).get('/docs-json').expect(200)).body as { paths: Record<string, Record<string, any>> };
      const base = '/v1/workspaces/{workspaceId}/activities';
      const routes: [string, string][] = [['get', base], ['post', base], ['patch', `${base}/{activityId}`], ['delete', `${base}/{activityId}`], ['post', `${base}/{activityId}/restore`]];
      for (const [method, path] of routes) {
        const op = doc.paths[path]?.[method];
        expect(op, `${method} ${path}`).toBeDefined();
        expect(op.tags).toContain('activities');
        expect(Object.keys(op.responses)).toEqual(expect.arrayContaining(['401', '404']));
      }
      expect(Object.keys(doc.paths[base]!.post.responses)).toEqual(expect.arrayContaining(['201', '400', '403', '404']));
      expect(Object.keys(doc.paths[`${base}/{activityId}`]!.patch.responses)).toEqual(expect.arrayContaining(['200', '400', '403', '409']));
      expect(Object.keys(doc.paths[`${base}/{activityId}`]!.delete.responses)).toEqual(expect.arrayContaining(['204', '403', '409']));
      expect(doc.paths[`${base}/{activityId}/restore`]!.post.responses['200'].content['application/json'].schema).toBeDefined();
      const listOp = doc.paths[base]!.get;
      const params = Object.fromEntries((listOp.parameters as { name: string; description?: string }[]).map((p) => [p.name, p]));
      for (const name of ['contactId', 'companyId', 'dealId', 'deleted', 'limit', 'cursor']) expect(params[name], name).toBeDefined();
      expect(params['offset']).toBeUndefined();
      expect(params['cursor']!.description).toMatch(/nextCursor.*unchanged/);
      expect(listOp.summary).toMatch(/exactly one of `contactId`, `companyId`, `dealId`/);
      expect(listOp.summary).toMatch(/pass `nextCursor`/i);
      expect(listOp.responses['200'].content['application/json'].schema).toBeDefined();
    });
  });
});
