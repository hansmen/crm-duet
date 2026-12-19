import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase, sleep } from './support/db.js';
import { expectDeletedInvisible } from './support/soft-delete.js';
import { createTenantFixture, expectForbiddenRole, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const KEYS = ['createdAt', 'deletedAt', 'id', 'industry', 'name', 'notes', 'phone', 'updatedAt', 'website'];
const messages = (res: { body: { message: unknown } }) => [res.body.message].flat().join('|');

/** Companies of the CRM-007 spec: CRUD, list, soft delete, restore, trash (isolation T1-T10 is in companies-isolation). */
describe('companies (CRM-007)', () => {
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
    await fx.cleanup();
    await app.close();
  });
  beforeEach(async () => {
    await prisma.company.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } });
  });

  const api = (actor: keyof typeof actors | null, method: 'get' | 'post' | 'patch' | 'delete', path = '', ws = W) =>
    workspaceRequest(server, actor ? actors[actor] : null, method, ws, `/companies${path}`);
  const create = async (body: Record<string, unknown>, actor: keyof typeof actors = 'memberA') =>
    (await api(actor, 'post').send(body).expect(201)).body as Record<string, unknown> & { id: string };
  /** Direct insert with explicit timestamps (list tests need controlled order). */
  const seed = (name: string, extra: Record<string, unknown> = {}) =>
    prisma.company.create({ data: { workspaceId: W, name, ...extra } });
  const softDelete = (id: string) => prisma.company.update({ where: { id }, data: { deletedAt: new Date() } });

  describe('S1 create', () => {
    it('AC1.1 minimum: 201, full view, one row in W', async () => {
      const res = await api('memberA', 'post').send({ name: 'Acme' }).expect(201);
      expect(Object.keys(res.body).sort()).toEqual(KEYS);
      expect(res.body).toMatchObject({ name: 'Acme', website: null, industry: null, phone: null, notes: null, deletedAt: null });
      expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(res.body.createdAt).toBe(res.body.updatedAt);
      expect(Math.abs(Date.now() - Date.parse(res.body.createdAt))).toBeLessThan(10_000);
      const rows = await prisma.company.findMany({ where: { workspaceId: W } });
      expect(rows.map((r) => r.id)).toEqual([res.body.id]);
    });

    it('AC1.2 all fields verbatim; AC1.4 trimmed; notes keep line breaks', async () => {
      const body = {
        name: 'Acme',
        website: 'https://acme.test/about',
        industry: 'Software',
        phone: '+380 (44) 123-45-67 ext. 2',
        notes: 'Рядок 1\nРядок 2',
      };
      const res = await api('adminA', 'post').send(body).expect(201);
      expect(res.body).toMatchObject(body);
      const trimmed = await api('adminA', 'post')
        .send({ name: '  Acme Sales \t', website: ' https://a.test ', industry: ' IT ', phone: ' 1 ', notes: '\nx  y\n' })
        .expect(201);
      expect(trimmed.body).toMatchObject({ name: 'Acme Sales', website: 'https://a.test', industry: 'IT', phone: '1', notes: 'x  y' });
    });

    it.each(['memberA', 'adminA', 'ownerA'] as const)('AC1.3 %s creates', async (actor) => {
      await api(actor, 'post').send({ name: `By ${actor}` }).expect(201);
    });

    it('AC1.5 name bounds in code points; invalid creates nothing', async () => {
      for (const name of ['', '   ', '\t\n', '\u3000', 'A'.repeat(201), '😀'.repeat(201)]) {
        const res = await api('memberA', 'post').send({ name }).expect(400);
        expect(messages(res)).toMatch(/name/);
      }
      await api('memberA', 'post').send({ name: 'A'.repeat(200) }).expect(201);
      await api('memberA', 'post').send({ name: '😀'.repeat(200) }).expect(201);
      expect(await prisma.company.count({ where: { workspaceId: W } })).toBe(2);
    });

    it('AC1.6 missing / mistyped name and a non-JSON body name `name`', async () => {
      for (const body of [{}, { name: null }, { name: 123 }, { name: ['a'] }, { name: {} }]) {
        expect(messages(await api('memberA', 'post').send(body).expect(400))).toMatch(/name/);
      }
      expect(messages(await api('memberA', 'post').set('Content-Type', 'application/json').send('not json').expect(400))).toBeTruthy();
      expect(messages(await api('memberA', 'post').expect(400))).toMatch(/name/);
      expect(await prisma.company.count({ where: { workspaceId: W } })).toBe(0);
    });

    it('AC1.7 control and invisible characters in the name', async () => {
      for (const name of ['a\u0000b', 'a\nb', 'a\rb', 'a\tb', 'a\u200Bb', 'a\u202Eb', 'a\u2060b', 'a\u00ADb', 'a\u200Eb', 'a\u2066b']) {
        const res = await api('memberA', 'post').send({ name }).expect(400);
        expect(messages(res)).toMatch(/name/);
      }
      expect(await prisma.company.count({ where: { workspaceId: W } })).toBe(0);
    });

    it('AC1.8 ZWJ and ZWNJ are allowed', async () => {
      for (const name of ['👩\u200D💻 Studio', 'می\u200Cخواهم']) {
        expect((await api('memberA', 'post').send({ name }).expect(201)).body.name).toBe(name);
      }
    });

    it('AC1.9 unicode and hostile text are stored verbatim', async () => {
      for (const name of ['Ательє «Київ» — 北京 🚀', '<script>alert(1)</script>', "'; DROP TABLE companies;--"]) {
        const res = await api('memberA', 'post').send({ name, notes: name }).expect(201);
        expect(res.body.name).toBe(name);
        const row = await prisma.company.findUniqueOrThrow({ where: { id: res.body.id } });
        expect([row.name, row.notes]).toEqual([name, name]);
      }
    });

    it('AC1.10 duplicate names (also by case) are allowed, in the same and in another workspace', async () => {
      const a = await create({ name: 'Acme' });
      const b = await create({ name: 'Acme' });
      const c = await create({ name: 'acme' });
      expect(new Set([a.id, b.id, c.id]).size).toBe(3);
      await api('ownerB', 'post', '', fx.B.id).send({ name: 'Acme' }).expect(201);
    });

    it('AC1.11 valid websites are returned verbatim', async () => {
      for (const website of [
        'https://acme.test',
        'http://acme.test/path?q=1#h',
        'HTTPS://Acme.test',
        'http://localhost:3000',
        'https://xn--80ak6aa92e.com',
        'https://acme.test/' + 'a'.repeat(2048 - 18),
      ]) {
        expect((await api('memberA', 'post').send({ name: 'A', website }).expect(201)).body.website).toBe(website);
      }
    });

    it('AC1.12 invalid websites: 400 naming website, nothing created', async () => {
      const invalid = ['', '   ', 'acme.test', 'www.acme.test', 'ftp://acme.test', 'javascript:alert(1)', 'data:text/html,x',
        'mailto:a@acme.test', '//acme.test', 'http:acme.test', 'https://', 'https://user:pass@acme.test', 'https://acme .test',
        'https://acme.test/\u0000', 'https://evil.test\\@good.test', 'https://a.test/"><script>', 'https://acme.test/' + 'a'.repeat(2049), 123, ['x'], {}];
      for (const website of invalid) {
        const res = await api('memberA', 'post').send({ name: 'A', website }).expect(400);
        expect(messages(res), JSON.stringify(website)).toMatch(/website/);
      }
      expect(await prisma.company.count({ where: { workspaceId: W } })).toBe(0);
    });

    it('AC1.13-1.15 industry / phone / notes limits and characters', async () => {
      for (const [field, max] of [['industry', 100], ['phone', 50], ['notes', 5000]] as const) {
        await api('memberA', 'post').send({ name: 'A', [field]: 'x'.repeat(max) }).expect(201);
        for (const v of ['x'.repeat(max + 1), '', '   ', 'a\u0000b', 'a\u200Bb', 5]) {
          expect(messages(await api('memberA', 'post').send({ name: 'A', [field]: v }).expect(400)), `${field} ${String(v).slice(0, 8)}`).toMatch(new RegExp(field));
        }
      }
      expect((await api('memberA', 'post').send({ name: 'A', notes: 'a\r\nb\tc <b>x</b>' }).expect(201)).body.notes).toBe('a\r\nb\tc <b>x</b>');
      await api('memberA', 'post').send({ name: 'A', notes: 'a\u0007b' }).expect(400);
      expect((await api('memberA', 'post').send({ name: 'A', phone: 'abc' }).expect(201)).body.phone).toBe('abc');
    });

    it('AC1.16 null optionals; AC1.17 several errors at once', async () => {
      const res = await api('memberA', 'post').send({ name: 'A', website: null, industry: null, phone: null, notes: null }).expect(201);
      expect(res.body).toMatchObject({ website: null, industry: null, phone: null, notes: null });
      const bad = await api('memberA', 'post').send({ name: '', website: 'x' }).expect(400);
      expect(messages(bad)).toMatch(/name/);
      expect(messages(bad)).toMatch(/website/);
    });

    it('AC1.22 a body over 100 KB is a 413', async () => {
      const res = await api('memberA', 'post').send({ name: 'A', notes: 'x'.repeat(200_000) }).expect(413);
      expect(res.body.statusCode).toBe(413);
      expect(await prisma.company.count({ where: { workspaceId: W } })).toBe(0);
    });
  });

  describe('S2 get', () => {
    it('AC2.1 AC2.2 AC2.6 any role reads the exact view; upper-case id works; reading changes nothing', async () => {
      const c = await create({ name: 'Acme', industry: 'IT' });
      const before = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
      for (const actor of ['memberA', 'adminA', 'ownerA'] as const) {
        const res = await api(actor, 'get', `/${c.id}`).expect(200);
        expect(Object.keys(res.body).sort()).toEqual(KEYS);
        expect(res.body).toEqual(c);
      }
      expect((await api('memberA', 'get', `/${c.id.toUpperCase()}`).expect(200)).body.id).toBe(c.id);
      expect(await prisma.company.findUniqueOrThrow({ where: { id: c.id } })).toEqual(before);
    });

    it('AC2.3 AC2.4 unknown and malformed ids give the same 404', async () => {
      const unknown = await api('memberA', 'get', `/${randomUUID()}`).expect(404);
      const { path: _p, timestamp: _t, requestId: _r__t, ...expected } = unknown.body;
      expect(expected).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Company not found' });
      for (const id of ['abc', '123', encodeURIComponent("'; DROP TABLE companies;--"), `${randomUUID()}x`, 'null']) {
        const res = await api('memberA', 'get', `/${id}`).expect(404);
        const { path: _p2, timestamp: _t2, requestId: _r__t2, ...rest } = res.body;
        expect(rest).toEqual(expected);
      }
    });
  });

  describe('S3 update', () => {
    const base = { name: 'Old', website: 'https://a.test', industry: 'IT', phone: '1', notes: 'n' };

    it('AC3.1 changes only the given field; updatedAt moves forward; createdAt stays', async () => {
      const c = await create(base);
      await sleep(5);
      const res = await api('memberA', 'patch', `/${c.id}`).send({ name: '  New  ' }).expect(200);
      expect(res.body).toMatchObject({ ...base, name: 'New', id: c.id, createdAt: c.createdAt, deletedAt: null });
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse(c.updatedAt as string));
      const row = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
      expect(row.name).toBe('New');
      expect(row.updatedAt.toISOString()).toBe(res.body.updatedAt);
    });

    it('AC3.2 AC3.4 several fields; absent keys are untouched', async () => {
      const c = await create(base);
      const res = await api('memberA', 'patch', `/${c.id}`).send({ industry: 'Retail', phone: '+1' }).expect(200);
      expect(res.body).toMatchObject({ ...base, industry: 'Retail', phone: '+1' });
      const n = await api('memberA', 'patch', `/${c.id}`).send({ notes: 'x' }).expect(200);
      expect(n.body).toMatchObject({ website: base.website, industry: 'Retail', phone: '+1', notes: 'x' });
    });

    it('AC3.3 null clears the optionals, not the name', async () => {
      const c = await create(base);
      const res = await api('memberA', 'patch', `/${c.id}`).send({ website: null, industry: null, phone: null, notes: null }).expect(200);
      expect(res.body).toMatchObject({ name: 'Old', website: null, industry: null, phone: null, notes: null });
    });

    it('AC3.5 AC3.6 AC3.7 invalid bodies are 400 and change nothing (updatedAt too)', async () => {
      const c = await create(base);
      const before = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
      for (const body of [{ name: null }, { name: '' }, { name: '   ' }]) {
        expect(messages(await api('memberA', 'patch', `/${c.id}`).send(body).expect(400))).toMatch(/name/);
      }
      for (const body of [{}, { workspaceId: fx.B.id }, { id: randomUUID() }, { deletedAt: null }, { foo: 1 }]) {
        expect(messages(await api('memberA', 'patch', `/${c.id}`).send(body).expect(400))).toBe(
          'body: must contain at least one of: name, website, industry, phone, notes',
        );
      }
      await api('memberA', 'patch', `/${c.id}`).expect(400);
      await api('memberA', 'patch', `/${c.id}`).set('Content-Type', 'application/json').send('nope').expect(400);
      const multi = await api('memberA', 'patch', `/${c.id}`)
        .send({ name: 'A'.repeat(201), website: 'acme.test', industry: 'x'.repeat(101), phone: 'x'.repeat(51), notes: 'x'.repeat(5001) })
        .expect(400);
      for (const f of ['name', 'website', 'industry', 'phone', 'notes']) expect(messages(multi)).toMatch(new RegExp(f));
      await api('memberA', 'patch', `/${c.id}`).send({ name: 'Ok', website: 'x' }).expect(400);
      expect(await prisma.company.findUniqueOrThrow({ where: { id: c.id } })).toEqual(before);
    });

    it('AC3.8 the same values again: 200 and updatedAt does not go back', async () => {
      const c = await create(base);
      const res = await api('memberA', 'patch', `/${c.id}`).send({ name: 'Old' }).expect(200);
      expect(res.body).toMatchObject(base);
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThanOrEqual(Date.parse(c.updatedAt as string));
    });

    it('AC3.9 id, workspaceId and timestamps in the body are ignored', async () => {
      const c = await create(base);
      const res = await api('memberA', 'patch', `/${c.id}`)
        .send({ name: 'N', id: randomUUID(), workspaceId: fx.B.id, deletedAt: '2000-01-01T00:00:00Z', createdAt: '2000-01-01T00:00:00Z', updatedAt: '2000-01-01T00:00:00Z' })
        .expect(200);
      expect(res.body).toMatchObject({ id: c.id, name: 'N', createdAt: c.createdAt, deletedAt: null });
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.parse('2001-01-01'));
      const row = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
      expect(row.workspaceId).toBe(W);
      expect(row.deletedAt).toBeNull();
      await api('memberA', 'patch', `/${c.id}`).send({ name: 'M', deletedAt: null }).expect(200);
    });

    it('AC3.10 R7 unknown, malformed or deleted id: 404 with a valid body; a UUID id with an invalid body is 400, a malformed id 404 first', async () => {
      const c = await create(base);
      await softDelete(c.id);
      for (const id of [randomUUID(), c.id]) {
        expect(messages(await api('memberA', 'patch', `/${id}`).send({ name: 'x' }).expect(404))).toBe('Company not found');
        await api('memberA', 'patch', `/${id}`).send({}).expect(400);
      }
      for (const id of ['abc', '123']) {
        await api('memberA', 'patch', `/${id}`).send({ name: 'x' }).expect(404);
        expect(messages(await api('memberA', 'patch', `/${id}`).send({}).expect(404))).toBe('Company not found');
      }
      const row = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
      expect(row.name).toBe('Old');
      expect(row.deletedAt).not.toBeNull();
    });

    it.each(['memberA', 'adminA', 'ownerA'] as const)('AC3.11 %s updates', async (actor) => {
      const c = await create({ name: 'X' });
      await api(actor, 'patch', `/${c.id}`).send({ name: 'Y' }).expect(200);
    });
  });

  describe('S4 list', () => {
    it('AC4.1 AC4.2 envelope, defaults, newest first; empty workspace', async () => {
      const empty = await api('memberA', 'get').expect(200);
      expect(empty.body).toEqual({ items: [], total: 0, limit: 20, offset: 0 });
      const base = Date.now() - 100_000;
      await seed('A1', { createdAt: new Date(base) });
      await seed('A2', { createdAt: new Date(base + 1000) });
      await seed('A3', { createdAt: new Date(base + 2000) });
      const res = await api('memberA', 'get').expect(200);
      expect(res.body).toMatchObject({ total: 3, limit: 20, offset: 0 });
      expect(res.body.items.map((i: { name: string }) => i.name)).toEqual(['A3', 'A2', 'A1']);
      for (const item of res.body.items) {
        expect(Object.keys(item).sort()).toEqual(KEYS);
        expect(item.deletedAt).toBeNull();
      }
    });

    it('AC4.3 pagination bounds', async () => {
      for (const q of ['limit=0', 'limit=-1', 'limit=101', 'limit=abc', 'limit=1.5', 'limit=', 'offset=-1', 'offset=1000001', 'offset=abc', 'offset=1.5']) {
        const res = await api('memberA', 'get', `?${q}`).expect(400);
        expect(messages(res)).toMatch(/limit|offset/);
      }
      for (const q of ['limit=1', 'limit=100', 'offset=0', 'offset=1000000']) await api('memberA', 'get', `?${q}`).expect(200);
      expect((await api('memberA', 'get', '?limit=7&offset=3').expect(200)).body).toMatchObject({ limit: 7, offset: 3 });
    });

    it('AC4.4 AC4.5 windows do not overlap and cover everything; offset past the end', async () => {
      for (let i = 0; i < 45; i++) await seed(`C${String(i).padStart(2, '0')}`);
      const seen: string[] = [];
      for (const [offset, count] of [[0, 20], [20, 20], [40, 5]] as const) {
        const res = await api('memberA', 'get', `?sort=name&order=asc&limit=20&offset=${offset}`).expect(200);
        expect(res.body.items).toHaveLength(count);
        expect(res.body.total).toBe(45);
        seen.push(...res.body.items.map((i: { name: string }) => i.name));
      }
      expect(seen).toEqual(Array.from({ length: 45 }, (_, i) => `C${String(i).padStart(2, '0')}`));
      const past = await api('memberA', 'get', '?offset=100').expect(200);
      expect(past.body).toMatchObject({ items: [], total: 45, offset: 100 });
    });

    it('AC4.6 a total order: equal createdAt / equal names do not duplicate or skip across pages', async () => {
      const at = new Date(Date.now() - 60_000);
      for (let i = 0; i < 30; i++) await seed('Same', { createdAt: at });
      for (const sort of ['name', 'createdAt', 'updatedAt']) {
        for (const order of ['asc', 'desc']) {
          const ids: string[] = [];
          for (const offset of [0, 10, 20]) {
            const res = await api('memberA', 'get', `?sort=${sort}&order=${order}&limit=10&offset=${offset}`).expect(200);
            ids.push(...res.body.items.map((i: { id: string }) => i.id));
          }
          expect(new Set(ids).size, `${sort} ${order}`).toBe(30);
          const again: string[] = [];
          for (const offset of [0, 10, 20]) {
            const res = await api('memberA', 'get', `?sort=${sort}&order=${order}&limit=10&offset=${offset}`).expect(200);
            again.push(...res.body.items.map((i: { id: string }) => i.id));
          }
          expect(again).toEqual(ids);
        }
      }
    });

    it('AC4.7 sort and order; sort alone is desc; order alone sorts createdAt', async () => {
      const base = Date.now() - 100_000;
      await seed('b', { createdAt: new Date(base), updatedAt: new Date(base + 2000) });
      await seed('c', { createdAt: new Date(base + 1000), updatedAt: new Date(base + 1000) });
      await seed('a', { createdAt: new Date(base + 2000), updatedAt: new Date(base) });
      const names = async (q: string) => (await api('memberA', 'get', `?${q}`).expect(200)).body.items.map((i: { name: string }) => i.name);
      expect(await names('sort=name&order=asc')).toEqual(['a', 'b', 'c']);
      expect(await names('sort=name&order=desc')).toEqual(['c', 'b', 'a']);
      expect(await names('sort=name')).toEqual(['c', 'b', 'a']);
      expect(await names('sort=createdAt&order=asc')).toEqual(['b', 'c', 'a']);
      expect(await names('order=asc')).toEqual(['b', 'c', 'a']);
      expect(await names('sort=updatedAt&order=asc')).toEqual(['a', 'c', 'b']);
      expect(await names('sort=updatedAt&order=desc')).toEqual(['b', 'c', 'a']);
    });

    it('AC4.8 invalid sort and order, repeated parameters', async () => {
      for (const q of ['sort=notes', 'sort=deletedAt', 'sort=id', 'sort=CreatedAt', 'sort=created_at', 'sort=', 'sort=name,asc', 'sort=name&sort=createdAt']) {
        expect(messages(await api('memberA', 'get', `?${q}`).expect(400))).toMatch(/sort/);
      }
      for (const q of ['order=ASC', 'order=up', 'order=', 'order=asc&order=desc']) {
        expect(messages(await api('memberA', 'get', `?${q}`).expect(400))).toMatch(/order/);
      }
    });

    it('AC4.9 AC4.10 q is a case-insensitive substring of the name only (Cyrillic included)', async () => {
      for (const n of ['Acme Corp', 'ACME Ltd', 'Beta Acme', 'Gamma', 'Компанія Ромашка']) await seed(n, { notes: 'zzznote', industry: 'zzzind' });
      const found = async (q: string) => (await api('memberA', 'get', `?q=${encodeURIComponent(q)}`).expect(200)).body;
      expect((await found('acme')).total).toBe(3);
      expect((await found('ACME')).total).toBe(3);
      expect((await found('ромашка')).items.map((i: { name: string }) => i.name)).toEqual(['Компанія Ромашка']);
      expect((await found('РОМАШКА')).total).toBe(1);
      expect(await found('zzz')).toMatchObject({ items: [], total: 0 });
      for (const q of ['cme', 'Corp', 'e C']) expect((await found(q)).total, q).toBeGreaterThan(0);
      expect((await found('zzznote')).total).toBe(0);
    });

    it('AC4.11 % _ \\ in q are literal', async () => {
      for (const n of ['100% Pure', 'Acme_Corp', 'AcmeXCorp', 'back\\slash', 'Plain']) await seed(n);
      const names = async (q: string) =>
        (await api('memberA', 'get', `?q=${encodeURIComponent(q)}`).expect(200)).body.items.map((i: { name: string }) => i.name).sort();
      expect(await names('%')).toEqual(['100% Pure']);
      expect(await names('_')).toEqual(['Acme_Corp']);
      expect(await names('e_C')).toEqual(['Acme_Corp']);
      expect(await names('\\')).toEqual(['back\\slash']);
      expect(await names('%%')).toEqual([]);
      expect(await names('%ain')).toEqual([]);
    });

    it('AC4.12 AC4.13 q is trimmed, empty is no filter, bounds', async () => {
      await seed('Acme');
      await seed('Other');
      expect((await api('memberA', 'get', '?q=%20acme%20').expect(200)).body.total).toBe(1);
      expect((await api('memberA', 'get', '?q=').expect(200)).body.total).toBe(2);
      expect((await api('memberA', 'get', '?q=%20%20').expect(200)).body.total).toBe(2);
      await api('memberA', 'get', `?q=${'a'.repeat(100)}`).expect(200);
      expect(messages(await api('memberA', 'get', `?q=${'a'.repeat(101)}`).expect(400))).toMatch(/q/);
      await api('memberA', 'get', '?q=a%00b').expect(400);
      await api('memberA', 'get', '?q=a&q=b').expect(400);
    });

    it('AC4.14 AC4.15 industry: exact, case-insensitive (Latin and Cyrillic), no wildcards, bounds', async () => {
      for (const industry of ['Software', 'software', 'SOFTWARE', 'Software dev', 'ПЗ', 'пз', null]) await seed(`c-${industry}`, { industry });
      const total = async (q: string) => (await api('memberA', 'get', `?industry=${encodeURIComponent(q)}`).expect(200)).body.total;
      expect(await total('software')).toBe(3);
      expect(await total('Software')).toBe(3);
      expect(await total('пз')).toBe(2);
      expect(await total('ПЗ')).toBe(2);
      expect(await total('Soft')).toBe(0);
      expect(await total('%')).toBe(0);
      expect(await total('')).toBe(7);
      expect(await total('  ')).toBe(7);
      await api('memberA', 'get', `?industry=${'a'.repeat(100)}`).expect(200);
      expect(messages(await api('memberA', 'get', `?industry=${'a'.repeat(101)}`).expect(400))).toMatch(/industry/);
      await api('memberA', 'get', '?industry=a%00').expect(400);
    });

    it('AC4.16 filters combine with AND; total counts all matches, not the page', async () => {
      for (const [n, industry] of [['Acme 1', 'Software'], ['Acme 2', 'software'], ['Acme 3', 'SOFTWARE'], ['Acme 4', 'Retail'], ['Other', 'Software']] as const) {
        await seed(n, { industry });
      }
      const res = await api('memberA', 'get', '?q=acme&industry=software&sort=name&order=asc&limit=1&offset=1').expect(200);
      expect(res.body.total).toBe(3);
      expect(res.body.items.map((i: { name: string }) => i.name)).toEqual(['Acme 2']);
    });

    it('AC4.17 AC4.24 deleted records are not in the list or total; delete/restore move them between list and trash', async () => {
      for (let i = 0; i < 5; i++) await seed(`Live ${i}`, { industry: 'Same' });
      const gone = [await seed('Gone 1', { industry: 'Same' }), await seed('Gone 2', { industry: 'Same' })];
      for (const g of gone) await softDelete(g.id);
      for (const q of ['', '?deleted=exclude', '?q=Gone', '?industry=Same']) {
        const res = await api('memberA', 'get', q).expect(200);
        expect(res.body.items.every((i: { deletedAt: unknown }) => i.deletedAt === null)).toBe(true);
        expect(res.body.total).toBe(q === '?q=Gone' ? 0 : 5);
      }
      const live = await seed('Live 5');
      await api('adminA', 'delete', `/${live.id}`).expect(204);
      expect((await api('memberA', 'get').expect(200)).body.total).toBe(5);
      expect((await api('adminA', 'get', '?deleted=only').expect(200)).body.items.map((i: { id: string }) => i.id)).toContain(live.id);
      await api('adminA', 'post', `/${live.id}/restore`).expect(200);
      expect((await api('memberA', 'get').expect(200)).body.total).toBe(6);
      expect((await api('adminA', 'get', '?deleted=only').expect(200)).body.items.map((i: { id: string }) => i.id)).not.toContain(live.id);
    });

    it('AC4.18 AC4.19 AC4.20 the trash: admin and owner only, same filters, value checks before the role', async () => {
      for (let i = 0; i < 5; i++) await seed(`Live ${i}`);
      const del = [await seed('Acme Trash', { industry: 'IT' }), await seed('Beta Trash', { industry: 'it' })];
      for (const d of del) await softDelete(d.id);
      for (const actor of ['adminA', 'ownerA'] as const) {
        const res = await api(actor, 'get', '?deleted=only').expect(200);
        expect(res.body.total).toBe(2);
        expect(res.body.items.every((i: { deletedAt: string | null }) => typeof i.deletedAt === 'string')).toBe(true);
      }
      expect((await api('adminA', 'get', '?deleted=only&q=acme').expect(200)).body.total).toBe(1);
      expect((await api('adminA', 'get', '?deleted=only&industry=IT&sort=name&order=asc&limit=1&offset=1').expect(200)).body).toMatchObject({ total: 2, limit: 1, offset: 1 });
      expectForbiddenRole(await api('memberA', 'get', '?deleted=only'));
      await api('memberA', 'get', '?deleted=exclude').expect(200);
      await api('memberA', 'get', '?deleted=only&limit=0').expect(400);
      for (const v of ['all', 'true', 'ONLY', '', '1', 'only&deleted=exclude']) {
        for (const actor of ['memberA', 'adminA'] as const) {
          expect(messages(await api(actor, 'get', `?deleted=${v}`).expect(400)), v).toMatch(/deleted/);
        }
      }
    });

    it('AC4.21 AC4.22 unknown query keys are ignored; listing changes nothing', async () => {
      await seed('Only A');
      await prisma.company.create({ data: { workspaceId: fx.B.id, name: 'Only B' } });
      const before = await prisma.company.findMany({ orderBy: { id: 'asc' } });
      const res = await api('memberA', 'get', `?foo=1&workspaceId=${fx.B.id}`).expect(200);
      expect(res.body.items.map((i: { name: string }) => i.name)).toEqual(['Only A']);
      expect(await prisma.company.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
    });
  });

  describe('S5 delete', () => {
    it('AC5.1 AC5.2 AC5.8 soft delete: 204 without body, row stays, then invisible everywhere', async () => {
      const c = await create({ name: 'Acme', website: 'https://a.test', industry: 'IT', phone: '1', notes: 'n' });
      await sleep(5);
      const total = await prisma.company.count();
      const res = await api('adminA', 'delete', `/${c.id}`).expect(204);
      expect(res.text).toBe('');
      const row = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
      expect(row.deletedAt).not.toBeNull();
      expect(Math.abs(Date.now() - row.deletedAt!.getTime())).toBeLessThan(10_000);
      expect(row).toMatchObject({ name: 'Acme', website: 'https://a.test', industry: 'IT', phone: '1', notes: 'n', workspaceId: W });
      expect(row.updatedAt.getTime()).toBeGreaterThan(Date.parse(c.updatedAt as string));
      expect(await prisma.company.count()).toBe(total);
      await expectDeletedInvisible({
        server, actor: actors.adminA, workspaceId: W, resource: '/companies', id: c.id, searchText: 'Acme',
        notFound: 'Company not found', sorts: ['name', 'createdAt', 'updatedAt'], patchBody: { name: 'x' },
      });
    });

    it('AC5.3 a second delete is 404 and deletedAt does not move', async () => {
      const c = await create({ name: 'Acme' });
      await api('adminA', 'delete', `/${c.id}`).expect(204);
      const first = (await prisma.company.findUniqueOrThrow({ where: { id: c.id } })).deletedAt;
      await sleep(5);
      expect(messages(await api('adminA', 'delete', `/${c.id}`).expect(404))).toBe('Company not found');
      expect((await prisma.company.findUniqueOrThrow({ where: { id: c.id } })).deletedAt).toEqual(first);
    });

    it('AC5.4 a member gets 403 for every id, before the id check; the row is untouched', async () => {
      const c = await create({ name: 'Acme' });
      const before = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
      for (const id of [c.id, randomUUID(), 'abc']) expectForbiddenRole(await api('memberA', 'delete', `/${id}`));
      expect(await prisma.company.findUniqueOrThrow({ where: { id: c.id } })).toEqual(before);
    });

    it('AC5.5 admin and owner both delete', async () => {
      for (const actor of ['adminA', 'ownerA'] as const) {
        const c = await create({ name: actor });
        await api(actor, 'delete', `/${c.id}`).expect(204);
      }
    });

    it('AC5.6 unknown and malformed ids are the same 404', async () => {
      for (const id of [randomUUID(), 'abc', '123']) expect(messages(await api('adminA', 'delete', `/${id}`).expect(404))).toBe('Company not found');
    });

    it('AC5.7 a deleted name can be reused', async () => {
      const c = await create({ name: 'Acme' });
      await api('adminA', 'delete', `/${c.id}`).expect(204);
      await create({ name: 'Acme' });
      expect(await prisma.company.count({ where: { workspaceId: W, name: 'Acme' } })).toBe(2);
    });
  });

  describe('S6 restore', () => {
    it('AC6.1 AC6.2 AC6.9 restore returns every field as before and the cycle repeats', async () => {
      const c = await create({ name: 'Acme', website: 'https://a.test', industry: 'IT', phone: '1', notes: 'n' });
      for (let i = 0; i < 2; i++) {
        await api('adminA', 'delete', `/${c.id}`).expect(204);
        await sleep(3);
        const res = await api('adminA', 'post', `/${c.id}/restore`).expect(200);
        expect(Object.keys(res.body).sort()).toEqual(KEYS);
        expect(res.body).toMatchObject({ id: c.id, name: 'Acme', website: 'https://a.test', industry: 'IT', phone: '1', notes: 'n', createdAt: c.createdAt, deletedAt: null });
        expect(Date.parse(res.body.updatedAt)).toBeGreaterThanOrEqual(Date.parse(c.updatedAt as string));
      }
      await api('memberA', 'get', `/${c.id}`).expect(200);
      expect((await api('memberA', 'get').expect(200)).body.items.map((x: { id: string }) => x.id)).toContain(c.id);
      expect((await api('adminA', 'get', '?deleted=only').expect(200)).body.total).toBe(0);
      await api('memberA', 'patch', `/${c.id}`).send({ name: 'After' }).expect(200);
    });

    it('AC6.3 AC6.4 AC6.5 restore of an active, restored or unknown company is the same 404', async () => {
      const c = await create({ name: 'Acme' });
      const before = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
      expect(messages(await api('adminA', 'post', `/${c.id}/restore`).expect(404))).toBe('Company not found');
      expect(await prisma.company.findUniqueOrThrow({ where: { id: c.id } })).toEqual(before);
      await softDelete(c.id);
      await api('adminA', 'post', `/${c.id}/restore`).expect(200);
      await api('adminA', 'post', `/${c.id}/restore`).expect(404);
      for (const id of [randomUUID(), 'abc', '123']) expect(messages(await api('adminA', 'post', `/${id}/restore`).expect(404))).toBe('Company not found');
    });

    it('AC6.6 a member gets 403 for every id and the company stays deleted', async () => {
      const c = await create({ name: 'Acme' });
      await softDelete(c.id);
      const before = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
      for (const id of [c.id, randomUUID(), 'abc']) expectForbiddenRole(await api('memberA', 'post', `/${id}/restore`));
      expect(await prisma.company.findUniqueOrThrow({ where: { id: c.id } })).toEqual(before);
    });

    it('AC6.7 AC5.7 restoring next to a same-named active company is fine', async () => {
      const old = await create({ name: 'Acme' });
      await softDelete(old.id);
      const fresh = await create({ name: 'Acme' });
      await api('adminA', 'post', `/${old.id}/restore`).expect(200);
      expect(old.id).not.toBe(fresh.id);
      expect((await api('memberA', 'get', '?q=Acme').expect(200)).body.total).toBe(2);
    });

    it('AC6.10 the body of restore is ignored', async () => {
      const c = await create({ name: 'Acme' });
      await softDelete(c.id);
      const res = await api('ownerA', 'post', `/${c.id}/restore`).send({ name: 'Hack', deletedAt: null, workspaceId: fx.B.id }).expect(200);
      expect(res.body.name).toBe('Acme');
      expect((await prisma.company.findUniqueOrThrow({ where: { id: c.id } })).workspaceId).toBe(W);
    });
  });

  describe('S7 contract', () => {
    it('AC7.13 /docs-json lists the six operations with their status codes', async () => {
      const { default: request } = await import('supertest');
      const doc = (await request(server).get('/docs-json').expect(200)).body;
      const base = '/v1/workspaces/{workspaceId}/companies';
      const ops: [string, string, string[]][] = [
        [base, 'get', ['200', '400', '401', '403', '404']],
        [base, 'post', ['201', '400', '401', '403', '404', '413']],
        [`${base}/{companyId}`, 'get', ['200', '401', '404']],
        [`${base}/{companyId}`, 'patch', ['200', '400', '401', '403', '404', '413']],
        [`${base}/{companyId}`, 'delete', ['204', '401', '403', '404']],
        [`${base}/{companyId}/restore`, 'post', ['200', '401', '403', '404']],
      ];
      for (const [path, method, codes] of ops) {
        const op = doc.paths[path]?.[method];
        expect(op, `${method} ${path}`).toBeDefined();
        expect(Object.keys(op.responses), `${method} ${path}`).toEqual(expect.arrayContaining(codes));
      }
    });
  });
});
