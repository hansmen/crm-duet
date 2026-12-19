import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase, sleep } from './support/db.js';
import { expectDeletedInvisible } from './support/soft-delete.js';
import { MALFORMED_IDS, createTenantFixture, expectForbiddenRole, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const KEYS = ['company', 'companyId', 'createdAt', 'deletedAt', 'email', 'firstName', 'id', 'jobTitle', 'lastName', 'notes', 'phone', 'updatedAt'];
const messages = (res: { body: { message: unknown } }) => [res.body.message].flat().join('|');
type View = Record<string, any> & { id: string };

/** Contacts of the CRM-036 spec: CRUD, list, soft delete, restore, trash, company link (isolation is in contacts-isolation). */
describe('contacts (CRM-036)', () => {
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
    await prisma.contact.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } });
    await prisma.company.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } });
  });

  const api = (actor: keyof typeof actors | null, method: 'get' | 'post' | 'patch' | 'delete', path = '', ws = W) =>
    workspaceRequest(server, actor ? actors[actor] : null, method, ws, `/contacts${path}`);
  const create = async (body: Record<string, unknown>, actor: keyof typeof actors = 'memberA') =>
    (await api(actor, 'post').send(body).expect(201)).body as View;
  const seed = (firstName: string, extra: Record<string, unknown> = {}) =>
    prisma.contact.create({ data: { workspaceId: W, firstName, ...extra } });
  const company = (name: string, extra: Record<string, unknown> = {}, workspaceId = W) =>
    prisma.company.create({ data: { workspaceId, name, ...extra } });
  const softDelete = (id: string) => prisma.contact.update({ where: { id }, data: { deletedAt: new Date() } });
  const count = (where: Record<string, unknown> = {}) => prisma.contact.count({ where: { workspaceId: W, ...where } });
  const ids = (res: { body: { items: { id: string }[] } }) => res.body.items.map((i) => i.id);
  const companyApi = (actor: keyof typeof actors, method: 'get' | 'post' | 'patch' | 'delete', path = '') =>
    workspaceRequest(server, actors[actor], method, W, `/companies${path}`);

  describe('S1 create', () => {
    it('AC1.1 minimum: 201, exact view keys, one row in W', async () => {
      const res = await api('memberA', 'post').send({ firstName: 'Олена' }).expect(201);
      expect(Object.keys(res.body).sort()).toEqual(KEYS);
      expect(res.body).toMatchObject({ firstName: 'Олена', lastName: null, email: null, phone: null, jobTitle: null, notes: null, companyId: null, company: null, deletedAt: null });
      expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(res.body.createdAt).toBe(res.body.updatedAt);
      expect(Math.abs(Date.now() - Date.parse(res.body.createdAt))).toBeLessThan(10_000);
      expect((await prisma.contact.findMany({ where: { workspaceId: W } })).map((r) => r.id)).toEqual([res.body.id]);
    });

    it('AC1.2 AC1.23 all fields with a company; email normalized; upper-case companyId canonicalized', async () => {
      const c = await company('Acme');
      const res = await api('adminA', 'post')
        .send({ firstName: 'Олена', lastName: 'Коваль', email: 'Olena.Koval+crm@Acme.TEST', phone: '+380 (44) 123-45-67 ext. 2', jobTitle: 'CTO', notes: 'Рядок 1\nРядок 2', companyId: c.id.toUpperCase() })
        .expect(201);
      expect(res.body).toMatchObject({
        firstName: 'Олена', lastName: 'Коваль', email: 'olena.koval+crm@acme.test', phone: '+380 (44) 123-45-67 ext. 2',
        jobTitle: 'CTO', notes: 'Рядок 1\nРядок 2', companyId: c.id, company: { id: c.id, name: 'Acme' },
      });
      const row = await prisma.contact.findUniqueOrThrow({ where: { id: res.body.id } });
      expect([row.workspaceId, row.companyId, row.email]).toEqual([W, c.id, 'olena.koval+crm@acme.test']);
    });

    it.each(['memberA', 'adminA', 'ownerA'] as const)('AC1.3 %s creates', async (actor) => {
      await api(actor, 'post').send({ firstName: `By ${actor}` }).expect(201);
    });

    it('AC1.4 trims every field and keeps inner whitespace', async () => {
      const res = await create({ firstName: '  Anna  Maria \t', lastName: ' Коваль\n', jobTitle: ' J ', phone: ' 1 ', notes: '\nx  y\n', email: '  A@B.test  ' });
      expect(res).toMatchObject({ firstName: 'Anna  Maria', lastName: 'Коваль', jobTitle: 'J', phone: '1', notes: 'x  y', email: 'a@b.test' });
    });

    it('AC1.5 firstName bounds in code points; invalid creates nothing', async () => {
      for (const firstName of ['', '   ', '\t\n', '\u3000', '\u00A0', 'A'.repeat(101), '😀'.repeat(101)]) {
        expect(messages(await api('memberA', 'post').send({ firstName }).expect(400))).toMatch(/firstName/);
      }
      await create({ firstName: 'A' });
      await create({ firstName: 'A'.repeat(100) });
      await create({ firstName: '😀'.repeat(100) });
      expect(await count()).toBe(3);
    });

    it('AC1.6 missing / mistyped firstName and a non-JSON body name `firstName`', async () => {
      for (const body of [{}, { firstName: null }, { firstName: 123 }, { firstName: ['a'] }, { firstName: {} }, { lastName: 'Коваль' }]) {
        expect(messages(await api('memberA', 'post').send(body).expect(400))).toMatch(/firstName/);
      }
      expect(messages(await api('memberA', 'post').set('Content-Type', 'application/json').send('not json').expect(400))).toBeTruthy();
      expect(messages(await api('memberA', 'post').expect(400))).toMatch(/firstName/);
      expect(await count()).toBe(0);
    });

    it('AC1.7 control and invisible characters in firstName, lastName and jobTitle', async () => {
      for (const field of ['firstName', 'lastName', 'jobTitle']) {
        for (const v of ['a\u0000b', 'a\nb', 'a\rb', 'a\tb', 'a\u200Bb', 'a\u202Eb', 'a\u2060b', 'a\u00ADb', 'a\u200Eb', 'a\u2066b', 'a\uFEFFb']) {
          expect(messages(await api('memberA', 'post').send({ firstName: 'A', [field]: v }).expect(400))).toMatch(new RegExp(field));
        }
      }
      expect(await count()).toBe(0);
    });

    it('AC1.8 AC1.9 ZWJ/ZWNJ and hostile unicode text are stored verbatim', async () => {
      for (const firstName of ['می\u200Cخواهم', 'Ґалина', 'Zoë', '李', '<script>alert(1)</script>', "'; DROP TABLE contacts;--"]) {
        const res = await create({ firstName, lastName: '👩\u200D💻' });
        expect([res.firstName, res.lastName]).toEqual([firstName, '👩\u200D💻']);
        const row = await prisma.contact.findUniqueOrThrow({ where: { id: res.id } });
        expect([row.firstName, row.lastName]).toEqual([firstName, '👩\u200D💻']);
      }
    });

    it('AC1.10 lastName bounds and null', async () => {
      await create({ firstName: 'A', lastName: 'A'.repeat(100) });
      expect((await create({ firstName: 'A', lastName: null })).lastName).toBeNull();
      for (const lastName of ['A'.repeat(101), '', '   ', 123, []]) {
        expect(messages(await api('memberA', 'post').send({ firstName: 'A', lastName }).expect(400))).toMatch(/lastName/);
      }
    });

    it('AC1.11 duplicate names are allowed', async () => {
      const a = await create({ firstName: 'Олена', lastName: 'Коваль' });
      const b = await create({ firstName: 'Олена', lastName: 'Коваль', email: 'o@b.test' });
      expect(a.id).not.toBe(b.id);
    });

    it('AC1.12 AC1.14 valid emails are normalized; no email is no conflict, any number of times', async () => {
      const longLocal = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(56)}.test`;
      expect(longLocal).toHaveLength(254);
      for (const [email, out] of [['a@b.test', 'a@b.test'], ['  John.Doe+crm@ACME.test  ', 'john.doe+crm@acme.test'], ['a@b.co', 'a@b.co'], [longLocal, longLocal]]) {
        const res = await api('memberA', 'post').send({ firstName: 'A', email }).expect(201);
        expect(res.body.email).toBe(out);
      }
      for (const body of [{ firstName: 'A', email: null }, { firstName: 'A' }, { firstName: 'A' }]) expect((await create(body)).email).toBeNull();
    });

    it('AC1.13 invalid emails are a 400 naming email', async () => {
      // ÉLODIE@Example.TEST: the shared Email validator (BR2, as in registration) is ASCII-only, a deviation from the AC1.12 example
      for (const email of ['ÉLODIE@Example.TEST', '', '   ', 'acme.test', 'a@', '@b.test', 'a b@c.test', 'a@b', 'a@b.test\u0000', 'a@b.test, c@d.test', `${'a'.repeat(250)}@b.test`, 'a'.repeat(321), 123, ['a@b.test'], {}]) {
        expect(messages(await api('memberA', 'post').send({ firstName: 'A', email }).expect(400)), JSON.stringify(email).slice(0, 40)).toMatch(/email/);
      }
      expect(await count()).toBe(0);
    });

    it('AC1.15 AC1.16 AC1.17 a taken email is a 409 (any case/padding); free after delete; free in another workspace', async () => {
      const x = await create({ firstName: 'X', email: 'a@b.test' });
      for (const email of ['a@b.test', 'A@B.TEST', '  a@B.test ']) {
        const res = await api('memberA', 'post').send({ firstName: 'Y', email }).expect(409);
        expect(res.body).toMatchObject({ statusCode: 409, error: 'CONFLICT', message: 'Contact with this email already exists' });
        expect(JSON.stringify(res.body)).not.toContain(x.id);
      }
      expect(await count()).toBe(1);
      await api('ownerB', 'post', '', fx.B.id).send({ firstName: 'B', email: 'a@b.test' }).expect(201);
      await api('adminA', 'delete', `/${x.id}`).expect(204);
      await create({ firstName: 'Y', email: 'a@b.test' });
      expect(await count()).toBe(2);
    });

    it('AC1.18 AC1.19 phone and jobTitle bounds', async () => {
      for (const phone of ['+380441234567', '(044) 123-45-67', 'ext. 5 / ddi 12', 'abc', '1'.repeat(50)]) await create({ firstName: 'A', phone });
      for (const [field, bad] of [['phone', 51], ['jobTitle', 101]] as const) {
        for (const v of ['x'.repeat(bad), '', '   ', 5, 'a\u0000b']) {
          expect(messages(await api('memberA', 'post').send({ firstName: 'A', [field]: v }).expect(400))).toMatch(new RegExp(field));
        }
      }
    });

    it('AC1.20 notes: 5000 ok, 5001 not, line breaks kept, controls refused', async () => {
      await create({ firstName: 'A', notes: 'n'.repeat(5000) });
      expect((await create({ firstName: 'A', notes: 'a\r\nb\tc <b>x</b>' })).notes).toBe('a\r\nb\tc <b>x</b>');
      for (const notes of ['n'.repeat(5001), '', '   ', 'a\u0000b', 'a\u200Bb', 5]) {
        expect(messages(await api('memberA', 'post').send({ firstName: 'A', notes }).expect(400))).toMatch(/notes/);
      }
    });

    it('AC1.21 null in every optional field', async () => {
      const res = await create({ firstName: 'A', lastName: null, email: null, phone: null, jobTitle: null, notes: null, companyId: null });
      expect(res).toMatchObject({ lastName: null, email: null, phone: null, jobTitle: null, notes: null, companyId: null, company: null });
    });

    it('AC1.22 a malformed companyId is a 400', async () => {
      for (const companyId of ['', 'abc', '123', "'; DROP TABLE companies;--", `${randomUUID()}x`, 123, [randomUUID()], {}]) {
        expect(messages(await api('memberA', 'post').send({ firstName: 'A', companyId }).expect(400))).toMatch(/companyId/);
      }
      expect(await count()).toBe(0);
    });

    it('AC1.24 AC1.26 an unknown, foreign or deleted company is one 404 (before 409); nothing is created', async () => {
      const foreign = await company('B co', {}, fx.B.id);
      const foreignDeleted = await company('B del', { deletedAt: new Date() }, fx.B.id);
      const own = await company('A del', { deletedAt: new Date() });
      await create({ firstName: 'T', email: 'a@b.test' });
      const bodies = [];
      for (const companyId of [randomUUID(), foreign.id, foreignDeleted.id, own.id]) {
        for (const email of [undefined, 'a@b.test']) {
          const res = await api('memberA', 'post').send({ firstName: 'A', companyId, email }).expect(404);
          bodies.push({ ...res.body, path: undefined, timestamp: undefined, requestId: undefined });
        }
      }
      for (const b of bodies) expect(b).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Company not found' });
      expect(await count()).toBe(1);
    });

    it('AC1.25 errors of several fields come together and beat 404/409', async () => {
      const res = await api('memberA', 'post').send({ firstName: '', email: 'x', companyId: 'z' }).expect(400);
      expect(messages(res)).toMatch(/firstName/);
      expect(messages(res)).toMatch(/email/);
      expect(messages(res)).toMatch(/companyId/);
    });

    it('AC1.27 AC1.28 mass assignment: service fields are ignored, workspace comes from the path only', async () => {
      const foreign = await company('Foreign', {}, fx.B.id);
      const forged = randomUUID();
      const res = await api('memberA', 'post', `?workspaceId=${fx.B.id}`)
        .set('X-Workspace-Id', fx.B.id)
        .send({ firstName: 'X', id: forged, workspaceId: fx.B.id, deletedAt: '2000-01-01T00:00:00Z', createdAt: '2000-01-01T00:00:00Z', updatedAt: '2000-01-01T00:00:00Z', company: { id: foreign.id, name: 'Hack' }, role: 'owner', foo: 1 })
        .expect(201);
      expect(res.body.id).not.toBe(forged);
      expect(res.body).toMatchObject({ deletedAt: null, companyId: null, company: null });
      expect(res.body).not.toHaveProperty('workspaceId');
      expect(Date.parse(res.body.createdAt)).toBeGreaterThan(Date.parse('2001-01-01'));
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: res.body.id } })).workspaceId).toBe(W);
      expect(await prisma.contact.count({ where: { workspaceId: fx.B.id } })).toBe(0);
    });

    it('AC1.31 a body over 100 KB is a 413', async () => {
      await api('memberA', 'post').send({ firstName: 'A', notes: 'x'.repeat(200_000) }).expect(413);
      expect(await count()).toBe(0);
    });
  });

  describe('S2 get', () => {
    it('AC2.1 AC2.2 AC2.3 AC2.7 any role reads the exact view; upper-case id works; reading changes nothing', async () => {
      const c = await company('Acme');
      const x = await seed('Олена', { lastName: 'К', email: 'o@b.test', companyId: c.id });
      const y = await seed('Zed');
      const before = await prisma.contact.findMany({ where: { workspaceId: W }, orderBy: { id: 'asc' } });
      for (const actor of ['memberA', 'adminA', 'ownerA'] as const) {
        const res = await api(actor, 'get', `/${x.id.toUpperCase()}`).expect(200);
        expect(Object.keys(res.body).sort()).toEqual(KEYS);
        expect(res.body).toMatchObject({ id: x.id, firstName: 'Олена', email: 'o@b.test', companyId: c.id, company: { id: c.id, name: 'Acme' }, deletedAt: null });
      }
      expect((await api('memberA', 'get', `/${y.id}`).expect(200)).body).toMatchObject({ companyId: null, company: null });
      expect(await prisma.contact.findMany({ where: { workspaceId: W }, orderBy: { id: 'asc' } })).toEqual(before);
    });

    it('AC2.4 AC2.5 AC2.6 unknown, malformed and deleted ids are one and the same 404', async () => {
      const del = await seed('D');
      await softDelete(del.id);
      const bodies = [];
      for (const id of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), del.id]) {
        const res = await api('ownerA', 'get', `/${id}`).expect(404);
        bodies.push({ ...res.body, path: undefined, timestamp: undefined, requestId: undefined });
      }
      for (const b of bodies) expect(b).toEqual({ statusCode: 404, error: 'NOT_FOUND', message: 'Contact not found' });
    });

    it('AC2.10 AC8.7 the company name is read live: a rename shows up at once', async () => {
      const c = await company('Old');
      const x = await seed('X', { companyId: c.id });
      await companyApi('adminA', 'patch', `/${c.id}`).send({ name: 'New' }).expect(200);
      expect((await api('memberA', 'get', `/${x.id}`).expect(200)).body.company).toEqual({ id: c.id, name: 'New' });
      expect((await api('memberA', 'get').expect(200)).body.items[0].company).toEqual({ id: c.id, name: 'New' });
    });
  });

  describe('S3 update', () => {
    const base = async () => {
      const c1 = await company('C1');
      const x = await seed('Old', { lastName: 'L', email: 'x@b.test', phone: '1', jobTitle: 'J', notes: 'n', companyId: c1.id });
      return { c1, x };
    };

    it('AC3.1 AC3.2 AC3.4 partial update changes only the sent fields and updatedAt', async () => {
      const { x, c1 } = await base();
      await sleep(5);
      const res = await api('memberA', 'patch', `/${x.id}`).send({ firstName: '  New  ' }).expect(200);
      expect(res.body).toMatchObject({ firstName: 'New', lastName: 'L', email: 'x@b.test', phone: '1', jobTitle: 'J', notes: 'n', companyId: c1.id, company: { id: c1.id, name: 'C1' } });
      expect(res.body.createdAt).toBe(x.createdAt.toISOString());
      expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(x.updatedAt.getTime());
      const two = await api('adminA', 'patch', `/${x.id}`).send({ jobTitle: 'CEO', phone: '+1' }).expect(200);
      expect(two.body).toMatchObject({ firstName: 'New', jobTitle: 'CEO', phone: '+1', lastName: 'L', notes: 'n' });
    });

    it('AC3.3 null clears the optional fields; firstName and company stay', async () => {
      const { x, c1 } = await base();
      const res = await api('memberA', 'patch', `/${x.id}`).send({ lastName: null, email: null, phone: null, jobTitle: null, notes: null }).expect(200);
      expect(res.body).toMatchObject({ firstName: 'Old', lastName: null, email: null, phone: null, jobTitle: null, notes: null, companyId: c1.id });
      expect(await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).toMatchObject({ lastName: null, email: null, notes: null });
    });

    it('AC3.5 firstName cannot be cleared; nothing changes', async () => {
      const { x } = await base();
      for (const firstName of [null, '', '   ']) expect(messages(await api('memberA', 'patch', `/${x.id}`).send({ firstName }).expect(400))).toMatch(/firstName/);
      expect(await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).toEqual(x);
    });

    it('AC3.6 an empty body or one with only service keys is a 400', async () => {
      const { x } = await base();
      for (const body of [{}, { workspaceId: fx.B.id }, { id: randomUUID() }, { deletedAt: null }, { company: { id: randomUUID() } }, { foo: 1 }]) {
        expect(messages(await api('memberA', 'patch', `/${x.id}`).send(body).expect(400))).toMatch(/at least one of/);
      }
      expect(messages(await api('memberA', 'patch', `/${x.id}`).expect(400))).toMatch(/at least one of/);
      expect(messages(await api('memberA', 'patch', `/${x.id}`).set('Content-Type', 'application/json').send('nope').expect(400))).toBeTruthy();
    });

    it('AC3.7 every violating field is named; the row is untouched', async () => {
      const { x } = await base();
      const res = await api('memberA', 'patch', `/${x.id}`)
        .send({ firstName: 'a'.repeat(101), email: 'a', jobTitle: 'j'.repeat(101), phone: 'p'.repeat(51), notes: 'n'.repeat(5001), lastName: '', companyId: 'abc' })
        .expect(400);
      for (const f of ['firstName', 'email', 'jobTitle', 'phone', 'notes', 'lastName', 'companyId']) expect(messages(res)).toMatch(new RegExp(f));
      expect(await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).toEqual(x);
    });

    it('AC3.8 repeating stored values (own email in another case) is a 200, not a 409', async () => {
      const { x } = await base();
      const res = await api('memberA', 'patch', `/${x.id}`).send({ email: 'X@B.TEST', firstName: 'Old' }).expect(200);
      expect(res.body.email).toBe('x@b.test');
    });

    it('AC3.9 AC3.10 AC3.11 email change; a taken email is a 409 and nothing of the body applies; a deleted one is free', async () => {
      const { x } = await base();
      const y = await seed('Y', { email: 'y@b.test' });
      expect((await api('memberA', 'patch', `/${x.id}`).send({ email: '  New@B.test ' }).expect(200)).body.email).toBe('new@b.test');
      await create({ firstName: 'Z', email: 'x@b.test' }); // the old one is free
      const before = await prisma.contact.findUniqueOrThrow({ where: { id: x.id } });
      const res = await api('memberA', 'patch', `/${x.id}`).send({ email: 'Y@B.test', firstName: 'Changed' }).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, message: 'Contact with this email already exists' });
      expect(await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).toEqual(before);
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: y.id } })).email).toBe('y@b.test');
      await softDelete(y.id);
      await api('memberA', 'patch', `/${x.id}`).send({ email: 'y@b.test' }).expect(200);
      await api('adminA', 'post', `/${y.id}/restore`).expect(409);
    });

    it('AC3.12 AC3.13 re-link to another active company, then unlink', async () => {
      const { x, c1 } = await base();
      const c2 = await company('C2');
      const moved = await api('memberA', 'patch', `/${x.id}`).send({ companyId: c2.id.toUpperCase() }).expect(200);
      expect(moved.body).toMatchObject({ companyId: c2.id, company: { id: c2.id, name: 'C2' }, firstName: 'Old' });
      const unlinked = await api('memberA', 'patch', `/${x.id}`).send({ companyId: null }).expect(200);
      expect(unlinked.body).toMatchObject({ companyId: null, company: null });
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).companyId).toBeNull();
      expect((await prisma.company.findUniqueOrThrow({ where: { id: c1.id } })).deletedAt).toBeNull();
    });

    it('AC3.14 not found: unknown, malformed, deleted, and the contact 404 beats the company 404', async () => {
      const del = await seed('D');
      await softDelete(del.id);
      for (const id of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent), del.id]) {
        const res = await api('memberA', 'patch', `/${id}`).send({ firstName: 'N' }).expect(404);
        expect(res.body.message).toBe('Contact not found');
      }
      expect((await api('memberA', 'patch', `/${randomUUID()}`).send({ companyId: randomUUID() }).expect(404)).body.message).toBe('Contact not found');
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: del.id } })).deletedAt).not.toBeNull();
    });

    it('AC3.15 AC3.17 an inactive company is a 404 and nothing else in the body applies', async () => {
      const { x, c1 } = await base();
      await prisma.company.update({ where: { id: c1.id }, data: { deletedAt: new Date() } });
      const foreign = await company('F', {}, fx.B.id);
      const foreignDel = await company('FD', { deletedAt: new Date() }, fx.B.id);
      const before = await prisma.contact.findUniqueOrThrow({ where: { id: x.id } });
      for (const companyId of [randomUUID(), foreign.id, foreignDel.id, c1.id]) {
        for (const extra of [{}, { firstName: 'Changed' }]) {
          const res = await api('memberA', 'patch', `/${x.id}`).send({ companyId, ...extra }).expect(404);
          expect(res.body.message).toBe('Company not found');
        }
      }
      expect(await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).toEqual(before);
    });

    it('AC3.16 a malformed companyId is a 400', async () => {
      const { x } = await base();
      for (const companyId of ['abc', '', 123, []]) expect(messages(await api('memberA', 'patch', `/${x.id}`).send({ companyId }).expect(400))).toMatch(/companyId/);
    });

    it.each(['memberA', 'adminA', 'ownerA'] as const)('AC3.18 %s may update, re-link and unlink', async (actor) => {
      const { x } = await base();
      const c2 = await company(`C2 ${actor}`);
      await api(actor, 'patch', `/${x.id}`).send({ companyId: c2.id }).expect(200);
      await api(actor, 'patch', `/${x.id}`).send({ companyId: null }).expect(200);
    });

    it('AC3.19 mass assignment on PATCH changes only firstName', async () => {
      const { x, c1 } = await base();
      const res = await api('memberA', 'patch', `/${x.id}?workspaceId=${fx.B.id}`)
        .set('X-Workspace-Id', fx.B.id)
        .send({ firstName: 'N', id: randomUUID(), workspaceId: fx.B.id, deletedAt: '2000-01-01T00:00:00Z', createdAt: '2000-01-01T00:00:00Z', updatedAt: '2000-01-01T00:00:00Z', company: { id: randomUUID() } })
        .expect(200);
      expect(res.body).toMatchObject({ id: x.id, firstName: 'N', companyId: c1.id, deletedAt: null, createdAt: x.createdAt.toISOString() });
      const row = await prisma.contact.findUniqueOrThrow({ where: { id: x.id } });
      expect([row.workspaceId, row.deletedAt]).toEqual([W, null]);
    });

    it('a body over 100 KB is a 413', async () => {
      const { x } = await base();
      await api('memberA', 'patch', `/${x.id}`).send({ notes: 'x'.repeat(200_000) }).expect(413);
    });
  });

  describe('S4 list', () => {
    it('AC4.1 AC4.2 defaults and the empty workspace', async () => {
      expect((await api('memberA', 'get').expect(200)).body).toEqual({ items: [], total: 0, limit: 20, offset: 0 });
      const base = Date.now() - 100_000;
      const a = await seed('A', { createdAt: new Date(base) });
      const b = await seed('B', { createdAt: new Date(base + 1000) });
      const c = await seed('C', { createdAt: new Date(base + 2000) });
      const res = await api('memberA', 'get').expect(200);
      expect(res.body).toMatchObject({ total: 3, limit: 20, offset: 0 });
      expect(ids(res)).toEqual([c.id, b.id, a.id]);
      for (const item of res.body.items) expect(Object.keys(item).sort()).toEqual(KEYS);
    });

    it('AC4.3 pagination bounds', async () => {
      for (const q of ['limit=0', 'limit=-1', 'limit=101', 'limit=abc', 'limit=1.5', 'limit=', 'offset=-1', 'offset=1000001', 'offset=abc', 'offset=1.5']) {
        expect(messages(await api('memberA', 'get', `?${q}`).expect(400))).toMatch(new RegExp(q.split('=')[0]!));
      }
      expect((await api('memberA', 'get', '?limit=1&offset=1000000').expect(200)).body).toMatchObject({ limit: 1, offset: 1000000, items: [] });
      await api('memberA', 'get', '?limit=100&offset=0').expect(200);
    });

    it('AC4.4 AC4.5 windows of 45 contacts do not overlap and cover everything; offset past the end is empty', async () => {
      await prisma.contact.createMany({ data: Array.from({ length: 45 }, (_, i) => ({ workspaceId: W, firstName: `N${i}`, lastName: `L${String(i).padStart(2, '0')}` })) });
      const seen: string[] = [];
      for (const [offset, size] of [[0, 20], [20, 20], [40, 5]] as const) {
        const res = await api('memberA', 'get', `?sort=lastName&order=asc&limit=20&offset=${offset}`).expect(200);
        expect(res.body.items).toHaveLength(size);
        expect(res.body.total).toBe(45);
        seen.push(...ids(res));
      }
      expect(new Set(seen).size).toBe(45);
      expect((await api('memberA', 'get', '?offset=100').expect(200)).body).toMatchObject({ items: [], total: 45, offset: 100 });
    });

    it.each(['createdAt', 'updatedAt', 'firstName', 'lastName', 'email'] as const)('AC4.6 sort=%s over many equal keys pages without gaps or duplicates, in both directions', async (sort) => {
      const same = new Date(Date.now() - 50_000);
      await prisma.contact.createMany({
        data: Array.from({ length: 30 }, (_, i) => ({
          workspaceId: W, firstName: 'Same', lastName: i % 2 ? 'Same' : null, email: i % 3 ? null : `same${i}@b.test`, createdAt: same, updatedAt: same,
        })),
      });
      for (const order of ['asc', 'desc']) {
        const all: string[] = [];
        for (const offset of [0, 7, 14, 21, 28]) all.push(...ids(await api('memberA', 'get', `?sort=${sort}&order=${order}&limit=7&offset=${offset}`).expect(200)));
        expect(new Set(all).size).toBe(30);
        const again: string[] = [];
        for (const offset of [0, 7, 14, 21, 28]) again.push(...ids(await api('memberA', 'get', `?sort=${sort}&order=${order}&limit=7&offset=${offset}`).expect(200)));
        expect(again).toEqual(all);
      }
    });

    it('AC4.7 sort and order; sort alone is desc; order alone is on createdAt', async () => {
      const base = Date.now() - 100_000;
      const a = await seed('Борис', { lastName: 'Бондар', email: 'b@x.test', createdAt: new Date(base), updatedAt: new Date(base + 2000) });
      const b = await seed('Анна', { lastName: 'Мельник', email: 'c@x.test', createdAt: new Date(base + 1000), updatedAt: new Date(base + 1000) });
      const c = await seed('Віктор', { lastName: 'Андрієнко', email: 'a@x.test', createdAt: new Date(base + 2000), updatedAt: new Date(base) });
      const order = async (q: string) => ids(await api('memberA', 'get', `?${q}`).expect(200));
      expect(await order('sort=firstName&order=asc')).toEqual([b.id, a.id, c.id]);
      expect(await order('sort=firstName&order=desc')).toEqual([c.id, a.id, b.id]);
      expect(await order('sort=lastName&order=asc')).toEqual([c.id, a.id, b.id]);
      expect(await order('sort=email&order=asc')).toEqual([c.id, a.id, b.id]);
      expect(await order('sort=createdAt&order=asc')).toEqual([a.id, b.id, c.id]);
      expect(await order('sort=updatedAt&order=asc')).toEqual([c.id, b.id, a.id]);
      expect(await order('sort=lastName')).toEqual([b.id, a.id, c.id]);
      expect(await order('order=asc')).toEqual([a.id, b.id, c.id]);
    });

    it.each(['lastName', 'email'] as const)('AC4.8 %s: NULLs are last in both directions, ordered by id, and page cleanly', async (sort) => {
      const filled = await Promise.all(['b', 'a', 'c'].map((v) => seed(v, { [sort]: sort === 'email' ? `${v}@x.test` : v })));
      const nulls = await Promise.all(Array.from({ length: 5 }, (_, i) => seed(`N${i}`)));
      const nullIds = nulls.map((n) => n.id).sort();
      const asc = ids(await api('memberA', 'get', `?sort=${sort}&order=asc`).expect(200));
      expect(asc.slice(0, 3)).toEqual([filled[1]!.id, filled[0]!.id, filled[2]!.id]);
      expect(asc.slice(3)).toEqual(nullIds);
      const desc = ids(await api('memberA', 'get', `?sort=${sort}&order=desc`).expect(200));
      expect(desc.slice(0, 3)).toEqual([filled[2]!.id, filled[0]!.id, filled[1]!.id]);
      expect(desc.slice(3)).toEqual([...nullIds].reverse());
      const paged = [];
      for (const offset of [0, 3, 6]) paged.push(...ids(await api('memberA', 'get', `?sort=${sort}&order=desc&limit=3&offset=${offset}`).expect(200)));
      expect(paged).toEqual(desc);
    });

    it('AC4.8 firstName with Cyrillic and mixed case sorts by the ICU collation, not by code point', async () => {
      const names = ['іван', 'Олена', 'анна', 'Борис', 'Zed', 'alice', 'Bob'];
      for (const n of names) await seed(n);
      const res = await api('memberA', 'get', '?sort=firstName&order=asc').expect(200);
      expect(res.body.items.map((i: View) => i.firstName)).toEqual(['alice', 'Bob', 'Zed', 'анна', 'Борис', 'іван', 'Олена']);
    });

    it('AC4.9 AC4.23 invalid sort / order / deleted are a 400 naming the parameter', async () => {
      for (const sort of ['notes', 'deletedAt', 'id', 'phone', 'company', 'companyId', 'name', 'FirstName', 'first_name', '', 'firstName,asc']) {
        expect(messages(await api('memberA', 'get', `?sort=${encodeURIComponent(sort)}`).expect(400))).toMatch(/sort/);
      }
      expect(messages(await api('memberA', 'get', '?sort=firstName&sort=createdAt').expect(400))).toMatch(/sort/);
      for (const order of ['ASC', 'up', '']) expect(messages(await api('memberA', 'get', `?order=${order}`).expect(400))).toMatch(/order/);
      for (const deleted of ['all', 'true', 'ONLY', '', '1']) {
        for (const actor of ['memberA', 'ownerA'] as const) expect(messages(await api(actor, 'get', `?deleted=${deleted}`).expect(400))).toMatch(/deleted/);
      }
      expect(messages(await api('memberA', 'get', '?deleted=only&deleted=exclude').expect(400))).toMatch(/deleted/);
    });

    describe('q', () => {
      beforeEach(async () => {
        await seed('Олена', { lastName: 'Коваль', email: 'olena@acme.test', phone: '777', jobTitle: 'Zebra', notes: 'secret' });
        await seed('Anna', { lastName: 'ACME', email: 'anna@x.test' });
        await seed('Іван', { lastName: 'Петренко', email: 'ivan@acme.test' });
        await seed('Zed', { email: 'zed@z.test' });
      });
      const names = async (q: string) =>
        (await api('memberA', 'get', `?sort=firstName&order=asc&q=${encodeURIComponent(q)}`).expect(200)).body.items.map((i: View) => i.firstName) as string[];

      it('AC4.10 matches first name, last name and email, ignoring case (also Cyrillic)', async () => {
        expect(await names('acme')).toEqual(['Anna', 'Іван', 'Олена']);
        expect(await names('ACME')).toEqual(['Anna', 'Іван', 'Олена']);
        expect(await names('ковал')).toEqual(['Олена']);
        expect(await names('КОВАЛЬ')).toEqual(['Олена']);
        expect(await names('олена')).toEqual(['Олена']);
        expect(await names('ІВАН')).toEqual(['Іван']);
      });

      it('AC4.11 matches the full name across the separator; no lastName means only firstName; nothing else is searched', async () => {
        expect(await names('олена ков')).toEqual(['Олена']);
        expect(await names('Олена Коваль')).toEqual(['Олена']);
        expect(await names('а к')).toEqual(['Олена']);
        expect(await names('zed')).toEqual(['Zed']);
        expect(await names('zed ')).toEqual(['Zed']); // trimmed
        expect(await names('zed x')).toEqual([]);
        for (const hidden of ['777', 'zebra', 'secret']) expect(await names(hidden)).toEqual([]);
      });

      it('AC4.12 % _ \\ are literal', async () => {
        await seed('100% Pure');
        await seed('Anna_B');
        await seed('AnnaXB');
        await seed('back\\slash');
        await seed('Plain');
        expect(await names('%')).toEqual(['100% Pure']);
        expect(await names('_')).toEqual(['Anna_B']);
        expect(await names('a_b')).toEqual(['Anna_B']);
        expect(await names('\\')).toEqual(['back\\slash']);
        expect(await names('%%')).toEqual([]);
        expect(await names('%ain')).toEqual([]);
      });

      it('AC4.13 trimmed; empty is no filter', async () => {
        expect(await names(' olena ')).toEqual(['Олена']);
        expect(await names('')).toHaveLength(4);
        expect((await api('memberA', 'get', '?q=%20%20').expect(200)).body.total).toBe(4);
      });

      it('AC4.14 length bound, control characters and repeats are a 400', async () => {
        await api('memberA', 'get', `?q=${'a'.repeat(100)}`).expect(200);
        expect(messages(await api('memberA', 'get', `?q=${'a'.repeat(101)}`).expect(400))).toMatch(/q/);
        expect(messages(await api('memberA', 'get', '?q=a%00b').expect(400))).toMatch(/q/);
        expect(messages(await api('memberA', 'get', '?q=a&q=b').expect(400))).toMatch(/q/);
      });
    });

    it('AC4.15 AC4.16 AC4.17 companyId filter: active companies only; invalid is a 400; foreign/unknown is just empty', async () => {
      const c1 = await company('C1');
      const c2 = await company('C2');
      const foreign = await company('F', {}, fx.B.id);
      const x1 = await seed('X1', { companyId: c1.id });
      const x2 = await seed('X2', { companyId: c1.id });
      await seed('X3', { companyId: c2.id });
      await seed('X4');
      const res = await api('memberA', 'get', `?companyId=${c1.id.toUpperCase()}`).expect(200);
      expect(res.body.total).toBe(2);
      expect(ids(res).sort()).toEqual([x1.id, x2.id].sort());
      for (const i of res.body.items) expect(i.company).toEqual({ id: c1.id, name: 'C1' });
      for (const bad of ['abc', '', '123', "'; DROP TABLE x;--"]) expect(messages(await api('memberA', 'get', `?companyId=${encodeURIComponent(bad)}`).expect(400))).toMatch(/companyId/);
      expect(messages(await api('memberA', 'get', `?companyId=${c1.id}&companyId=${c2.id}`).expect(400))).toMatch(/companyId/);
      for (const other of [randomUUID(), foreign.id]) expect((await api('memberA', 'get', `?companyId=${other}`).expect(200)).body).toMatchObject({ items: [], total: 0 });
      await prisma.company.update({ where: { id: c1.id }, data: { deletedAt: new Date() } });
      expect((await api('memberA', 'get', `?companyId=${c1.id}`).expect(200)).body).toMatchObject({ items: [], total: 0 });
      await prisma.company.update({ where: { id: c1.id }, data: { deletedAt: null } });
      expect((await api('memberA', 'get', `?companyId=${c1.id}`).expect(200)).body.total).toBe(2);
    });

    it('AC4.18 email filter is an exact, normalized match', async () => {
      await seed('E1', { email: 'a@b.test' });
      await seed('E2', { email: 'a@b.test.uk' });
      await seed('E3', { email: 'aa@b.test' });
      await seed('E4');
      for (const q of ['A@B.test', '%20a@b.test%20']) expect((await api('memberA', 'get', `?email=${q}`).expect(200)).body).toMatchObject({ total: 1 });
      for (const q of ['%25', 'b.test', 'nope']) expect((await api('memberA', 'get', `?email=${q}`).expect(200)).body.total).toBe(0);
      for (const q of ['', '%20']) expect((await api('memberA', 'get', `?email=${q}`).expect(200)).body.total).toBe(4);
      expect(messages(await api('memberA', 'get', `?email=${'a'.repeat(321)}`).expect(400))).toMatch(/email/);
      expect(messages(await api('memberA', 'get', '?email=a%00').expect(400))).toMatch(/email/);
      expect(messages(await api('memberA', 'get', '?email=a&email=b').expect(400))).toMatch(/email/);
    });

    it('AC4.19 filters are ANDed and total counts the whole filtered set', async () => {
      const c1 = await company('C1');
      for (const [f, l] of [['A', 'Acme1'], ['B', 'Acme2'], ['C', 'Acme3']]) await seed(f!, { lastName: l, companyId: c1.id });
      await seed('D', { lastName: 'Acme4' });
      const res = await api('memberA', 'get', `?q=acme&companyId=${c1.id}&sort=lastName&order=asc&limit=1&offset=1`).expect(200);
      expect(res.body).toMatchObject({ total: 3, limit: 1, offset: 1 });
      expect(res.body.items.map((i: View) => i.lastName)).toEqual(['Acme2']);
    });

    it('AC4.20 AC4.21 AC4.22 deleted contacts leave the list and filters; the trash is for admin and owner', async () => {
      const c = await company('C');
      const alive = await Promise.all(Array.from({ length: 5 }, (_, i) => seed(`Live${i}`)));
      const d1 = await seed('Gone1', { email: 'gone@x.test', companyId: c.id });
      const d2 = await seed('Gone2');
      await softDelete(d1.id);
      await softDelete(d2.id);
      for (const q of ['', '?deleted=exclude', '?q=gone', '?email=gone@x.test', `?companyId=${c.id}`]) {
        const res = await api('memberA', 'get', q).expect(200);
        expect(ids(res)).not.toContain(d1.id);
        expect(ids(res)).not.toContain(d2.id);
      }
      expect((await api('memberA', 'get').expect(200)).body.total).toBe(alive.length);
      for (const actor of ['adminA', 'ownerA'] as const) {
        const trash = await api(actor, 'get', '?deleted=only').expect(200);
        expect(trash.body.total).toBe(2);
        expect(ids(trash).sort()).toEqual([d1.id, d2.id].sort());
        for (const i of trash.body.items) expect(Date.parse(i.deletedAt)).not.toBeNaN();
      }
      expect(ids(await api('adminA', 'get', '?deleted=only&q=gone1&email=gone@x.test').expect(200))).toEqual([d1.id]);
      expect((await api('adminA', 'get', `?deleted=only&companyId=${c.id}`).expect(200)).body.total).toBe(1);
      expect((await api('adminA', 'get', '?deleted=only&limit=1&offset=1&sort=firstName&order=asc').expect(200)).body).toMatchObject({ total: 2, items: [{ firstName: 'Gone2' }] });
      expectForbiddenRole(await api('memberA', 'get', '?deleted=only'));
      expect(messages(await api('memberA', 'get', '?deleted=only&limit=0').expect(400))).toMatch(/limit/);
    });

    it('AC4.21 the trash shows company for an active company and null for a deleted one', async () => {
      const live = await company('Live');
      const dead = await company('Dead', { deletedAt: new Date() });
      const a = await seed('A', { companyId: live.id, deletedAt: new Date() });
      const b = await seed('B', { companyId: dead.id, deletedAt: new Date() });
      const items = (await api('adminA', 'get', '?deleted=only').expect(200)).body.items as View[];
      expect(items.find((i) => i.id === a.id)!.company).toEqual({ id: live.id, name: 'Live' });
      const bView = items.find((i) => i.id === b.id)!;
      expect([bView.companyId, bView.company]).toEqual([dead.id, null]);
    });

    it('AC4.24 AC4.25 unknown query keys are ignored; listing changes nothing', async () => {
      await seed('A');
      await prisma.contact.create({ data: { workspaceId: fx.B.id, firstName: 'B' } });
      const before = await prisma.contact.findMany({ orderBy: { id: 'asc' } });
      const res = await api('memberA', 'get', `?foo=1&workspaceId=${fx.B.id}`).expect(200);
      expect(res.body.items.map((i: View) => i.firstName)).toEqual(['A']);
      expect(await prisma.contact.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
    });

    it('AC4.26 a page of 100 contacts gets the right company (object or null) for each', async () => {
      const live = await Promise.all(Array.from({ length: 5 }, (_, i) => company(`Live ${i}`)));
      const dead = await Promise.all(Array.from({ length: 5 }, (_, i) => company(`Dead ${i}`, { deletedAt: new Date() })));
      await prisma.contact.createMany({
        data: Array.from({ length: 100 }, (_, i) => ({ workspaceId: W, firstName: `P${i}`, companyId: i % 3 === 0 ? null : i % 3 === 1 ? live[i % 5]!.id : dead[i % 5]!.id })),
      });
      const res = await api('memberA', 'get', '?limit=100').expect(200);
      expect(res.body.items).toHaveLength(100);
      const liveMap = new Map(live.map((c) => [c.id, c.name]));
      for (const i of res.body.items as View[]) {
        if (i.companyId !== null && liveMap.has(i.companyId)) expect(i.company).toEqual({ id: i.companyId, name: liveMap.get(i.companyId) });
        else expect(i.company).toBeNull();
      }
    });
  });

  describe('S5 delete / S6 restore', () => {
    it('AC5.1 AC5.2 AC5.3 AC5.8 AC5.9 soft delete: 204, row stays, invisible everywhere, second delete is 404, company untouched', async () => {
      const c = await company('C');
      const x = await seed('Gone', { email: 'g@x.test', companyId: c.id });
      await sleep(5);
      const res = await api('adminA', 'delete', `/${x.id}`).expect(204);
      expect(res.text).toBe('');
      const row = await prisma.contact.findUniqueOrThrow({ where: { id: x.id } });
      expect(row.deletedAt).not.toBeNull();
      expect(row).toMatchObject({ email: 'g@x.test', companyId: c.id, firstName: 'Gone' });
      expect(row.updatedAt.getTime()).toBeGreaterThan(x.updatedAt.getTime());
      expect(await count()).toBe(1);
      await api('adminA', 'delete', `/${x.id}`).expect(404);
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).deletedAt).toEqual(row.deletedAt);
      expect((await prisma.company.findUniqueOrThrow({ where: { id: c.id } })).deletedAt).toBeNull();
    });

    it('AC7.17 expectDeletedInvisible: a deleted contact is invisible on every path and visible in the trash', async () => {
      const c = await company('C');
      const x = await seed('Unique-Findable-Name', { email: 'f@x.test', companyId: c.id });
      await softDelete(x.id);
      await expectDeletedInvisible({
        server, actor: actors.ownerA, workspaceId: W, resource: '/contacts', id: x.id, searchText: 'Unique-Findable-Name',
        notFound: 'Contact not found', sorts: ['firstName', 'lastName', 'email', 'createdAt', 'updatedAt'], patchBody: { firstName: 'x' },
      });
      for (const q of ['?email=f@x.test', `?companyId=${c.id}`]) expect(ids(await api('ownerA', 'get', q).expect(200))).not.toContain(x.id);
    });

    it('AC5.4 AC5.5 AC6.6 only admin and owner delete and restore; the role check comes before the id check', async () => {
      const x = await seed('X');
      expectForbiddenRole(await api('memberA', 'delete', `/${x.id}`));
      expectForbiddenRole(await api('memberA', 'delete', `/${randomUUID()}`));
      expectForbiddenRole(await api('memberA', 'delete', '/abc'));
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).deletedAt).toBeNull();
      await api('adminA', 'delete', `/${x.id}`).expect(204);
      expectForbiddenRole(await api('memberA', 'post', `/${x.id}/restore`));
      expectForbiddenRole(await api('memberA', 'post', '/abc/restore'));
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).deletedAt).not.toBeNull();
      await api('ownerA', 'post', `/${x.id}/restore`).expect(200);
      await api('ownerA', 'delete', `/${x.id}`).expect(204);
    });

    it('AC5.6 AC6.5 unknown and malformed ids are the same 404 for delete and restore', async () => {
      for (const id of [randomUUID(), ...MALFORMED_IDS.map(encodeURIComponent)]) {
        expect((await api('adminA', 'delete', `/${id}`).expect(404)).body.message).toBe('Contact not found');
        expect((await api('adminA', 'post', `/${id}/restore`).expect(404)).body.message).toBe('Contact not found');
      }
    });

    it('AC5.7 AC6.1 AC6.2 AC6.14 restore brings every field back; delete-restore cycles keep the data', async () => {
      const c = await company('C');
      const x = await seed('X', { lastName: 'Y', email: 'a@b.test', phone: '1', jobTitle: 'J', notes: 'n', companyId: c.id });
      for (let i = 0; i < 2; i++) {
        await api('adminA', 'delete', `/${x.id}`).expect(204);
        await sleep(3);
        const res = await api('adminA', 'post', `/${x.id}/restore`).send().expect(200);
        expect(res.body).toMatchObject({
          id: x.id, firstName: 'X', lastName: 'Y', email: 'a@b.test', phone: '1', jobTitle: 'J', notes: 'n', companyId: c.id,
          company: { id: c.id, name: 'C' }, deletedAt: null, createdAt: x.createdAt.toISOString(),
        });
        expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(x.updatedAt.getTime());
      }
      await api('memberA', 'get', `/${x.id}`).expect(200);
      expect(ids(await api('memberA', 'get', '?email=a@b.test').expect(200))).toEqual([x.id]);
      expect((await api('adminA', 'get', '?deleted=only').expect(200)).body.total).toBe(0);
    });

    it('AC6.3 AC6.4 restoring an active contact is a 404 and changes nothing', async () => {
      const x = await seed('X');
      await api('adminA', 'post', `/${x.id}/restore`).expect(404);
      expect(await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).toEqual(x);
      await softDelete(x.id);
      await api('adminA', 'post', `/${x.id}/restore`).expect(200);
      expect((await api('adminA', 'post', `/${x.id}/restore`).expect(404)).body.message).toBe('Contact not found');
    });

    it('AC6.7 AC6.8 restore into a taken email is a 409 and the contact stays deleted; no email is no conflict', async () => {
      const x = await seed('X', { email: 'a@b.test' });
      await softDelete(x.id);
      const y = await seed('Y', { email: 'A@b.test' });
      const before = await prisma.contact.findUniqueOrThrow({ where: { id: x.id } });
      const res = await api('adminA', 'post', `/${x.id}/restore`).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, message: 'Contact with this email already exists' });
      expect(await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).toEqual(before);
      await softDelete(y.id);
      await api('adminA', 'post', `/${x.id}/restore`).expect(200);
      const n1 = await seed('Same');
      await softDelete(n1.id);
      await seed('Same');
      await api('adminA', 'post', `/${n1.id}/restore`).expect(200);
    });

    it('AC6.9 AC6.10 restore with a deleted company keeps the link hidden; restoring the company shows it again', async () => {
      const c = await company('C');
      const x = await seed('X', { companyId: c.id });
      await companyApi('adminA', 'delete', `/${c.id}`).expect(204);
      expect(ids(await api('memberA', 'get', `?companyId=${c.id}`).expect(200))).toEqual([]);
      await softDelete(x.id);
      const res = await api('adminA', 'post', `/${x.id}/restore`).expect(200);
      expect([res.body.companyId, res.body.company]).toEqual([c.id, null]);
      await companyApi('adminA', 'post', `/${c.id}/restore`).expect(200);
      expect((await api('memberA', 'get', `/${x.id}`).expect(200)).body.company).toEqual({ id: c.id, name: 'C' });
      expect(ids(await api('memberA', 'get', `?companyId=${c.id}`).expect(200))).toEqual([x.id]);
    });

    it('AC6.15 the restore body is ignored', async () => {
      const foreign = await company('F', {}, fx.B.id);
      const x = await seed('X');
      await softDelete(x.id);
      const res = await api('adminA', 'post', `/${x.id}/restore`).send({ firstName: 'Hack', deletedAt: null, workspaceId: fx.B.id, companyId: foreign.id }).expect(200);
      expect(res.body).toMatchObject({ firstName: 'X', companyId: null, company: null });
    });
  });

  describe('S8 company lifecycle', () => {
    it('AC8.1 AC8.2 AC8.5 deleting a company leaves its contacts active and untouched; restoring shows the link again', async () => {
      const c = await company('C');
      const x1 = await seed('X1', { companyId: c.id });
      const x2 = await seed('X2', { companyId: c.id });
      await sleep(5);
      await companyApi('adminA', 'delete', `/${c.id}`).expect(204);
      for (const x of [x1, x2]) {
        expect(await prisma.contact.findUniqueOrThrow({ where: { id: x.id } })).toEqual(x);
        expect((await api('memberA', 'get', `/${x.id}`).expect(200)).body).toMatchObject({ companyId: c.id, company: null, deletedAt: null });
      }
      expect((await api('memberA', 'patch', `/${x1.id}`).send({ firstName: 'N' }).expect(200)).body).toMatchObject({ firstName: 'N', companyId: c.id, company: null });
      await companyApi('adminA', 'post', `/${c.id}/restore`).expect(200);
      expect((await api('memberA', 'get', `/${x1.id}`).expect(200)).body.company).toEqual({ id: c.id, name: 'C' });
    });

    it('AC8.3 AC8.4 a deleted company cannot be linked; a contact of a deleted company can move to an active one', async () => {
      const c = await company('C', { deletedAt: new Date() });
      const c2 = await company('C2');
      await api('memberA', 'post').send({ firstName: 'A', companyId: c.id }).expect(404);
      const x = await seed('X', { companyId: c.id });
      await api('memberA', 'patch', `/${x.id}`).send({ companyId: c.id }).expect(404);
      expect((await api('memberA', 'patch', `/${x.id}`).send({ companyId: c2.id }).expect(200)).body.company).toEqual({ id: c2.id, name: 'C2' });
    });

    it('AC8.6 several contacts, one company; deleting one does not affect the rest', async () => {
      const c = await company('C');
      const xs = await Promise.all(['A', 'B', 'C'].map((n) => seed(n, { companyId: c.id, email: `${n}@x.test` })));
      expect((await api('memberA', 'get', `?companyId=${c.id}`).expect(200)).body.total).toBe(3);
      await api('adminA', 'delete', `/${xs[0]!.id}`).expect(204);
      expect((await api('memberA', 'get', `?companyId=${c.id}`).expect(200)).body.total).toBe(2);
    });

    it('AC8.8 the two resources are independent: ids of one are a 404 in the other, trashes do not mix', async () => {
      const c = await company('C', { deletedAt: new Date() });
      const x = await seed('X', { deletedAt: new Date() });
      expect((await companyApi('adminA', 'get', `/${x.id}`).expect(404)).body.message).toBe('Company not found');
      expect((await api('adminA', 'get', `/${c.id}`).expect(404)).body.message).toBe('Contact not found');
      expect(ids(await companyApi('adminA', 'get', '?deleted=only').expect(200))).toEqual([c.id]);
      expect(ids(await api('adminA', 'get', '?deleted=only').expect(200))).toEqual([x.id]);
    });
  });

  describe('S7 contract', () => {
    it('AC7.16 /docs-json lists the six operations with their status codes (409 on create, patch, restore)', async () => {
      const doc = (await request(server).get('/docs-json').expect(200)).body;
      const base = '/v1/workspaces/{workspaceId}/contacts';
      const ops: [string, string, string[]][] = [
        [base, 'get', ['200', '400', '401', '403', '404']],
        [base, 'post', ['201', '400', '401', '403', '404', '409', '413']],
        [`${base}/{contactId}`, 'get', ['200', '401', '404']],
        [`${base}/{contactId}`, 'patch', ['200', '400', '401', '403', '404', '409', '413']],
        [`${base}/{contactId}`, 'delete', ['204', '401', '403', '404']],
        [`${base}/{contactId}/restore`, 'post', ['200', '401', '403', '404', '409']],
      ];
      for (const [path, method, codes] of ops) {
        const op = doc.paths[path]?.[method];
        expect(op, `${method} ${path}`).toBeDefined();
        expect(Object.keys(op.responses), `${method} ${path}`).toEqual(expect.arrayContaining(codes));
      }
      for (const [path, method] of [[base, 'delete'], [`${base}/{contactId}`, 'post']] as const) expect(doc.paths[path]?.[method]).toBeUndefined();
    });
  });
});
