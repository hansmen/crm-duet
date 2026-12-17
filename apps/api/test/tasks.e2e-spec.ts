import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import { resetPipelines } from './support/pipelines.js';
import { expectDeletedInvisible } from './support/soft-delete.js';
import { createTask, invariantIT, snapshotTasks } from './support/tasks.js';
import { addMember, createTenantFixture, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const KEYS = [
  'assignee', 'assigneeId', 'company', 'companyId', 'completedAt', 'contact', 'contactId', 'createdAt', 'deal', 'dealId',
  'deletedAt', 'description', 'dueAt', 'id', 'status', 'title', 'updatedAt',
];
const messages = (res: { body: { message: unknown } }) => [res.body.message].flat().map(String);
const HOUR = 3_600_000;
const inHours = (h: number) => new Date(Date.now() + h * HOUR);
type View = Record<string, any> & { id: string };
type Actors = TenantFixture['actors'];

/** Tasks of the CRM-038 spec: CRUD, links, assignee, list filters, soft delete, membership (isolation: tasks-isolation). */
describe('tasks (CRM-038)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: Actors;
  let W: string;
  let stage: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    W = fx.A.id;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    stage = (await prisma.stage.findFirstOrThrow({ where: { workspaceId: W, position: 0 } })).id;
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
    const both = { in: [fx.A.id, fx.B.id] };
    await prisma.task.deleteMany({ where: { workspaceId: both } });
    await prisma.activity.deleteMany({ where: { workspaceId: both } }); // events of the deals (FK)
    await prisma.deal.deleteMany({ where: { workspaceId: both } });
    await prisma.contact.deleteMany({ where: { workspaceId: both } });
    await prisma.company.deleteMany({ where: { workspaceId: both } });
  });

  const api = (actor: keyof Actors | null, method: 'get' | 'post' | 'patch' | 'delete', path = '', ws = W) =>
    workspaceRequest(server, actor ? actors[actor] : null, method, ws, `/tasks${path}`);
  const create = async (body: Record<string, unknown>, actor: keyof Actors = 'memberA') =>
    (await api(actor, 'post').send({ title: 'T', ...body }).expect(201)).body as View;
  const seed = (title: string, extra: Record<string, unknown> = {}) => createTask(prisma, W, title, extra);
  const contact = (firstName: string, extra: Record<string, unknown> = {}) => prisma.contact.create({ data: { workspaceId: W, firstName, ...extra } });
  const company = (name: string) => prisma.company.create({ data: { workspaceId: W, name } });
  const deal = (title: string) => createDeal(prisma, W, stage, title);
  const row = (id: string) => prisma.task.findFirstOrThrow({ where: { id } });
  const count = (where: Record<string, unknown> = {}) => prisma.task.count({ where: { workspaceId: W, ...where } });
  const ids = (res: { body: { items: { id: string }[] } }) => res.body.items.map((i) => i.id);
  const list = async (query = '', actor: keyof Actors = 'memberA') => (await api(actor, 'get', query ? `?${query}` : '').expect(200)) as { body: { items: View[]; total: number; limit: number; offset: number } };

  describe('S1 create', () => {
    it('AC1.1 minimum: 201, exact view keys, open, every optional and projection null; one row; Cache-Control: no-store', async () => {
      const res = await api('memberA', 'post').send({ title: ' Call back ' }).expect(201);
      expect(Object.keys(res.body).sort()).toEqual(KEYS);
      expect(res.body).toMatchObject({
        title: 'Call back', status: 'open', completedAt: null, dueAt: null, description: null, assigneeId: null, assignee: null,
        contactId: null, contact: null, companyId: null, company: null, dealId: null, deal: null, deletedAt: null,
      });
      expect(res.body.createdAt).toBe(res.body.updatedAt);
      expect(Math.abs(Date.now() - Date.parse(res.body.createdAt))).toBeLessThan(10_000);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(await count()).toBe(1);
    });

    it('AC1.2 full body: dueAt is ISO UTC with ms, every projection is filled; the caller may assign themselves; ids are canonicalized', async () => {
      const c = await contact('Олена', { lastName: 'Коваль' });
      const co = await company('Acme');
      const d = await deal('Big deal');
      const assignee = await addMember(prisma, W, 'member');
      const res = await api('memberA', 'post')
        .send({ title: 'Send quote', description: 'Рядок 1\nРядок 2', dueAt: '2027-01-31T15:00:00+02:00', assigneeId: assignee.userId.toUpperCase(), contactId: c.id.toUpperCase(), companyId: co.id, dealId: d.id })
        .expect(201);
      expect(res.body).toMatchObject({
        description: 'Рядок 1\nРядок 2', dueAt: '2027-01-31T13:00:00.000Z',
        assigneeId: assignee.userId, assignee: { userId: assignee.userId, email: assignee.email },
        contactId: c.id, contact: { id: c.id, firstName: 'Олена', lastName: 'Коваль' }, companyId: co.id, company: { id: co.id, name: 'Acme' },
        dealId: d.id, deal: { id: d.id, title: 'Big deal' },
      });
      const self = await create({ assigneeId: actors.memberA.userId });
      expect(self).toMatchObject({ assigneeId: actors.memberA.userId, assignee: { userId: actors.memberA.userId, email: actors.memberA.email } });
      expect((await row(res.body.id)).dueAt?.toISOString()).toBe('2027-01-31T13:00:00.000Z');
    });

    const bad: [string, Record<string, unknown>, string][] = [
      ['title missing', { title: undefined }, 'title'],
      ['title empty', { title: '' }, 'title'],
      ['title spaces', { title: '   ' }, 'title'],
      ['title 201 code points', { title: 'я'.repeat(201) }, 'title'],
      ['title Cc', { title: 'a\u0007b' }, 'title'],
      ['title Cf (bidi)', { title: 'a\u202Eb' }, 'title'],
      ['title not a string', { title: 123 }, 'title'],
      ['description 5001 code points', { description: 'я'.repeat(5001) }, 'description'],
      ['description not a string', { description: 5 }, 'description'],
      ['dueAt not ISO', { dueAt: 'tomorrow' }, 'dueAt'],
      ['dueAt without offset', { dueAt: '2027-01-01T10:00' }, 'dueAt'],
      ['dueAt date only', { dueAt: '2027-01-01' }, 'dueAt'],
      ['dueAt year 1899', { dueAt: '1899-12-31T00:00:00Z' }, 'dueAt'],
      ['dueAt year 3000', { dueAt: '3000-01-01T00:00:00Z' }, 'dueAt'],
      ['assigneeId not a UUID', { assigneeId: 'nope' }, 'assigneeId'],
      ['assigneeId me', { assigneeId: 'me' }, 'assigneeId'],
      ['contactId not a UUID', { contactId: 'nope' }, 'contactId'],
      ['companyId not a UUID', { companyId: 5 }, 'companyId'],
      ['dealId not a UUID', { dealId: 'nope' }, 'dealId'],
    ];
    it.each(bad)('AC1.3 %s is a 400 that names the field; nothing is created', async (_n, body, field) => {
      const res = await api('memberA', 'post').send({ title: 'T', ...body }).expect(400);
      expect(messages(res).every((m) => m.startsWith(`${field}`))).toBe(true);
      expect(await count()).toBe(0);
    });

    it('AC1.3 an empty body and a non-JSON body are a 400 that names title', async () => {
      for (const send of [api('memberA', 'post'), api('memberA', 'post').type('text/plain').send('nope'), api('memberA', 'post').send('{"title":')]) {
        const res = await send.expect(400);
        expect(messages(res).some((m) => m.startsWith('title'))).toBe(true);
      }
      expect(await count()).toBe(0);
    });

    it('AC1.4 an unknown / foreign / deleted contact, company, deal and a non-member assignee are 404 of that target, in the order Contact, Company, Deal, Assignee; nothing is created', async () => {
      const c = await contact('Gone');
      const co = await company('Gone');
      const d = await deal('Gone');
      await prisma.contact.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      await prisma.company.update({ where: { id: co.id }, data: { deletedAt: new Date() } });
      await prisma.deal.update({ where: { id: d.id }, data: { deletedAt: new Date() } });
      const former = await addMember(prisma, W, 'member');
      await prisma.membership.delete({ where: { workspaceId_userId: { workspaceId: W, userId: former.userId } } });
      const outsiderUser = actors.ownerB.userId; // a user of ANOTHER workspace only
      const send = (b: Record<string, unknown>) => api('memberA', 'post').send({ title: 'T', ...b });
      for (const contactId of [randomUUID(), c.id]) expect((await send({ contactId }).expect(404)).body.message).toBe('Contact not found');
      for (const companyId of [randomUUID(), co.id]) expect((await send({ companyId }).expect(404)).body.message).toBe('Company not found');
      for (const dealId of [randomUUID(), d.id]) expect((await send({ dealId }).expect(404)).body.message).toBe('Deal not found');
      for (const assigneeId of [randomUUID(), former.userId, outsiderUser]) expect((await send({ assigneeId }).expect(404)).body.message).toBe('Assignee not found');
      // everything wrong at once: the first in the order wins
      const all = { contactId: c.id, companyId: co.id, dealId: d.id, assigneeId: former.userId };
      expect((await send(all).expect(404)).body.message).toBe('Contact not found');
      expect((await send({ ...all, contactId: undefined }).expect(404)).body.message).toBe('Company not found');
      expect((await send({ ...all, contactId: undefined, companyId: undefined }).expect(404)).body.message).toBe('Deal not found');
      expect((await send({ ...all, contactId: undefined, companyId: undefined, dealId: undefined }).expect(404)).body.message).toBe('Assignee not found');
      expect(await count()).toBe(0);
    });

    it('AC1.5 id, workspaceId, status, completedAt, createdAt, deletedAt and projections in the body are ignored', async () => {
      const forged = randomUUID();
      const res = await api('memberA', 'post')
        .send({ title: 'T', id: forged, workspaceId: fx.B.id, status: 'done', completedAt: '2000-01-01T00:00:00Z', createdAt: '2000-01-01T00:00:00Z', deletedAt: '2000-01-01T00:00:00Z', assignee: { userId: forged }, contact: { id: forged } })
        .expect(201);
      expect(res.body).toMatchObject({ status: 'open', completedAt: null, deletedAt: null, assignee: null, contact: null });
      expect(res.body.id).not.toBe(forged);
      expect(res.body.createdAt).not.toBe('2000-01-01T00:00:00.000Z');
      expect((await row(res.body.id)).workspaceId).toBe(W);
    });
  });

  describe('S2 read', () => {
    it('AC2.1 GET by id: 200 with the view; unknown, malformed, deleted ids are 404 Task not found', async () => {
      const c = await contact('C');
      const t = await seed('Read me', { contactId: c.id });
      const res = await api('memberA', 'get', `/${t.id}`).expect(200);
      expect(Object.keys(res.body).sort()).toEqual(KEYS);
      expect(res.body).toMatchObject({ id: t.id, title: 'Read me', contact: { id: c.id, firstName: 'C', lastName: null } });
      const gone = await seed('Gone', { deletedAt: new Date() });
      for (const id of [randomUUID(), 'abc', gone.id]) {
        const r = await api('memberA', 'get', `/${id}`).expect(404);
        expect(r.body).toMatchObject({ statusCode: 404, error: 'NOT_FOUND', message: 'Task not found' });
      }
    });

    it('AC2.2 list: envelope with limit/offset/total; paging; a repeated or out-of-range parameter is a 400', async () => {
      for (let i = 0; i < 5; i++) await seed(`T${i}`, { dueAt: inHours(i + 1) });
      const page = await list('limit=2&offset=1');
      expect(page.body).toMatchObject({ total: 5, limit: 2, offset: 1 });
      expect(page.body.items.map((t) => t.title)).toEqual(['T1', 'T2']);
      expect((await list()).body).toMatchObject({ limit: 20, offset: 0, total: 5 });
      for (const q of ['limit=0', 'limit=101', 'offset=-1', 'limit=1&limit=2', 'q=a&q=b', 'status=open&status=done', 'assigneeId=me&assigneeId=none']) {
        await api('memberA', 'get', `?${q}`).expect(400);
      }
    });

    it('AC2.3 q: case-insensitive substring of the title; % _ \\ are literal; empty q is no filter; > 200 is a 400', async () => {
      await seed('Call ACME'); await seed('call bob'); await seed('100% done'); await seed('a_b'); await seed('axb'); await seed('back\\slash');
      expect((await list('q=CALL')).body.items.map((t) => t.title).sort((x, y) => (x < y ? -1 : 1))).toEqual(['Call ACME', 'call bob']);
      expect((await list('q=%25')).body.items.map((t) => t.title)).toEqual(['100% done']);
      expect((await list('q=a_b')).body.items.map((t) => t.title)).toEqual(['a_b']);
      expect((await list('q=back%5Cslash')).body.items.map((t) => t.title)).toEqual(['back\\slash']);
      expect((await list('q=')).body.total).toBe(6);
      await api('memberA', 'get', `?q=${'x'.repeat(201)}`).expect(400);
    });

    it('AC2.3 assigneeId: uuid, me (the caller), none; an unknown or foreign user is an empty page; another word is a 400', async () => {
      const other = await addMember(prisma, W, 'member');
      const mine = await seed('mine', { assigneeId: actors.memberA.userId });
      const theirs = await seed('theirs', { assigneeId: other.userId });
      const nobody = await seed('nobody');
      expect(ids(await list(`assigneeId=${actors.memberA.userId}`))).toEqual([mine.id]);
      expect(ids(await list('assigneeId=me'))).toEqual([mine.id]);
      expect(ids(await list('assigneeId=me', 'adminA'))).toEqual([]);
      expect(ids(await list(`assigneeId=${other.userId}`))).toEqual([theirs.id]);
      expect(ids(await list('assigneeId=none'))).toEqual([nobody.id]);
      expect(ids(await list(`assigneeId=${randomUUID()}`))).toEqual([]);
      expect(ids(await list(`assigneeId=${actors.ownerB.userId}`))).toEqual([]);
      for (const v of ['everyone', '', 'ME']) await api('memberA', 'get', `?assigneeId=${v}`).expect(400);
    });

    it('AC2.3 status and overdue: open / done; overdue = open AND dueAt in the past (a done or undated task is never overdue); other values are 400', async () => {
      const late = await seed('late', { dueAt: inHours(-3) });
      const lateDone = await seed('late done', { dueAt: inHours(-3), completedAt: inHours(-2) });
      const future = await seed('future', { dueAt: inHours(3) });
      const undated = await seed('undated');
      expect(ids(await list('overdue=true'))).toEqual([late.id]);
      expect(ids(await list('status=done')).sort()).toEqual([lateDone.id]);
      expect(ids(await list('status=open')).sort()).toEqual([late.id, future.id, undated.id].sort());
      expect(ids(await list('overdue=true&status=done'))).toEqual([]);
      for (const q of ['status=doing', 'overdue=false', 'overdue=1', 'overdue=']) await api('memberA', 'get', `?${q}`).expect(400);
    });

    it('AC2.3 dueAfter (>=) / dueBefore (<): tasks without a due date never match; dueAfter > dueBefore is a 400; offsets are honoured', async () => {
      const base = Date.UTC(2031, 0, 1, 12, 0, 0);
      const at = (h: number) => new Date(base + h * HOUR);
      const a = await seed('a', { dueAt: at(0) }); const b = await seed('b', { dueAt: at(1) }); const c = await seed('c', { dueAt: at(2) });
      await seed('undated');
      const iso = (h: number) => encodeURIComponent(at(h).toISOString());
      expect(ids(await list(`dueAfter=${iso(1)}`)).sort()).toEqual([b.id, c.id].sort());
      expect(ids(await list(`dueBefore=${iso(1)}`))).toEqual([a.id]);
      expect(ids(await list(`dueAfter=${iso(0)}&dueBefore=${iso(2)}`)).sort()).toEqual([a.id, b.id].sort());
      expect(ids(await list(`dueAfter=${iso(1)}&dueBefore=${iso(1)}`))).toEqual([]);
      expect(ids(await list(`dueAfter=${encodeURIComponent('2031-01-01T14:00:00+02:00')}&dueBefore=${encodeURIComponent('2031-01-01T13:30:00+01:00')}`))).toEqual([a.id]); // = 12:00Z <= x < 12:30Z
      expect(ids(await list(`overdue=true&dueAfter=${iso(-1)}`))).toEqual([]); // 2031: in the future, so not overdue
      for (const q of [`dueAfter=${iso(2)}&dueBefore=${iso(0)}`, 'dueAfter=2031-01-01', 'dueBefore=2031-01-01T10:00:00', 'dueAfter=nope']) await api('memberA', 'get', `?${q}`).expect(400);
    });

    it('AC2.3 contactId / companyId / dealId: tasks of an ACTIVE target; deleted, unknown or another workspace is an empty page; not a UUID is a 400', async () => {
      const c = await contact('C'); const co = await company('Co'); const d = await deal('D');
      const tc = await seed('tc', { contactId: c.id }); const tco = await seed('tco', { companyId: co.id }); const td = await seed('td', { dealId: d.id });
      expect(ids(await list(`contactId=${c.id}`))).toEqual([tc.id]);
      expect(ids(await list(`companyId=${co.id}`))).toEqual([tco.id]);
      expect(ids(await list(`dealId=${d.id}`))).toEqual([td.id]);
      expect(ids(await list(`contactId=${c.id}&companyId=${co.id}`))).toEqual([]); // AND
      await prisma.contact.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      await prisma.deal.update({ where: { id: d.id }, data: { deletedAt: new Date() } });
      expect(ids(await list(`contactId=${c.id}`))).toEqual([]);
      expect(ids(await list(`dealId=${d.id}`))).toEqual([]);
      for (const q of [`contactId=${randomUUID()}`, `companyId=${randomUUID()}`, `dealId=${randomUUID()}`]) expect(ids(await list(q))).toEqual([]);
      for (const q of ['contactId=x', 'companyId=', 'dealId=me']) await api('memberA', 'get', `?${q}`).expect(400);
    });

    it('AC2.4 sorting: default dueAt asc with NULLs last, id ends it; dueAt desc keeps NULLs last; createdAt / updatedAt / title in both directions; unknown sort/order is 400', async () => {
      const t1 = await seed('b', { dueAt: inHours(2) }); const t2 = await seed('a', { dueAt: inHours(1) }); const n1 = await seed('n1'); const n2 = await seed('n2');
      const nulls = [n1.id, n2.id].sort();
      expect(ids(await list())).toEqual([t2.id, t1.id, ...nulls]);
      expect(ids(await list('sort=dueAt&order=desc'))).toEqual([t1.id, t2.id, ...[...nulls].reverse()]);
      expect((await list('sort=title&order=asc')).body.items.map((t) => t.title)).toEqual(['a', 'b', 'n1', 'n2']);
      expect((await list('sort=title&order=desc')).body.items.map((t) => t.title)).toEqual(['n2', 'n1', 'b', 'a']);
      await prisma.task.update({ where: { id: t1.id }, data: { createdAt: new Date('2020-01-01T00:00:00Z'), updatedAt: new Date('2029-01-01T00:00:00Z') } });
      expect(ids(await list('sort=createdAt&order=asc'))[0]).toBe(t1.id);
      expect(ids(await list('sort=createdAt&order=desc')).at(-1)).toBe(t1.id);
      expect(ids(await list('sort=updatedAt&order=desc'))[0]).toBe(t1.id);
      expect(ids(await list('sort=updatedAt&order=asc')).at(-1)).toBe(t1.id);
      for (const q of ['sort=priority', 'order=up', 'sort=']) await api('memberA', 'get', `?${q}`).expect(400);
    });

    it('AC2.4 equal sort keys fall back to the id, and paging walks every task exactly once', async () => {
      const due = inHours(5);
      const made = await Promise.all(Array.from({ length: 7 }, () => seed('same', { dueAt: due })));
      const seen: string[] = [];
      for (let offset = 0; offset < 7; offset += 3) seen.push(...ids(await list(`limit=3&offset=${offset}`)));
      expect(seen).toEqual(made.map((t) => t.id).sort((x, y) => (x < y ? -1 : 1)));
    });

    it('AC2.5 deleted targets are null in the view with the id kept, and come back after their restore; deleted=only shows deleted tasks with the same projection', async () => {
      const c = await contact('C'); const co = await company('Co'); const d = await deal('D');
      const t = await seed('t', { contactId: c.id, companyId: co.id, dealId: d.id });
      await prisma.contact.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      await prisma.company.update({ where: { id: co.id }, data: { deletedAt: new Date() } });
      await prisma.deal.update({ where: { id: d.id }, data: { deletedAt: new Date() } });
      for (const body of [(await api('memberA', 'get', `/${t.id}`).expect(200)).body, (await list()).body.items[0]!]) {
        expect(body).toMatchObject({ contactId: c.id, contact: null, companyId: co.id, company: null, dealId: d.id, deal: null });
        expect(JSON.stringify(body)).not.toContain('"Co"');
      }
      await prisma.contact.update({ where: { id: c.id }, data: { deletedAt: null } });
      await prisma.deal.update({ where: { id: d.id }, data: { deletedAt: null } });
      expect((await api('memberA', 'get', `/${t.id}`).expect(200)).body).toMatchObject({ contact: { id: c.id }, company: null, deal: { id: d.id } });
    });
  });

  describe('S3 update', () => {
    it('AC3.1 absent = unchanged, null clears, updatedAt moves, every field is updatable by a member; title: null is a 400', async () => {
      const c = await contact('C'); const co = await company('Co'); const d = await deal('D'); const m = await addMember(prisma, W, 'member');
      const t = await seed('Old', { description: 'old', dueAt: inHours(1), assigneeId: m.userId, contactId: c.id, companyId: co.id, dealId: d.id });
      const before = await row(t.id);
      const noop = await api('memberA', 'patch', `/${t.id}`).send({ title: 'New' }).expect(200);
      expect(noop.body).toMatchObject({ title: 'New', description: 'old', assigneeId: m.userId, contactId: c.id, companyId: co.id, dealId: d.id, status: 'open' });
      expect(Date.parse(noop.body.updatedAt)).toBeGreaterThan(before.updatedAt.getTime());
      const cleared = await api('memberA', 'patch', `/${t.id}`).send({ description: null, dueAt: null, assigneeId: null, contactId: null, companyId: null, dealId: null }).expect(200);
      expect(cleared.body).toMatchObject({ title: 'New', description: null, dueAt: null, assigneeId: null, assignee: null, contactId: null, contact: null, companyId: null, company: null, dealId: null, deal: null });
      const set = await api('memberA', 'patch', `/${t.id}`).send({ description: 'x', dueAt: '2027-05-05T10:00:00+03:00', assigneeId: actors.memberA.userId, contactId: c.id, companyId: co.id, dealId: d.id }).expect(200);
      expect(set.body).toMatchObject({ description: 'x', dueAt: '2027-05-05T07:00:00.000Z', assigneeId: actors.memberA.userId, contact: { id: c.id }, company: { id: co.id }, deal: { id: d.id } });
      for (const body of [{ title: null }, { title: '' }, {}, { completedAt: '2020-01-01T00:00:00Z' }]) await api('memberA', 'patch', `/${t.id}`).send(body).expect(400);
      const empty = await api('memberA', 'patch', `/${t.id}`).send({}).expect(400);
      expect(messages(empty)).toEqual(['body: must contain at least one of: title, description, dueAt, status, assigneeId, contactId, companyId, dealId']);
    });

    it('AC3.2 status done sets completedAt to now, open clears it; null / other status is a 400; completedAt in the body is ignored; done again moves completedAt (D2)', async () => {
      const t = await seed('T');
      const done = await api('memberA', 'patch', `/${t.id}`).send({ status: 'done', completedAt: '2000-01-01T00:00:00Z' }).expect(200);
      expect(done.body.status).toBe('done');
      expect(Math.abs(Date.now() - Date.parse(done.body.completedAt))).toBeLessThan(10_000);
      await new Promise((r) => setTimeout(r, 15));
      const again = await api('memberA', 'patch', `/${t.id}`).send({ status: 'done' }).expect(200);
      expect(Date.parse(again.body.completedAt)).toBeGreaterThan(Date.parse(done.body.completedAt));
      const reopened = await api('memberA', 'patch', `/${t.id}`).send({ status: 'open' }).expect(200);
      expect(reopened.body).toMatchObject({ status: 'open', completedAt: null });
      expect((await row(t.id)).completedAt).toBeNull();
      for (const status of [null, 'doing', 1]) await api('memberA', 'patch', `/${t.id}`).send({ status }).expect(400);
      // done tasks appear under status=done and leave overdue
      await prisma.task.update({ where: { id: t.id }, data: { dueAt: inHours(-2) } });
      expect(ids(await list('overdue=true'))).toEqual([t.id]);
      await api('memberA', 'patch', `/${t.id}`).send({ status: 'done' }).expect(200);
      expect(ids(await list('overdue=true'))).toEqual([]);
      expect(ids(await list('status=done'))).toEqual([t.id]);
    });

    it('AC3.3 a bad reference is a 404 of that target and the task is unchanged; an unknown task wins over a bad reference; a deleted task is 404 Task', async () => {
      const t = await seed('T', { description: 'keep' });
      const before = await snapshotTasks(prisma, W);
      const cases: [Record<string, unknown>, string][] = [
        [{ contactId: randomUUID() }, 'Contact not found'], [{ companyId: randomUUID() }, 'Company not found'],
        [{ dealId: randomUUID() }, 'Deal not found'], [{ assigneeId: randomUUID() }, 'Assignee not found'],
        [{ assigneeId: actors.ownerB.userId }, 'Assignee not found'],
        [{ contactId: randomUUID(), assigneeId: randomUUID(), title: 'x' }, 'Contact not found'],
      ];
      for (const [body, message] of cases) expect((await api('memberA', 'patch', `/${t.id}`).send(body).expect(404)).body.message, message).toBe(message);
      expect(await snapshotTasks(prisma, W)).toEqual(before);
      for (const id of [randomUUID(), 'abc']) {
        expect((await api('memberA', 'patch', `/${id}`).send({ contactId: randomUUID() }).expect(404)).body.message).toBe('Task not found');
      }
      const gone = await seed('gone', { deletedAt: new Date() });
      expect((await api('memberA', 'patch', `/${gone.id}`).send({ title: 'x' }).expect(404)).body.message).toBe('Task not found');
    });
  });

  describe('S4 delete, trash, restore', () => {
    it('AC4.1 admin DELETE is 204; the task is invisible everywhere; a repeat is 404; targets and membership are unchanged', async () => {
      const c = await contact('C'); const m = await addMember(prisma, W, 'member');
      const t = await seed('Bye', { contactId: c.id, assigneeId: m.userId });
      await api('adminA', 'delete', `/${t.id}`).expect(204);
      expect((await row(t.id)).deletedAt).not.toBeNull();
      expect(await api('adminA', 'delete', `/${t.id}`).expect(404)).toMatchObject({ body: { message: 'Task not found' } });
      expect(await prisma.contact.count({ where: { id: c.id, deletedAt: null } })).toBe(1);
      expect(await prisma.membership.count({ where: { workspaceId: W, userId: m.userId } })).toBe(1);
      expect((await row(t.id)).assigneeId).toBe(m.userId);
      await expectDeletedInvisible({
        server, actor: actors.adminA, workspaceId: W, resource: '/tasks', id: t.id, searchText: 'Bye', notFound: 'Task not found',
        sorts: ['dueAt', 'createdAt', 'updatedAt', 'title'], patchBody: { title: 'X' },
      });
    });

    it('AC4.2 the trash is the same list over deleted tasks: filters, sorting and paging apply; active tasks are not in it', async () => {
      const m = await addMember(prisma, W, 'member');
      const a = await seed('alpha', { deletedAt: new Date(), assigneeId: m.userId, dueAt: inHours(2) });
      const b = await seed('beta', { deletedAt: new Date(), dueAt: inHours(1) });
      await seed('active');
      expect(ids(await list('deleted=only', 'adminA'))).toEqual([b.id, a.id]);
      expect(ids(await list('deleted=only&q=ALP', 'adminA'))).toEqual([a.id]);
      expect(ids(await list(`deleted=only&assigneeId=${m.userId}`, 'ownerA'))).toEqual([a.id]);
      expect(ids(await list('deleted=only&sort=title&order=desc&limit=1', 'adminA'))).toEqual([b.id]);
      expect((await list('deleted=only', 'adminA')).body.total).toBe(2);
      expect((await list('deleted=only', 'adminA')).body.items[0]).toMatchObject({ deletedAt: expect.any(String) });
      expect(ids(await list('deleted=exclude')).length).toBe(1);
      await api('adminA', 'get', '?deleted=other').expect(400);
    });

    it('AC4.3 restore: 200, active again with the same fields; deleted targets do not block (null); not in the trash / unknown / malformed is 404 Task not found', async () => {
      const c = await contact('C'); const m = await addMember(prisma, W, 'member');
      const t = await seed('Back', { description: 'd', dueAt: inHours(3), contactId: c.id, assigneeId: m.userId });
      await prisma.task.update({ where: { id: t.id }, data: { deletedAt: new Date() } });
      await prisma.contact.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      const res = await api('adminA', 'post', `/${t.id}/restore`).expect(200);
      expect(res.body).toMatchObject({ id: t.id, title: 'Back', description: 'd', deletedAt: null, contactId: c.id, contact: null, assigneeId: m.userId, assignee: { userId: m.userId } });
      expect((await row(t.id)).deletedAt).toBeNull();
      for (const id of [t.id, randomUUID(), 'abc']) {
        expect((await api('adminA', 'post', `/${id}/restore`).expect(404)).body.message).toBe('Task not found');
      }
    });
  });

  describe('S5 assignee and membership', () => {
    it('AC5.1 a member leaving or removed keeps their tasks, active and deleted: assigneeId and assignee are null, nothing else changes, updatedAt too; re-joining does not bring the assignment back', async () => {
      const m = await addMember(prisma, W, 'member');
      const leaver = await addMember(prisma, W, 'member');
      const active = await seed('active', { assigneeId: m.userId, dueAt: inHours(1) });
      const trashed = await seed('trashed', { assigneeId: m.userId, deletedAt: new Date() });
      const kept = await seed('kept', { assigneeId: leaver.userId });
      const [beforeActive, beforeTrashed] = await Promise.all([row(active.id), row(trashed.id)]);
      await workspaceRequest(server, actors.ownerA, 'delete', W, `/members/${m.userId}`).expect(204);
      const after = await row(active.id);
      expect(after).toMatchObject({ assigneeId: null, workspaceId: W, title: 'active', dueAt: beforeActive.dueAt, updatedAt: beforeActive.updatedAt, deletedAt: null });
      expect(await row(trashed.id)).toMatchObject({ assigneeId: null, updatedAt: beforeTrashed.updatedAt });
      expect((await api('memberA', 'get', `/${active.id}`).expect(200)).body).toMatchObject({ assigneeId: null, assignee: null, title: 'active' });
      expect((await list('deleted=only', 'adminA')).body.items[0]).toMatchObject({ id: trashed.id, assigneeId: null, assignee: null });
      expect(ids(await list('assigneeId=none')).sort()).toEqual([active.id]);
      expect((await row(kept.id)).assigneeId).toBe(leaver.userId);
      // re-joining restores nothing
      await prisma.membership.create({ data: { userId: m.userId, workspaceId: W, role: 'member' } });
      expect((await row(active.id)).assigneeId).toBeNull();
      expect(await invariantIT(prisma)).toEqual([]);
    });

    it('AC5.1 leaving through DELETE /members/me does the same for the caller', async () => {
      // a fresh fixture, so that the shared actors keep their membership
      const probe = await createTenantFixture(server, prisma);
      try {
        const task = await createTask(prisma, probe.A.id, 'probe', { assigneeId: probe.actors.memberA.userId });
        await workspaceRequest(server, probe.actors.memberA, 'delete', probe.A.id, '/members/me').expect(204);
        expect(await prisma.task.findFirstOrThrow({ where: { id: task.id } })).toMatchObject({ assigneeId: null, workspaceId: probe.A.id });
      } finally {
        await probe.cleanup();
      }
    });

    it('AC5.2 a role change of the assignee does not touch the task', async () => {
      const m = await addMember(prisma, W, 'member');
      const t = await seed('t', { assigneeId: m.userId });
      const before = await row(t.id);
      await workspaceRequest(server, actors.ownerA, 'patch', W, `/members/${m.userId}`).send({ role: 'admin' }).expect(200);
      await workspaceRequest(server, actors.ownerA, 'patch', W, `/members/${m.userId}`).send({ role: 'member' }).expect(200);
      expect(await row(t.id)).toEqual(before);
      expect((await api('memberA', 'get', `/${t.id}`).expect(200)).body).toMatchObject({ assigneeId: m.userId, assignee: { userId: m.userId } });
    });
  });

  describe('S8 Swagger', () => {
    it('AC8.2 the six task routes are documented with schemas, error codes and the filter descriptions', async () => {
      const doc = (await request(server).get('/docs-json').expect(200)).body as { paths: Record<string, Record<string, any>> };
      const base = '/v1/workspaces/{workspaceId}/tasks';
      const routes: [string, string][] = [['get', base], ['post', base], ['get', `${base}/{taskId}`], ['patch', `${base}/{taskId}`], ['delete', `${base}/{taskId}`], ['post', `${base}/{taskId}/restore`]];
      for (const [method, path] of routes) {
        const op = doc.paths[path]?.[method];
        expect(op, `${method} ${path}`).toBeDefined();
        expect(op.tags).toContain('tasks');
        expect(Object.keys(op.responses)).toEqual(expect.arrayContaining(['401', '404']));
      }
      expect(Object.keys(doc.paths[base]!.post.responses)).toEqual(expect.arrayContaining(['201', '400', '403', '404']));
      expect(doc.paths[`${base}/{taskId}`]!.delete.responses['204']).toBeDefined();
      expect(doc.paths[`${base}/{taskId}/restore`]!.post.responses['200'].content['application/json'].schema).toBeDefined();
      const listOp = doc.paths[base]!.get;
      const params = Object.fromEntries((listOp.parameters as { name: string; description?: string }[]).map((p) => [p.name, p]));
      for (const name of ['q', 'assigneeId', 'status', 'overdue', 'dueAfter', 'dueBefore', 'contactId', 'companyId', 'dealId', 'sort', 'order', 'deleted', 'limit', 'offset']) {
        expect(params[name], name).toBeDefined();
      }
      expect(params['assigneeId']!.description).toMatch(/`me`.*`none`/);
      expect(params['overdue']!.description).toMatch(/overdue|past/);
      expect(params['dueAfter']!.description).toMatch(/>=/);
      expect(params['dueBefore']!.description).toMatch(/</);
      expect(listOp.responses['200'].content['application/json'].schema).toBeDefined();
    });
  });
});
