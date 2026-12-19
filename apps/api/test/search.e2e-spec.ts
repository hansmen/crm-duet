import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import { createTenantFixture, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const messages = (res: { body: { message: unknown } }) => [res.body.message].flat().join('|');
interface Item {
  type: 'contact' | 'company' | 'deal';
  id: string;
  title: string;
  subtitle: string | null;
}
type Page = { items: Item[]; total: number; limit: number; offset: number };

/** Full-text search of CRM-045 (S1, S2 of design.md); isolation and trash are in search-isolation.e2e-spec.ts. */
describe('search (CRM-045)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let W: string;
  let stageId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    W = fx.A.id;
    stageId = (await prisma.stage.findFirstOrThrow({ where: { workspaceId: W } })).id;
    const contact = async (key: string, data: Record<string, unknown>) => {
      ids[key] = (await prisma.contact.create({ data: { workspaceId: W, ...data } as never })).id;
    };
    await contact('ivanPetrenko', {
      firstName: 'Іван',
      lastName: 'Петренко-Ко',
      email: 'ivan.petrenko@acme.com',
      jobTitle: 'Директор',
      notes: 'Любить кенгуру',
    });
    await contact('ivanKoval', { firstName: 'Іван', lastName: 'Коваль', email: 'koval@other.test' });
    await contact('kovalchuk', { firstName: 'Олена', lastName: 'Ковальчук' });
    await contact('mariana', { firstName: 'Мар\u2019яна', phone: '+380501112233' });
    ids['acme'] = (
      await prisma.company.create({
        data: { workspaceId: W, name: 'Acme Corp', website: 'https://www.acme-corp.example.org/about', industry: 'Software', notes: 'works with quokka' },
      })
    ).id;
    ids['dealKoval'] = (await createDeal(prisma, W, stageId, 'Угода', { notes: 'клієнт Ковальчук', amountMinor: 123456789n, currency: 'USD' })).id;
    ids['dealAcme'] = (await createDeal(prisma, W, stageId, 'Acme renewal 2027')).id;
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });

  const find = (qs: string, actor: keyof TenantFixture['actors'] | null = 'memberA', ws = W) =>
    workspaceRequest(server, actor === null ? null : fx.actors[actor], 'get', ws, `/search${qs}`);
  const search = async (q: string, extra = '') => (await find(`?q=${encodeURIComponent(q)}${extra}`).expect(200)).body as Page;
  const idsOf = (p: Page) => p.items.map((i) => i.id);

  describe('S1 request', () => {
    it('AC1.1 q is required: missing, empty and blank are a 400 naming q', async () => {
      for (const qs of ['', '?q=', '?q=%20%20', '?limit=5']) {
        const res = await find(qs).expect(400);
        expect(messages(res), qs).toMatch(/^q: /);
      }
    });

    it('AC1.1 a q over 200 code points, control characters and a repeated q are a 400', async () => {
      expect(messages(await find(`?q=${'a'.repeat(201)}`).expect(400))).toMatch(/q: .*at most 200/);
      expect(messages(await find('?q=ab%00cd').expect(400))).toMatch(/q: .*control/);
      expect(messages(await find('?q=ab&q=cd').expect(400))).toMatch(/^q: /);
      await find(`?q=${'a'.repeat(200)}`).expect(200);
    });

    it('AC1.3 a q without a word of 2+ characters is a 400', async () => {
      for (const q of ['x', 'a & b | !c', '%_\\', '  \'  ', '!!']) {
        const res = await find(`?q=${encodeURIComponent(q)}`).expect(400);
        expect(messages(res), q).toBe('q: must contain a word of at least 2 characters');
      }
    });

    it('AC1.2 tsquery syntax in q is just text: no 500', async () => {
      for (const q of ["foo:* bar'", "'ab' & (cd)", 'ab | !cd', 'ab<->cd', 'a\\b cd']) {
        const res = await find(`?q=${encodeURIComponent(q)}`);
        expect(res.status, q).toBe(200);
      }
    });

    it('AC1.4 types: a list of known types in any order; unknown and empty elements are rejected, repeats are accepted', async () => {
      const q = '?q=acme';
      expect(idsOf((await find(`${q}&types=deal,company`).expect(200)).body as Page).sort()).toEqual([ids['acme'], ids['dealAcme']].sort());
      await find(`${q}&types=deal,deal`).expect(200);
      for (const types of ['person', 'contact,', ',deal', '', 'contact;deal', 'Contact']) {
        expect(messages(await find(`${q}&types=${encodeURIComponent(types)}`).expect(400)), types).toMatch(/^types: /);
      }
      expect(messages(await find(`${q}&types=deal&types=contact`).expect(400))).toMatch(/^types: /);
    });

    it('AC1.4 limit and offset follow ADR 0005', async () => {
      for (const qs of ['limit=0', 'limit=101', 'limit=x', 'offset=-1', 'offset=1000001', 'limit=1.5']) {
        expect(messages(await find(`?q=acme&${qs}`).expect(400))).toMatch(new RegExp(`^${qs.split('=')[0]}`));
      }
      expect((await search('acme', '&limit=100&offset=1000000')).items).toEqual([]);
    });
  });

  describe('S2 result', () => {
    it('AC2.1 items carry type, id, title and subtitle (and nothing else)', async () => {
      const p = await search('acme');
      expect(p).toMatchObject({ total: 3, limit: 20, offset: 0 });
      const byId = new Map(p.items.map((i) => [i.id, i]));
      expect(byId.get(ids['ivanPetrenko']!)).toEqual({ type: 'contact', id: ids['ivanPetrenko'], title: 'Іван Петренко-Ко', subtitle: 'ivan.petrenko@acme.com' });
      expect(byId.get(ids['acme']!)).toEqual({ type: 'company', id: ids['acme'], title: 'Acme Corp', subtitle: 'https://www.acme-corp.example.org/about' });
      expect(byId.get(ids['dealAcme']!)).toEqual({ type: 'deal', id: ids['dealAcme'], title: 'Acme renewal 2027', subtitle: null });
    });

    it('AC2.1 a contact without a last name has the first name as the title; without an email a null subtitle', async () => {
      const p = await search('мар\u2019яна');
      expect(p.items).toEqual([{ type: 'contact', id: ids['mariana'], title: 'Мар\u2019яна', subtitle: null }]);
    });

    it.each([
      ['first name', 'олена', 'kovalchuk'],
      ['last name', 'коваль', 'ivanKoval'],
      ['email local part', 'petrenko', 'ivanPetrenko'],
      ['email domain part', 'acme', 'ivanPetrenko'],
      ['whole email', 'ivan.petrenko@acme.com', 'ivanPetrenko'],
      ['job title', 'директор', 'ivanPetrenko'],
      ['contact notes', 'кенгуру', 'ivanPetrenko'],
      ['company name', 'corp', 'acme'],
      ['company website', 'example', 'acme'],
      ['company industry', 'software', 'acme'],
      ['company notes', 'quokka', 'acme'],
      ['deal title', 'renewal', 'dealAcme'],
      ['deal notes', 'клієнт', 'dealKoval'],
    ])('AC2.2 finds by %s (%s)', async (_field, q, key) => {
      expect(idsOf(await search(q))).toContain(ids[key]);
    });

    it('AC2.2 phone, amount and dates are not searchable', async () => {
      for (const q of ['380501112233', '501112233', '123456789', '2026']) {
        expect(idsOf(await search(q)), q).toEqual([]);
      }
    });

    it('AC2.3 case and Cyrillic: ІВАН, іван and Іван are the same; a prefix finds, an infix does not', async () => {
      for (const q of ['ІВАН', 'іван', 'Іван']) {
        expect(idsOf(await search(q, '&types=contact')).sort(), q).toEqual([ids['ivanKoval'], ids['ivanPetrenko']].sort());
      }
      expect(idsOf(await search('петр'))).toContain(ids['ivanPetrenko']);
      expect(idsOf(await search('петренко ко'))).toEqual([ids['ivanPetrenko']]);
      expect(idsOf(await search('ренко'))).toEqual([]);
    });

    it('AC2.3 an apostrophe splits the word as the database parser does', async () => {
      expect(idsOf(await search('Мар\u2019яна'))).toEqual([ids['mariana']]);
      expect(idsOf(await search("мар'яна"))).toEqual([ids['mariana']]);
    });

    it('AC2.4 several terms are an AND', async () => {
      expect(idsOf(await search('іван петр'))).toEqual([ids['ivanPetrenko']]);
      expect(idsOf(await search('іван коваль'))).toEqual([ids['ivanKoval']]);
      expect(idsOf(await search('іван olena'))).toEqual([]);
    });

    it('AC2.5 a match in the name outranks a match only in the notes', async () => {
      const p = await search('ковальчук');
      expect(idsOf(p)).toEqual([ids['kovalchuk'], ids['dealKoval']]);
    });

    it('AC2.5 equal rank falls back to the newest update, then to type and id; pages do not overlap', async () => {
      const base = Date.parse('2026-01-01T00:00:00Z');
      const created: string[] = [];
      for (let i = 0; i < 6; i++) {
        const c = await prisma.contact.create({
          data: { workspaceId: W, firstName: `Zebrafish${i}`, updatedAt: new Date(base + i * 60_000) },
        });
        created.push(c.id);
      }
      try {
        const all = await search('zebrafish', '&limit=100');
        expect(idsOf(all)).toEqual([...created].reverse());
        const first = await search('zebrafish', '&limit=2&offset=0');
        const second = await search('zebrafish', '&limit=2&offset=2');
        const four = await search('zebrafish', '&limit=4');
        expect([...idsOf(first), ...idsOf(second)]).toEqual(idsOf(four));
        expect(first).toMatchObject({ total: 6, limit: 2, offset: 0 });
        expect(second).toMatchObject({ total: 6, offset: 2 });
        expect(new Set([...idsOf(first), ...idsOf(second)]).size).toBe(4);
      } finally {
        await prisma.contact.deleteMany({ where: { id: { in: created } } });
      }
    });

    it('AC2.6 types filter the results and the total; an offset past the end is empty with the real total', async () => {
      const deals = await search('acme', '&types=deal');
      expect(deals).toMatchObject({ total: 1, items: [{ type: 'deal', id: ids['dealAcme'] }] });
      const all = await search('acme');
      expect(all.total).toBe(3);
      const past = await search('acme', '&offset=50');
      expect(past).toEqual({ items: [], total: 3, limit: 20, offset: 50 });
      expect(await search('acme', '&types=contact,company')).toMatchObject({ total: 2 });
    });

    it('AC2.7 nothing found is a 200 with an empty page', async () => {
      expect((await find('?q=zzqxnothing').expect(200)).body).toEqual({ items: [], total: 0, limit: 20, offset: 0 });
    });

    it('the response is not cached', async () => {
      const res = await find('?q=acme').expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('the user list q of the list endpoints keeps its substring contract (AC4.3 spot check)', async () => {
      const res = await workspaceRequest(server, fx.actors.memberA, 'get', W, '/contacts?q=ренко').expect(200);
      expect((res.body as Page).items.map((i) => i.id)).toContain(ids['ivanPetrenko']);
    });
  });

  describe('S4 documentation', () => {
    it('AC4.4 the OpenAPI document has the route, its parameters and a response schema', async () => {
      const doc = (await request(server).get('/docs-json').expect(200)).body as {
        paths: Record<string, { get?: { parameters?: { name: string; required?: boolean; description?: string }[]; responses: Record<string, unknown> } }>;
      };
      const op = doc.paths['/v1/workspaces/{workspaceId}/search']?.get;
      expect(op).toBeDefined();
      const params = Object.fromEntries((op!.parameters ?? []).map((p) => [p.name, p]));
      expect(Object.keys(params)).toEqual(expect.arrayContaining(['workspaceId', 'q', 'types', 'limit', 'offset']));
      expect(params['q']).toMatchObject({ required: true });
      expect(params['q']!.description).toMatch(/prefix/);
      expect(params['q']!.description).toMatch(/not a substring/);
      expect(op!.responses['200']).toBeDefined();
      expect(JSON.stringify(op!.responses['200'])).toMatch(/subtitle/);
    });
  });

  it('anonymous callers get 401', async () => {
    await find('?q=acme', null).expect(401);
  });
});
