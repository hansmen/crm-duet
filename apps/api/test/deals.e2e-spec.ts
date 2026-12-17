import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase, sleep } from './support/db.js';
import { createDeal, invariantID, snapshotDeals } from './support/deals.js';
import { invariantViolations, resetPipelines, seedPipeline } from './support/pipelines.js';
import { expectDeletedInvisible } from './support/soft-delete.js';
import { createTenantFixture, expectForbiddenRole, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const KEYS = [
  'amountMinor', 'company', 'companyId', 'contact', 'contactId', 'createdAt', 'currency', 'deletedAt', 'expectedCloseDate',
  'id', 'notes', 'pipeline', 'pipelineId', 'stage', 'stageId', 'status', 'title', 'updatedAt',
];
const messages = (res: { body: { message: unknown } }) => [res.body.message].flat().map(String);
const MAX = 999_999_999_999_999;
type View = Record<string, any> & { id: string };
type Actors = TenantFixture['actors'];

/** Deals of the CRM-040 spec: CRUD, list, move, soft delete, restore, trash, stage/pipeline integrity (isolation: deals-isolation). */
describe('deals (CRM-040)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: Actors;
  let W: string;
  // default "Sales" pipeline of A: its stages by name; `support`: a second pipeline of A (stages New, Done)
  let sales: string;
  let st: Record<string, string>;
  let support: { id: string; stages: { id: string; name: string }[] };
  let stB: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
    W = fx.A.id;
    await resetPipelines(prisma, [fx.A.id, fx.B.id]);
    sales = (await prisma.pipeline.findFirstOrThrow({ where: { workspaceId: W } })).id;
    st = Object.fromEntries((await prisma.stage.findMany({ where: { pipelineId: sales } })).map((s) => [s.name, s.id]));
    support = await seedPipeline(prisma, W, 'Support', ['New', 'Done']);
    stB = (await prisma.stage.findFirstOrThrow({ where: { workspaceId: fx.B.id, position: 0 } })).id;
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
    await prisma.contact.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } });
    await prisma.company.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } });
  });

  const api = (actor: keyof Actors | null, method: 'get' | 'post' | 'patch' | 'delete', path = '', ws = W) =>
    workspaceRequest(server, actor ? actors[actor] : null, method, ws, `/deals${path}`);
  const create = async (body: Record<string, unknown>, actor: keyof Actors = 'memberA') =>
    (await api(actor, 'post').send({ stageId: st.Lead, ...body }).expect(201)).body as View;
  const seed = (title: string, extra: Record<string, unknown> = {}, stage = st.Lead!) => createDeal(prisma, W, stage, title, extra);
  const contact = (firstName: string, extra: Record<string, unknown> = {}) => prisma.contact.create({ data: { workspaceId: W, firstName, ...extra } });
  const company = (name: string, extra: Record<string, unknown> = {}) => prisma.company.create({ data: { workspaceId: W, name, ...extra } });
  const softDelete = (id: string) => prisma.deal.update({ where: { id }, data: { deletedAt: new Date() } });
  const count = (where: Record<string, unknown> = {}) => prisma.deal.count({ where: { workspaceId: W, ...where } });
  const ids = (res: { body: { items: { id: string }[] } }) => res.body.items.map((i) => i.id);
  const pipelinesApi = (actor: keyof Actors, method: 'get' | 'post' | 'patch' | 'delete', path = '') =>
    workspaceRequest(server, actors[actor], method, W, `/pipelines${path}`);

  describe('S1 create', () => {
    it('AC1.1 minimum: 201, exact view keys; pipeline and status come from the stage; one row', async () => {
      const res = await api('memberA', 'post').send({ title: ' ACME renewal ', stageId: st.Qualified }).expect(201);
      expect(Object.keys(res.body).sort()).toEqual(KEYS);
      expect(res.body).toMatchObject({
        title: 'ACME renewal', pipelineId: sales, pipeline: { id: sales, name: 'Sales' }, stageId: st.Qualified,
        stage: { id: st.Qualified, name: 'Qualified', type: 'open' }, status: 'open',
        amountMinor: null, currency: null, contactId: null, contact: null, companyId: null, company: null,
        expectedCloseDate: null, notes: null, deletedAt: null,
      });
      expect(res.body.createdAt).toBe(res.body.updatedAt);
      expect(Math.abs(Date.now() - Date.parse(res.body.createdAt))).toBeLessThan(10_000);
      expect(await count()).toBe(1);
      const won = await api('memberA', 'post').send({ title: 'W', stageId: st.Won }).expect(201);
      expect(won.body).toMatchObject({ status: 'won', stage: { type: 'won' } });
    });

    it('AC1.2 full body: the amount is a JSON number up to 10^15-1, date YYYY-MM-DD, contact and company projected; upper-case ids canonicalized', async () => {
      const c = await contact('Олена', { lastName: 'Коваль' });
      const co = await company('Acme');
      const res = await api('adminA', 'post')
        .send({
          title: 'Big', stageId: st.Lead.toUpperCase(), amountMinor: MAX, currency: 'JPY', contactId: c.id.toUpperCase(), companyId: co.id,
          expectedCloseDate: '2027-01-31', notes: 'Рядок 1\nРядок 2',
        })
        .expect(201);
      expect(res.body).toMatchObject({
        amountMinor: MAX, currency: 'JPY', contactId: c.id, contact: { id: c.id, firstName: 'Олена', lastName: 'Коваль' },
        companyId: co.id, company: { id: co.id, name: 'Acme' }, expectedCloseDate: '2027-01-31', notes: 'Рядок 1\nРядок 2',
      });
      expect(typeof res.body.amountMinor).toBe('number');
      const row = await prisma.deal.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(row.amountMinor).toBe(BigInt(MAX));
      expect(row.expectedCloseDate?.toISOString()).toBe('2027-01-31T00:00:00.000Z');
      const zero = await create({ title: 'Free', amountMinor: 0, currency: 'USD' });
      expect(zero.amountMinor).toBe(0);
    });

    const bad: [string, Record<string, unknown>, string][] = [
      ['title missing', { title: undefined }, 'title'],
      ['title empty', { title: '' }, 'title'],
      ['title spaces', { title: '   ' }, 'title'],
      ['title 201 code points', { title: 'я'.repeat(201) }, 'title'],
      ['title Cc', { title: 'a\u0007b' }, 'title'],
      ['title Cf (bidi)', { title: 'a\u202Eb' }, 'title'],
      ['title not a string', { title: 123 }, 'title'],
      ['stageId missing', { stageId: undefined }, 'stageId'],
      ['stageId not a UUID', { stageId: 'nope' }, 'stageId'],
      ['stageId null', { stageId: null }, 'stageId'],
      ['amountMinor -1', { amountMinor: -1, currency: 'USD' }, 'amountMinor'],
      ['amountMinor 1.5', { amountMinor: 1.5, currency: 'USD' }, 'amountMinor'],
      ['amountMinor "100"', { amountMinor: '100', currency: 'USD' }, 'amountMinor'],
      ['amountMinor 1e15', { amountMinor: 1e15, currency: 'USD' }, 'amountMinor'],
      ['amountMinor true', { amountMinor: true, currency: 'USD' }, 'amountMinor'],
      ['currency lower case', { amountMinor: 1, currency: 'usd' }, 'currency'],
      ['currency 2 letters', { amountMinor: 1, currency: 'US' }, 'currency'],
      ['currency not ISO 4217', { amountMinor: 1, currency: 'ABC' }, 'currency'],
      ['currency a number', { amountMinor: 1, currency: 123 }, 'currency'],
      ['amount without currency', { amountMinor: 5 }, 'currency'],
      ['currency without amount', { currency: 'USD' }, 'currency'],
      ['date 2026-02-30', { expectedCloseDate: '2026-02-30' }, 'expectedCloseDate'],
      ['date 2026-1-5', { expectedCloseDate: '2026-1-5' }, 'expectedCloseDate'],
      ['date as ISO datetime', { expectedCloseDate: '2026-01-05T10:00:00Z' }, 'expectedCloseDate'],
      ['date year 1899', { expectedCloseDate: '1899-12-31' }, 'expectedCloseDate'],
      ['date year 3000', { expectedCloseDate: '3000-01-01' }, 'expectedCloseDate'],
      ['notes 5001 code points', { notes: 'я'.repeat(5001) }, 'notes'],
      ['contactId not a UUID', { contactId: 'x' }, 'contactId'],
      ['companyId not a UUID', { companyId: 'x' }, 'companyId'],
    ];
    it.each(bad)('AC1.3 %s -> 400 naming the field, nothing created', async (_n, override, field) => {
      const res = await api('memberA', 'post').send({ title: 'T', stageId: st.Lead, ...override }).expect(400);
      expect(messages(res).some((m) => m.startsWith(field)), messages(res).join('|')).toBe(true);
      expect(await count()).toBe(0);
    });

    it('AC1.3 an empty body is a 400 naming title; a non-JSON body is a 400 of the body parser (as for every resource), nothing created', async () => {
      const empty = await api('memberA', 'post').expect(400);
      expect(messages(empty).some((m) => m.startsWith('title')), JSON.stringify(empty.body)).toBe(true);
      await api('memberA', 'post').set('Content-Type', 'application/json').send('not json').expect(400);
      expect(await count()).toBe(0);
    });

    it('AC1.4 404 of the stage, contact and company (unknown, deleted, deleted pipeline); the order is Stage, Contact, Company; nothing created', async () => {
      const delContact = await contact('Gone', { deletedAt: new Date() });
      const delCompany = await company('Gone', { deletedAt: new Date() });
      const delPipeline = await seedPipeline(prisma, W, 'Old', ['X']);
      await prisma.pipeline.update({ where: { id: delPipeline.id }, data: { deletedAt: new Date() } });
      const delStage = await prisma.stage.create({ data: { workspaceId: W, pipelineId: sales, name: 'Dead', position: null, deletedAt: new Date() } });
      const expect404 = async (body: Record<string, unknown>, message: string) => {
        const res = await api('memberA', 'post').send({ title: 'T', stageId: st.Lead, ...body }).expect(404);
        expect(res.body).toMatchObject({ statusCode: 404, message });
      };
      for (const stageId of [randomUUID(), delStage.id, delPipeline.stages[0]!.id]) await expect404({ stageId }, 'Stage not found');
      for (const contactId of [randomUUID(), delContact.id]) await expect404({ contactId }, 'Contact not found');
      for (const companyId of [randomUUID(), delCompany.id]) await expect404({ companyId }, 'Company not found');
      await expect404({ stageId: randomUUID(), contactId: randomUUID(), companyId: randomUUID() }, 'Stage not found');
      await expect404({ contactId: randomUUID(), companyId: randomUUID() }, 'Contact not found');
      expect(await count()).toBe(0);
    });

    it('AC1.5 id, workspaceId, pipelineId, status, stage, createdAt, deletedAt in the body are ignored', async () => {
      const id = randomUUID();
      const res = await api('memberA', 'post')
        .send({
          title: 'T', stageId: st.Lead, id, workspaceId: fx.B.id, pipelineId: support.id, status: 'won',
          stage: { id: stB }, createdAt: '2000-01-01T00:00:00.000Z', deletedAt: '2000-01-01T00:00:00.000Z',
        })
        .expect(201);
      expect(res.body.id).not.toBe(id);
      expect(res.body).toMatchObject({ pipelineId: sales, status: 'open', stageId: st.Lead, deletedAt: null });
      expect(res.body.createdAt.startsWith('2000')).toBe(false);
      expect(await prisma.deal.count({ where: { workspaceId: fx.B.id } })).toBe(0);
    });
  });

  describe('S2 read', () => {
    it('AC2.1 GET by id: 200 with the projection; unknown, foreign-format, deleted and malformed ids are one 404', async () => {
      const d = await create({ title: 'One' });
      const res = await api('memberA', 'get', `/${d.id}`).expect(200);
      expect(res.body).toEqual(d);
      const deleted = await seed('Deleted', { deletedAt: new Date() });
      for (const id of [randomUUID(), deleted.id, 'abc', "x'; DROP TABLE deals;--"]) {
        const nf = await api('memberA', 'get', `/${encodeURIComponent(id)}`).expect(404);
        expect(nf.body).toMatchObject({ statusCode: 404, message: 'Deal not found' });
      }
    });

    it('AC2.2 envelope, default order createdAt desc then id desc, limit/offset, 400 for bad paging', async () => {
      const a = await seed('A');
      await sleep(5);
      const b = await seed('B');
      const res = await api('memberA', 'get').expect(200);
      expect(Object.keys(res.body).sort()).toEqual(['items', 'limit', 'offset', 'total']);
      expect(res.body).toMatchObject({ total: 2, limit: 20, offset: 0 });
      expect(ids(res)).toEqual([b.id, a.id]);
      expect(ids(await api('memberA', 'get', '?limit=1&offset=1').expect(200))).toEqual([a.id]);
      for (const q of ['limit=0', 'limit=101', 'offset=-1', 'limit=x', 'limit=1.5', 'limit=1&limit=2']) await api('memberA', 'get', `?${q}`).expect(400);
    });

    it('AC2.3 filters q (literal wildcards), pipelineId, stageId, status, contactId, companyId (AND); bad values 400', async () => {
      const c = await contact('C');
      const co = await company('Co');
      const d1 = await seed('Alpha 100%', { contactId: c.id });
      const d2 = await seed('Beta_deal', { companyId: co.id }, st.Won);
      const d3 = await seed('Gamma \\ path', {}, support.stages[0]!.id);
      const list = async (q: string) => ids(await api('memberA', 'get', `?${q}`).expect(200)).sort();
      expect(await list('q=alpha')).toEqual([d1.id]);
      expect(await list('q=100%25')).toEqual([d1.id]);
      expect(await list('q=%25')).toEqual([d1.id]);
      expect(await list('q=_')).toEqual([d2.id]);
      expect(await list('q=%5C')).toEqual([d3.id]);
      expect(await list('q=')).toHaveLength(3);
      expect(await list(`pipelineId=${support.id}`)).toEqual([d3.id]);
      expect(await list(`stageId=${st.Won}`)).toEqual([d2.id]);
      expect(await list('status=won')).toEqual([d2.id]);
      expect(await list('status=open')).toEqual([d1.id, d3.id].sort());
      expect(await list(`contactId=${c.id}`)).toEqual([d1.id]);
      expect(await list(`companyId=${co.id}`)).toEqual([d2.id]);
      expect(await list(`pipelineId=${sales}&status=open`)).toEqual([d1.id]);
      expect(await list(`pipelineId=${sales}&stageId=${st.Won}&q=beta`)).toEqual([d2.id]);
      expect(await list(`stageId=${randomUUID()}`)).toEqual([]);
      for (const q of [`q=${'x'.repeat(201)}`, 'q=a&q=b', 'status=bogus', 'pipelineId=x', 'stageId=', 'contactId=x', 'companyId=x', `pipelineId=${sales}&pipelineId=${sales}`, 'deleted=maybe']) {
        await api('memberA', 'get', `?${q}`).expect(400);
      }
      // the filter by a DELETED contact / company is an empty page, not the deals that still point at it
      await prisma.contact.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      await prisma.company.update({ where: { id: co.id }, data: { deletedAt: new Date() } });
      expect(await list(`contactId=${c.id}`)).toEqual([]);
      expect(await list(`companyId=${co.id}`)).toEqual([]);
    });

    it('AC2.4 every sort x order is a total order; NULLs last for amountMinor and expectedCloseDate in both directions; bad sort/order 400', async () => {
      const a = await seed('b', { amountMinor: 300n, currency: 'USD', expectedCloseDate: new Date('2027-03-01T00:00:00Z') });
      await sleep(5);
      const b = await seed('A', { amountMinor: 100n, currency: 'USD' });
      await sleep(5);
      const c = await seed('c', { expectedCloseDate: new Date('2027-01-01T00:00:00Z') });
      const order = async (sort: string, dir: string) => ids(await api('memberA', 'get', `?sort=${sort}&order=${dir}`).expect(200));
      expect(await order('amountMinor', 'asc')).toEqual([b.id, a.id, c.id]);
      expect(await order('amountMinor', 'desc')).toEqual([a.id, b.id, c.id]);
      expect(await order('expectedCloseDate', 'asc')).toEqual([c.id, a.id, b.id]);
      expect(await order('expectedCloseDate', 'desc')).toEqual([a.id, c.id, b.id]);
      expect(await order('createdAt', 'asc')).toEqual([a.id, b.id, c.id]);
      expect(await order('createdAt', 'desc')).toEqual([c.id, b.id, a.id]);
      expect(await order('title', 'asc')).toHaveLength(3);
      expect(await order('updatedAt', 'desc')).toHaveLength(3);
      for (const q of ['sort=notes', 'sort=status', 'order=up', 'sort=title&sort=createdAt']) await api('memberA', 'get', `?${q}`).expect(400);
    });

    it('AC2.5 a deleted contact/company is null (the id stays, no name leaks); after its restore it is an object again', async () => {
      const c = await contact('Secret', { lastName: 'Name' });
      const co = await company('SecretCo');
      const d = await create({ title: 'Linked', contactId: c.id, companyId: co.id });
      await prisma.contact.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      await prisma.company.update({ where: { id: co.id }, data: { deletedAt: new Date() } });
      for (const res of [await api('memberA', 'get', `/${d.id}`).expect(200), (await api('memberA', 'get').expect(200)) as any]) {
        const view = (res.body.items ?? [res.body]).find((x: View) => x.id === d.id);
        expect(view).toMatchObject({ contactId: c.id, contact: null, companyId: co.id, company: null });
        expect(JSON.stringify(res.body)).not.toContain('Secret');
      }
      await prisma.contact.update({ where: { id: c.id }, data: { deletedAt: null } });
      await prisma.company.update({ where: { id: co.id }, data: { deletedAt: null } });
      expect((await api('memberA', 'get', `/${d.id}`).expect(200)).body).toMatchObject({ contact: { id: c.id, firstName: 'Secret' }, company: { id: co.id, name: 'SecretCo' } });
    });

    it('AC2.6 PATCH of a stage type open -> won changes the status of its deals in GET and in the filter', async () => {
      const p = await seedPipeline(prisma, W, 'Typed', ['Stage1', 'Stage2']);
      const d = await createDeal(prisma, W, p.stages[0]!.id, 'Typed deal');
      expect((await api('memberA', 'get', `/${d.id}`).expect(200)).body.status).toBe('open');
      await pipelinesApi('adminA', 'patch', `/${p.id}/stages/${p.stages[0]!.id}`).send({ type: 'won' }).expect(200);
      const after = (await api('memberA', 'get', `/${d.id}`).expect(200)).body;
      expect(after).toMatchObject({ status: 'won', stage: { type: 'won' } });
      expect(ids(await api('memberA', 'get', `?status=won&pipelineId=${p.id}`).expect(200))).toEqual([d.id]);
      expect(ids(await api('memberA', 'get', `?status=open&pipelineId=${p.id}`).expect(200))).toEqual([]);
    });
  });

  describe('S3 update', () => {
    it('AC3.1 absent = unchanged, null = cleared, updatedAt moves; title null is 400; an empty body is 400', async () => {
      const c = await contact('C');
      const d = await create({ title: 'Old', amountMinor: 5, currency: 'USD', notes: 'n', contactId: c.id, expectedCloseDate: '2027-05-05' });
      await sleep(5);
      const res = await api('memberA', 'patch', `/${d.id}`).send({ title: 'New', notes: null }).expect(200);
      expect(res.body).toMatchObject({ title: 'New', notes: null, amountMinor: 5, currency: 'USD', contactId: c.id, expectedCloseDate: '2027-05-05', stageId: st.Lead });
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(d.updatedAt));
      const cleared = await api('memberA', 'patch', `/${d.id}`).send({ contactId: null, expectedCloseDate: null }).expect(200);
      expect(cleared.body).toMatchObject({ contactId: null, contact: null, expectedCloseDate: null });
      const big = await api('memberA', 'patch', `/${d.id}`).send({ amountMinor: MAX, currency: 'EUR' }).expect(200);
      expect(big.body).toMatchObject({ amountMinor: MAX, currency: 'EUR' });
      const before = await snapshotDeals(prisma, W);
      const nullTitle = await api('memberA', 'patch', `/${d.id}`).send({ title: null }).expect(400);
      expect(messages(nullTitle).some((m) => m.startsWith('title'))).toBe(true);
      for (const body of [{}, { unknown: 1 }]) {
        const empty = await api('memberA', 'patch', `/${d.id}`).send(body).expect(400);
        expect(messages(empty)).toEqual([expect.stringMatching(/^body: must contain at least one of: title, amountMinor, currency/)]);
      }
      expect(await snapshotDeals(prisma, W)).toEqual(before);
    });

    it('AC3.2 amountMinor and currency only together; both null clears both', async () => {
      const d = await create({ title: 'P', amountMinor: 5, currency: 'USD' });
      for (const body of [{ amountMinor: 7 }, { currency: 'EUR' }, { amountMinor: null }, { currency: null }, { amountMinor: 7, currency: null }, { amountMinor: null, currency: 'USD' }]) {
        const res = await api('memberA', 'patch', `/${d.id}`).send(body).expect(400);
        expect(messages(res).some((m) => m.startsWith('currency'))).toBe(true);
      }
      expect((await api('memberA', 'get', `/${d.id}`).expect(200)).body).toMatchObject({ amountMinor: 5, currency: 'USD' });
      const cleared = await api('memberA', 'patch', `/${d.id}`).send({ amountMinor: null, currency: null }).expect(200);
      expect(cleared.body).toMatchObject({ amountMinor: null, currency: null });
    });

    it('AC3.3 stageId is a 400 pointing to move (the stage stays); pipelineId and status are ignored', async () => {
      const d = await create({ title: 'S' });
      for (const body of [{ stageId: st.Won }, { stageId: null }, { title: 'X', stageId: st.Won }]) {
        const res = await api('memberA', 'patch', `/${d.id}`).send(body).expect(400);
        expect(messages(res)).toContain('stageId: use POST /deals/{dealId}/move');
      }
      const ok = await api('memberA', 'patch', `/${d.id}`).send({ title: 'S2', pipelineId: support.id, status: 'won' }).expect(200);
      expect(ok.body).toMatchObject({ title: 'S2', pipelineId: sales, status: 'open', stageId: st.Lead });
    });

    it('AC3.4 contact/company 404 (unchanged deal); an unknown deal beats a bad company', async () => {
      const d = await create({ title: 'L' });
      const gone = await contact('G', { deletedAt: new Date() });
      const before = await snapshotDeals(prisma, W);
      for (const [body, message] of [
        [{ contactId: randomUUID() }, 'Contact not found'],
        [{ contactId: gone.id }, 'Contact not found'],
        [{ companyId: randomUUID() }, 'Company not found'],
        [{ title: 'X', contactId: randomUUID(), companyId: randomUUID() }, 'Contact not found'],
      ] as const) {
        const res = await api('memberA', 'patch', `/${d.id}`).send(body).expect(404);
        expect(res.body).toMatchObject({ message });
      }
      expect(await snapshotDeals(prisma, W)).toEqual(before);
      const res = await api('memberA', 'patch', `/${randomUUID()}`).send({ companyId: randomUUID() }).expect(404);
      expect(res.body).toMatchObject({ message: 'Deal not found' });
      const del = await seed('Del', { deletedAt: new Date() });
      expect((await api('memberA', 'patch', `/${del.id}`).send({ title: 'X' }).expect(404)).body).toMatchObject({ message: 'Deal not found' });
    });
  });

  describe('S4 move', () => {
    it('AC4.1 any member moves a deal to another active stage of the same pipeline: stage, status, updatedAt', async () => {
      const d = await create({ title: 'M' });
      await sleep(5);
      const res = await api('memberA', 'post', `/${d.id}/move`).send({ stageId: st.Won }).expect(200);
      expect(res.body).toMatchObject({ id: d.id, stageId: st.Won, stage: { id: st.Won, name: 'Won', type: 'won' }, status: 'won', pipelineId: sales });
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(d.updatedAt));
      expect((await api('memberA', 'get', `/${d.id}`).expect(200)).body).toEqual(res.body);
      expect(await invariantID(prisma)).toEqual([]);
    });

    it('AC4.2 a move into the same stage is a 200 no-op: the row is identical, updatedAt included', async () => {
      const d = await create({ title: 'M' });
      const before = await snapshotDeals(prisma, W);
      const res = await api('memberA', 'post', `/${d.id}/move`).send({ stageId: st.Lead }).expect(200);
      expect(res.body).toEqual(d);
      expect(await snapshotDeals(prisma, W)).toEqual(before);
    });

    it('AC4.3 errors in order: 400 body, 404 deal, 404 stage (unknown, deleted, deleted pipeline), 409 other pipeline; the row never changes', async () => {
      const d = await create({ title: 'M' });
      const del = await seed('Del', { deletedAt: new Date() });
      const delStage = await prisma.stage.create({ data: { workspaceId: W, pipelineId: sales, name: 'Dead2', position: null, deletedAt: new Date() } });
      const before = await snapshotDeals(prisma, W);
      for (const body of [{}, { stageId: 'x' }, { stageId: null }]) {
        const res = await api('memberA', 'post', `/${d.id}/move`).send(body).expect(400);
        expect(messages(res).some((m) => m.startsWith('stageId'))).toBe(true);
      }
      for (const id of [randomUUID(), del.id]) {
        expect((await api('memberA', 'post', `/${id}/move`).send({ stageId: st.Won }).expect(404)).body).toMatchObject({ message: 'Deal not found' });
      }
      expect((await api('memberA', 'post', `/${randomUUID()}/move`).send({ stageId: randomUUID() }).expect(404)).body).toMatchObject({ message: 'Deal not found' });
      for (const stageId of [randomUUID(), delStage.id]) {
        expect((await api('memberA', 'post', `/${d.id}/move`).send({ stageId }).expect(404)).body).toMatchObject({ message: 'Stage not found' });
      }
      const res = await api('memberA', 'post', `/${d.id}/move`).send({ stageId: support.stages[0]!.id }).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, message: 'Stage belongs to another pipeline' });
      expect(await snapshotDeals(prisma, W)).toEqual(before);
    });
  });

  describe('S5 delete, trash, restore, roles', () => {
    it('AC5.1 admin DELETE: 204; the deal is invisible everywhere and only in the trash; the references are untouched; repeat is 404', async () => {
      const c = await contact('C');
      const co = await company('Co');
      const d = await create({ title: 'Doomed', contactId: c.id, companyId: co.id });
      await api('adminA', 'delete', `/${d.id}`).expect(204);
      expect((await prisma.deal.findUniqueOrThrow({ where: { id: d.id } })).deletedAt).not.toBeNull();
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: c.id } })).deletedAt).toBeNull();
      expect((await prisma.company.findUniqueOrThrow({ where: { id: co.id } })).deletedAt).toBeNull();
      expect((await prisma.stage.findUniqueOrThrow({ where: { id: st.Lead } })).deletedAt).toBeNull();
      await expectDeletedInvisible({
        server, actor: actors.adminA, workspaceId: W, resource: '/deals', id: d.id, searchText: 'Doomed',
        notFound: 'Deal not found', sorts: ['title', 'amountMinor', 'expectedCloseDate', 'createdAt', 'updatedAt'], patchBody: { title: 'X' },
      });
      await api('adminA', 'delete', `/${d.id}`).expect(404);
    });

    it('AC5.2 the trash: the same filters and sorts; stage and pipeline are objects even when they are deleted (D9)', async () => {
      const p = await seedPipeline(prisma, W, 'Trashy', ['One', 'Two']);
      const d1 = await createDeal(prisma, W, p.stages[0]!.id, 'Alpha', { deletedAt: new Date(), amountMinor: 5n, currency: 'USD' });
      const d2 = await createDeal(prisma, W, p.stages[1]!.id, 'Beta', { deletedAt: new Date() });
      await seed('Active');
      await prisma.stage.update({ where: { id: p.stages[1]!.id }, data: { deletedAt: new Date(), position: null } });
      await prisma.pipeline.update({ where: { id: p.id }, data: { deletedAt: new Date() } });
      const res = await api('adminA', 'get', '?deleted=only&sort=title&order=asc').expect(200);
      expect(ids(res)).toEqual([d1.id, d2.id]);
      expect(res.body.total).toBe(2);
      expect(res.body.items[0]).toMatchObject({ stage: { id: p.stages[0]!.id, name: 'One', type: 'open' }, pipeline: { id: p.id, name: 'Trashy' } });
      expect(res.body.items[1]).toMatchObject({ stage: { id: p.stages[1]!.id, name: 'Two' }, pipeline: { id: p.id } });
      expect(ids(await api('adminA', 'get', '?deleted=only&q=alp').expect(200))).toEqual([d1.id]);
      expect(ids(await api('adminA', 'get', `?deleted=only&stageId=${p.stages[1]!.id}`).expect(200))).toEqual([d2.id]);
      expect(ids(await api('adminA', 'get', '?deleted=only&status=open').expect(200)).sort()).toEqual([d1.id, d2.id].sort());
      expect(ids(await api('adminA', 'get', '?deleted=only&sort=amountMinor&order=desc').expect(200))).toEqual([d1.id, d2.id]);
    });

    it('AC5.3 restore: into the saved stage, or into the given active stage of the same pipeline', async () => {
      const a = await seed('A', {}, st.Qualified);
      await softDelete(a.id);
      const res = await api('adminA', 'post', `/${a.id}/restore`).expect(200);
      expect(res.body).toMatchObject({ id: a.id, stageId: st.Qualified, deletedAt: null });
      expect((await api('memberA', 'get', `/${a.id}`).expect(200)).body.deletedAt).toBeNull();
      const b = await seed('B');
      await softDelete(b.id);
      const moved = await api('ownerA', 'post', `/${b.id}/restore`).send({ stageId: st.Lost }).expect(200);
      expect(moved.body).toMatchObject({ stageId: st.Lost, status: 'lost', deletedAt: null });
      expect(await invariantID(prisma)).toEqual([]);
    });

    it('AC5.4 restore errors in order; nothing changes; a deleted contact/company does not block (null in the view)', async () => {
      const c = await contact('C');
      const d = await seed('R', { contactId: c.id });
      const del = async () => {
        await prisma.deal.update({ where: { id: d.id }, data: { deletedAt: new Date(), stageId: st.Proposal } });
      };
      await del();
      const delStage = await prisma.stage.create({ data: { workspaceId: W, pipelineId: sales, name: 'Dead3', position: null, deletedAt: new Date() } });
      const active = await seed('Active');
      const before = await snapshotDeals(prisma, W);
      const err = async (id: string, body: object | undefined, status: number, message: string) => {
        const res = await api('adminA', 'post', `/${id}/restore`).send(body).expect(status);
        expect(res.body).toMatchObject({ message });
      };
      await err(randomUUID(), undefined, 404, 'Deal not found');
      await err(active.id, undefined, 404, 'Deal not found'); // not in the trash
      await err(d.id, { stageId: randomUUID() }, 404, 'Stage not found');
      await err(d.id, { stageId: delStage.id }, 404, 'Stage not found');
      await err(d.id, { stageId: stB }, 404, 'Stage not found');
      await err(d.id, { stageId: support.stages[0]!.id }, 409, 'Stage belongs to another pipeline');
      expect((await api('adminA', 'post', `/${d.id}/restore`).send({ stageId: 'x' }).expect(400)).body.message[0]).toMatch(/^stageId/);
      // the saved stage was deleted (without stageId): 409 Stage is deleted; with another active stage it works
      await prisma.stage.update({ where: { id: st.Proposal }, data: { deletedAt: new Date(), position: null } });
      await err(d.id, undefined, 409, 'Stage is deleted');
      // the pipeline is deleted: 409 Pipeline is deleted (before Stage is deleted)
      await prisma.pipeline.update({ where: { id: sales }, data: { deletedAt: new Date() } });
      await err(d.id, undefined, 409, 'Pipeline is deleted');
      await err(d.id, { stageId: st.Lead }, 409, 'Pipeline is deleted');
      expect(await snapshotDeals(prisma, W)).toEqual(before);
      // put things back: the pipeline and the stage are restored, the contact is deleted -> restore is allowed, contact null
      await prisma.pipeline.update({ where: { id: sales }, data: { deletedAt: null } });
      await prisma.stage.update({ where: { id: st.Proposal }, data: { deletedAt: null, position: 2 } });
      await prisma.contact.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      const ok = await api('adminA', 'post', `/${d.id}/restore`).expect(200);
      expect(ok.body).toMatchObject({ stageId: st.Proposal, contactId: c.id, contact: null });
    });

    it('AC5.5 roles: member 2xx on list/get/create/PATCH/move, 403 on DELETE/restore/trash (rows unchanged); admin and owner everything; a demotion applies at once', async () => {
      const d = await create({ title: 'R' });
      const gone = await seed('Gone', { deletedAt: new Date() });
      const before = await snapshotDeals(prisma, W);
      await api('memberA', 'get').expect(200);
      await api('memberA', 'get', `/${d.id}`).expect(200);
      await api('memberA', 'patch', `/${d.id}`).send({ title: 'R2' }).expect(200);
      await api('memberA', 'post', `/${d.id}/move`).send({ stageId: st.Qualified }).expect(200);
      const after = await snapshotDeals(prisma, W);
      expectForbiddenRole(await api('memberA', 'delete', `/${d.id}`));
      expectForbiddenRole(await api('memberA', 'post', `/${gone.id}/restore`));
      expectForbiddenRole(await api('memberA', 'get', '?deleted=only'));
      expect(await snapshotDeals(prisma, W)).toEqual(after);
      expect(before).not.toEqual(after);
      await api('memberA', 'get', '?deleted=only&limit=0').expect(400); // Zod first, then the role
      for (const actor of ['adminA', 'ownerA'] as const) {
        const x = await create({ title: actor }, actor);
        await api(actor, 'delete', `/${x.id}`).expect(204);
        await api(actor, 'post', `/${x.id}/restore`).expect(200);
        await api(actor, 'get', '?deleted=only').expect(200);
      }
      await prisma.membership.updateMany({ where: { userId: actors.adminA.userId, workspaceId: W }, data: { role: 'member' } });
      try {
        expectForbiddenRole(await api('adminA', 'delete', `/${d.id}`));
      } finally {
        await prisma.membership.updateMany({ where: { userId: actors.adminA.userId, workspaceId: W }, data: { role: 'admin' } });
      }
    });
  });

  describe('S6 integrity of pipelines and stages (CRM-037 S13)', () => {
    it('AC6.1 AC6.3 DELETE of a stage with an active deal is 409 Stage has deals (positions unchanged); with deleted deals only it is 204', async () => {
      const p = await seedPipeline(prisma, W, 'Cut', ['A', 'B', 'C']);
      const [a, b, c] = p.stages;
      const d = await createDeal(prisma, W, b!.id, 'Inside');
      const stagesBefore = await prisma.stage.findMany({ where: { pipelineId: p.id }, orderBy: { id: 'asc' } });
      const res = await pipelinesApi('adminA', 'delete', `/${p.id}/stages/${b!.id}`).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, message: 'Stage has deals' });
      expect(await prisma.stage.findMany({ where: { pipelineId: p.id }, orderBy: { id: 'asc' } })).toEqual(stagesBefore);
      // order of checks: 404 pipeline, 404 stage, 409 has deals, 409 last stage
      expect((await pipelinesApi('adminA', 'delete', `/${randomUUID()}/stages/${b!.id}`).expect(404)).body.message).toBe('Pipeline not found');
      expect((await pipelinesApi('adminA', 'delete', `/${p.id}/stages/${randomUUID()}`).expect(404)).body.message).toBe('Stage not found');
      await softDelete(d.id);
      await pipelinesApi('adminA', 'delete', `/${p.id}/stages/${b!.id}`).expect(204);
      expect(await invariantViolations(prisma)).toEqual([]);
      // the last-stage 409 comes after the deals 409
      const solo = await seedPipeline(prisma, W, 'Solo', ['Only']);
      await createDeal(prisma, W, solo.stages[0]!.id, 'x');
      expect((await pipelinesApi('adminA', 'delete', `/${solo.id}/stages/${solo.stages[0]!.id}`).expect(409)).body.message).toBe('Stage has deals');
      expect(a && c).toBeTruthy();
    });

    it('AC6.2 AC6.3 DELETE of a pipeline with an active deal in any stage is 409 Pipeline has deals; with deleted deals only it is 204', async () => {
      const p = await seedPipeline(prisma, W, 'Doomed', ['A', 'B']);
      const d = await createDeal(prisma, W, p.stages[1]!.id, 'Last stage deal');
      const res = await pipelinesApi('adminA', 'delete', `/${p.id}`).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, message: 'Pipeline has deals' });
      expect((await prisma.pipeline.findUniqueOrThrow({ where: { id: p.id } })).deletedAt).toBeNull();
      await pipelinesApi('adminA', 'delete', `/${randomUUID()}`).expect(404);
      await softDelete(d.id);
      await pipelinesApi('adminA', 'delete', `/${p.id}`).expect(204);
      expect(await invariantID(prisma)).toEqual([]);
      await pipelinesApi('adminA', 'delete', `/${p.id}`).expect(404);
    });
  });

  describe('S9 contract', () => {
    it('AC9.2 Swagger lists the 7 deal routes with the scale of amountMinor, and the new 409 of the two DELETEs', async () => {
      const doc = (await request(server).get('/docs-json').expect(200)).body as { paths: Record<string, Record<string, any>> };
      const base = '/v1/workspaces/{workspaceId}/deals';
      const routes = Object.keys(doc.paths).filter((p) => p.startsWith(base));
      expect(routes.sort()).toEqual([base, `${base}/{dealId}`, `${base}/{dealId}/move`, `${base}/{dealId}/restore`].sort());
      const ops = routes.flatMap((r) => Object.keys(doc.paths[r]!).map((m) => `${m.toUpperCase()} ${r.slice(base.length)}`)).sort();
      expect(ops).toEqual(['DELETE /{dealId}', 'GET ', 'GET /{dealId}', 'PATCH /{dealId}', 'POST ', 'POST /{dealId}/move', 'POST /{dealId}/restore']);
      expect(doc.paths[base]!.post.summary).toMatch(/MINOR units/);
      expect(JSON.stringify(doc.paths[base]!.post.requestBody)).toContain('amountMinor');
      expect(Object.keys(doc.paths[base]!.post.responses)).toEqual(expect.arrayContaining(['201', '400', '404']));
      expect(Object.keys(doc.paths[`${base}/{dealId}/move`]!.post.responses)).toEqual(expect.arrayContaining(['200', '404', '409']));
      expect(Object.keys(doc.paths[`${base}/{dealId}/restore`]!.post.responses)).toEqual(expect.arrayContaining(['200', '403', '404', '409']));
      const pipelines = '/v1/workspaces/{workspaceId}/pipelines';
      expect(Object.keys(doc.paths[`${pipelines}/{pipelineId}`]!.delete.responses)).toContain('409');
      expect(Object.keys(doc.paths[`${pipelines}/{pipelineId}/stages/{stageId}`]!.delete.responses)).toContain('409');
    });
  });
});
