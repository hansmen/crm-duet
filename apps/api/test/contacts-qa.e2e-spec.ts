import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createTenantFixture, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const ERROR_KEYS = ['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp'];
type View = Record<string, any> & { id: string };

/** QA gap-fillers for CRM-036 (added by @qa-engineer): end-to-end flows through the public API only. */
describe('contacts QA gaps (CRM-036)', () => {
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
    await fx.cleanup();
    await app.close();
  });
  beforeEach(async () => {
    await prisma.contact.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } });
    await prisma.company.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } });
  });

  type Actor = keyof TenantFixture['actors'];
  type Method = 'get' | 'post' | 'patch' | 'delete';
  const api = (actor: Actor | null, method: Method, path = '', ws = W) =>
    workspaceRequest(server, actor ? fx.actors[actor] : null, method, ws, `/contacts${path}`);
  const companies = (actor: Actor, method: Method, path = '', ws = W) =>
    workspaceRequest(server, fx.actors[actor], method, ws, `/companies${path}`);
  const mk = async (body: Record<string, unknown>, actor: Actor = 'memberA', ws = W) =>
    (await api(actor, 'post', '', ws).send(body).expect(201)).body as View;
  const mkCompany = async (name: string) => (await companies('memberA', 'post').send({ name }).expect(201)).body as { id: string; name: string };
  const names = async (q: string) =>
    (await api('memberA', 'get', `?q=${encodeURIComponent(q)}&sort=firstName&order=asc`).expect(200)).body.items.map((i: View) => i.firstName);
  const strip = (body: Record<string, unknown>) => ({ ...body, path: undefined, timestamp: undefined, requestId: undefined });

  it('email uniqueness on restore, API only: any case/padding of the blocker is a 409, the contact stays in the trash, then it is free', async () => {
    const x = await mk({ firstName: 'X', email: 'dup@qa.test' });
    await api('adminA', 'delete', `/${x.id}`).expect(204);
    const y = await mk({ firstName: 'Y', email: '  DUP@qa.TEST ' });
    for (const actor of ['adminA', 'ownerA'] as const) {
      const res = await api(actor, 'post', `/${x.id}/restore`).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, error: 'CONFLICT', message: 'Contact with this email already exists' });
      expect(Object.keys(res.body).sort()).toEqual(ERROR_KEYS);
      expect(JSON.stringify(res.body)).not.toContain(y.id);
    }
    expect((await api('adminA', 'get', '?deleted=only').expect(200)).body.items.map((i: View) => i.id)).toEqual([x.id]);
    expect((await api('memberA', 'get', `?email=dup@qa.test`).expect(200)).body.items.map((i: View) => i.id)).toEqual([y.id]);
    // the blocker changes its email through PATCH: the restore now works, and the reverse is a 409
    await api('memberA', 'patch', `/${y.id}`).send({ email: 'other@qa.test' }).expect(200);
    const restored = (await api('adminA', 'post', `/${x.id}/restore`).expect(200)).body;
    expect([restored.email, restored.deletedAt]).toEqual(['dup@qa.test', null]);
    await api('memberA', 'patch', `/${y.id}`).send({ email: 'DUP@qa.test' }).expect(409);
    // the same email in the other workspace never blocks a restore
    await api('adminA', 'delete', `/${x.id}`).expect(204);
    await mk({ firstName: 'B', email: 'dup@qa.test' }, 'ownerB', fx.B.id);
    await api('adminA', 'post', `/${x.id}/restore`).expect(200);
  });

  it('company: null after the company is deleted (list, get, trash, PATCH of other fields) and the link returns after the company restore', async () => {
    const c = await mkCompany('Acme');
    const k = await mk({ firstName: 'Олена', lastName: 'Коваль', companyId: c.id });
    expect(k.company).toEqual({ id: c.id, name: 'Acme' });
    await companies('adminA', 'delete', `/${c.id}`).expect(204);
    const get = (await api('memberA', 'get', `/${k.id}`).expect(200)).body;
    expect([get.companyId, get.company]).toEqual([c.id, null]);
    const list = (await api('memberA', 'get').expect(200)).body.items[0];
    expect([list.id, list.companyId, list.company]).toEqual([k.id, c.id, null]);
    const patched = (await api('memberA', 'patch', `/${k.id}`).send({ jobTitle: 'CTO' }).expect(200)).body;
    expect([patched.jobTitle, patched.companyId, patched.company]).toEqual(['CTO', c.id, null]);
    await api('adminA', 'delete', `/${k.id}`).expect(204);
    const trash = (await api('adminA', 'get', '?deleted=only').expect(200)).body.items[0];
    expect([trash.companyId, trash.company]).toEqual([c.id, null]);
    await api('adminA', 'post', `/${k.id}/restore`).expect(200);
    await companies('adminA', 'post', `/${c.id}/restore`).expect(200);
    expect((await api('memberA', 'get', `/${k.id}`).expect(200)).body.company).toEqual({ id: c.id, name: 'Acme' });
    expect((await api('memberA', 'get').expect(200)).body.items[0].company).toEqual({ id: c.id, name: 'Acme' });
    expect((await api('memberA', 'get', `?companyId=${c.id}`).expect(200)).body.total).toBe(1);
  });

  it('cross-workspace companyId is the same 404 as an unknown company on create and PATCH, also for a user who belongs to both workspaces', async () => {
    const cB = (await companies('ownerB', 'post', '', fx.B.id).send({ name: 'B-only' }).expect(201)).body as { id: string };
    const own = await mk({ firstName: 'Own' });
    const bodies: Record<string, unknown>[] = [];
    for (const actor of ['memberA', 'multi'] as const) {
      for (const companyId of [cB.id, randomUUID()]) {
        const created = await api(actor, 'post').send({ firstName: 'Z', companyId }).expect(404);
        const patched = await api(actor, 'patch', `/${own.id}`).send({ companyId }).expect(404);
        expect(created.body).toMatchObject({ statusCode: 404, message: 'Company not found' });
        bodies.push(strip(created.body), strip(patched.body));
      }
    }
    for (const b of bodies) expect(b).toEqual(bodies[0]);
    expect((await api('memberA', 'get', `/${own.id}`).expect(200)).body).toMatchObject({ companyId: null, company: null });
    expect(await prisma.contact.count({ where: { workspaceId: W } })).toBe(1);
  });

  it('sort NULLS LAST on lastName and email through the API, with filters and the trash, both directions', async () => {
    const c = await mkCompany('Sort Co');
    const rows: [string, Record<string, unknown>][] = [
      ['Ж1', { lastName: 'Бондар', email: 'b@qa.test' }],
      ['Ж2', {}],
      ['Ж3', { lastName: 'Андрієнко', email: 'a@qa.test' }],
      ['Ж4', {}],
      ['Ж5', { lastName: 'Вовк', email: 'v@qa.test' }],
    ];
    const made: View[] = [];
    for (const [firstName, extra] of rows) made.push(await mk({ firstName, companyId: c.id, ...extra }));
    const filled = (sort: string, order: string, extra = '') =>
      api('memberA', 'get', `?sort=${sort}&order=${order}&companyId=${c.id}${extra}`).expect(200);
    for (const sort of ['lastName', 'email']) {
      const asc = (await filled(sort, 'asc')).body.items.map((i: View) => i[sort]);
      const desc = (await filled(sort, 'desc')).body.items.map((i: View) => i[sort]);
      expect(asc.slice(3), sort).toEqual([null, null]);
      expect(desc.slice(3), sort).toEqual([null, null]);
      expect(asc.slice(0, 3), sort).toEqual(asc.slice(0, 3).sort((p: string, q: string) => p.localeCompare(q, 'uk')));
      expect(desc.slice(0, 3), sort).toEqual(asc.slice(0, 3).reverse());
    }
    expect((await filled('lastName', 'asc')).body.items.slice(0, 3).map((i: View) => i.lastName)).toEqual(['Андрієнко', 'Бондар', 'Вовк']);
    // NULLS LAST also in the trash
    await api('adminA', 'delete', `/${made[1]!.id}`).expect(204);
    await api('adminA', 'delete', `/${made[0]!.id}`).expect(204);
    const trash = (await api('adminA', 'get', '?deleted=only&sort=lastName&order=desc').expect(200)).body.items.map((i: View) => i.lastName);
    expect(trash).toEqual(['Бондар', null]);
  });

  it('q over the full name: trim, mid-name start, double space is no match, lastName only, Cyrillic case, reversed order does not match, still scoped to the workspace', async () => {
    await mk({ firstName: 'Олена', lastName: 'Коваль-Шевченко', email: 'o@qa.test' });
    await mk({ firstName: 'Іван', lastName: 'Мельник' });
    await mk({ firstName: 'Single' });
    await mk({ firstName: 'Олена', lastName: 'Коваль' }, 'ownerB', fx.B.id);
    expect(await names('ОЛЕНА КОВАЛЬ')).toEqual(['Олена']);
    expect(await names('  олена коваль-шев  ')).toEqual(['Олена']); // trimmed
    expect(await names('а коваль-ш')).toEqual(['Олена']);
    expect(await names('олена  коваль')).toEqual([]); // the separator is the single space of `firstName + ' ' + lastName`
    expect(await names('мельник')).toEqual(['Іван']);
    expect(await names('іван мел')).toEqual(['Іван']);
    expect(await names('мельник іван')).toEqual([]);
    expect(await names('single x')).toEqual([]);
    expect(await names('коваль')).toEqual(['Олена']);
    expect((await api('memberA', 'get', `?q=${encodeURIComponent('олена коваль')}`).expect(200)).body.total).toBe(1);
  });

  it('trash and restore roles: member is 403 on the trash, delete and restore for any id; admin and owner pass; anonymous is 401; same 403 body', async () => {
    const k = await mk({ firstName: 'T' });
    await api('adminA', 'delete', `/${k.id}`).expect(204);
    const forbidden = [
      await api('memberA', 'get', '?deleted=only'),
      await api('memberA', 'get', '?deleted=only&companyId=' + randomUUID()),
      await api('memberA', 'post', `/${k.id}/restore`),
      await api('memberA', 'delete', `/${k.id}`),
      await api('memberA', 'post', `/${randomUUID()}/restore`),
    ];
    for (const res of forbidden) {
      expect(res.status).toBe(403);
      expect(Object.keys(res.body).sort()).toEqual(ERROR_KEYS);
      expect(strip(res.body)).toEqual({ ...strip(forbidden[0]!.body) });
    }
    expect((await api(null, 'get', '?deleted=only').expect(401)).body.statusCode).toBe(401);
    expect((await api('ownerA', 'get', '?deleted=only').expect(200)).body.total).toBe(1);
    await api('memberA', 'get', `/${k.id}`).expect(404);
    await api('ownerA', 'post', `/${k.id}/restore`).expect(200);
    expect((await api('memberA', 'get', `/${k.id}`).expect(200)).body.deletedAt).toBeNull();
  });

  it('one 404 for unknown, foreign-workspace, deleted and malformed ids: identical body (modulo path and timestamp) on get, patch, delete, restore', async () => {
    const mine = await mk({ firstName: 'Mine' });
    const theirs = await mk({ firstName: 'Theirs' }, 'ownerB', fx.B.id);
    const gone = await mk({ firstName: 'Gone' });
    await api('adminA', 'delete', `/${gone.id}`).expect(204);
    const ids = [randomUUID(), theirs.id, gone.id, 'not-a-uuid', mine.id.slice(0, -1)];
    const seen: Record<string, unknown>[] = [];
    for (const id of ids) {
      for (const [method, suffix, body] of [
        ['get', '', undefined],
        ['patch', '', { firstName: 'Hack' }],
        ['delete', '', undefined],
        ['post', '/restore', undefined],
      ] as const) {
        const actor: Actor = method === 'delete' || suffix ? 'adminA' : 'memberA';
        const res = body ? await api(actor, method, `/${id}${suffix}`).send(body) : await api(actor, method, `/${id}${suffix}`);
        // a deleted contact is only restorable; restoring it is a legitimate 200 and is checked separately
        if (id === gone.id && suffix) continue;
        expect(res.status, `${method} ${id}${suffix}`).toBe(404);
        expect(Object.keys(res.body).sort()).toEqual(ERROR_KEYS);
        seen.push(strip(res.body));
      }
    }
    for (const b of seen) expect(b).toEqual({ ...seen[0] });
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: theirs.id } })).firstName).toBe('Theirs');
    expect(await prisma.contact.count({ where: { id: mine.id, deletedAt: null, firstName: 'Mine' } })).toBe(1);
  });

  it('no response of the contacts API leaks workspaceId (create, get, list, trash, restore, errors)', async () => {
    const k = await mk({ firstName: 'Leak' });
    await api('adminA', 'delete', `/${k.id}`).expect(204);
    const all = [
      k,
      (await api('adminA', 'get', '?deleted=only').expect(200)).body,
      (await api('adminA', 'post', `/${k.id}/restore`).expect(200)).body,
      (await api('memberA', 'get').expect(200)).body,
    ];
    const notFound = (await api('memberA', 'get', `/${randomUUID()}`).expect(404)).body;
    expect(JSON.stringify(all)).not.toMatch(/workspaceId|workspace_id/);
    expect(JSON.stringify(all)).not.toContain(W);
    expect(JSON.stringify({ ...notFound, path: undefined })).not.toContain(W);
  });
});
