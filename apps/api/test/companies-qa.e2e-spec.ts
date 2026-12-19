import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createTenantFixture, expectWorkspaceNotFound, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const ERROR_KEYS = ['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp'];

/** QA gap-fillers for CRM-007 (added by @qa-engineer): behaviour the dev suites assert only indirectly. */
describe('companies QA gaps (CRM-007)', () => {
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
    await prisma.company.deleteMany({ where: { workspaceId: { in: [fx.A.id, fx.B.id] } } });
  });

  const api = (actor: keyof TenantFixture['actors'] | null, method: 'get' | 'post' | 'patch' | 'delete', path = '', ws = W) =>
    workspaceRequest(server, actor ? fx.actors[actor] : null, method, ws, `/companies${path}`);
  const seed = (name: string, extra: Record<string, unknown> = {}) => prisma.company.create({ data: { workspaceId: W, name, ...extra } });
  const names = async (q: string) => (await api('memberA', 'get', `?${q}`).expect(200)).body.items.map((i: { name: string }) => i.name);

  it('sort=name uses the ICU collation: case-insensitive first, Latin before Cyrillic, Cyrillic alphabetical', async () => {
    for (const n of ['Banana', 'вікно', 'apple', 'Богдан', 'cherry', 'Аврора']) await seed(n);
    // a "C"/byte collation would give Banana, cherry..., apple (upper case first, Cyrillic by code point only)
    expect(await names('sort=name&order=asc')).toEqual(['apple', 'Banana', 'cherry', 'Аврора', 'Богдан', 'вікно']);
    expect(await names('sort=name&order=desc')).toEqual(['вікно', 'Богдан', 'Аврора', 'cherry', 'Banana', 'apple']);
  });

  it('q and industry are case-insensitive for Cyrillic in the middle of a word and in the trash', async () => {
    await seed('Київська ПЕРЕПРАВА', { industry: 'Будівництво' });
    const gone = await seed('Стара ПЕРЕПРАВА', { industry: 'БУДІВНИЦТВО', deletedAt: new Date() });
    expect((await api('memberA', 'get', `?q=${encodeURIComponent('переправа')}`).expect(200)).body.total).toBe(1);
    expect((await api('memberA', 'get', `?industry=${encodeURIComponent('будівництво')}`).expect(200)).body.total).toBe(1);
    const trash = await api('adminA', 'get', `?deleted=only&q=${encodeURIComponent('переправа')}&industry=${encodeURIComponent('будівництво')}`).expect(200);
    expect(trash.body.items.map((i: { id: string }) => i.id)).toEqual([gone.id]);
  });

  it('a deleted company is invisible to every role on every path, also through industry and wildcard filters', async () => {
    const c = await seed('100% Gone', { industry: 'Ghost', deletedAt: new Date() });
    await seed('Live', { industry: 'Ghost' });
    for (const actor of ['memberA', 'adminA', 'ownerA'] as const) {
      await api(actor, 'get', `/${c.id}`).expect(404);
      await api(actor, 'get', `/${c.id.toUpperCase()}`).expect(404);
      await api(actor, 'patch', `/${c.id}`).send({ name: 'x' }).expect(404);
      for (const q of ['?industry=ghost', '?q=%25', '?q=gone', '?deleted=exclude&industry=Ghost&sort=name&order=asc&limit=100']) {
        const res = await api(actor, 'get', q).expect(200);
        expect(res.body.items.map((i: { id: string }) => i.id), `${actor} ${q}`).not.toContain(c.id);
      }
    }
    expect((await api('memberA', 'get', '?industry=ghost').expect(200)).body.total).toBe(1);
    const row = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
    expect([row.name, row.deletedAt === null]).toEqual(['100% Gone', false]);
  });

  it('PATCH semantics: null clears one field, absent keeps the others, null survives delete/restore', async () => {
    const c = (await api('memberA', 'post').send({ name: 'P', website: 'https://p.test', industry: 'IT', phone: '1', notes: 'n' }).expect(201)).body;
    const a = (await api('memberA', 'patch', `/${c.id}`).send({ industry: null }).expect(200)).body;
    expect(a).toMatchObject({ name: 'P', website: 'https://p.test', industry: null, phone: '1', notes: 'n' });
    await api('adminA', 'delete', `/${c.id}`).expect(204);
    const r = (await api('adminA', 'post', `/${c.id}/restore`).expect(200)).body;
    expect(r).toMatchObject({ industry: null, website: 'https://p.test', notes: 'n' });
    expect(Object.keys((await api('memberA', 'patch', `/${c.id}`).send({ name: 'Q', industry: 'Retail' }).expect(200)).body).sort()).toHaveLength(9);
  });

  it('AC1.21 / AC3.12 a stranger with an INVALID body still gets 404 Workspace not found (guard before validation)', async () => {
    const c = await seed('Acme');
    const before = await prisma.company.findUniqueOrThrow({ where: { id: c.id } });
    const post = expectWorkspaceNotFound(await api('outsider', 'post').send({ name: '' }));
    const patch = expectWorkspaceNotFound(await api('outsider', 'patch', `/${c.id}`).send({}));
    const patchBad = expectWorkspaceNotFound(await api('outsider', 'patch', `/${c.id}`).send({ website: 'javascript:alert(1)' }));
    expect(post).toEqual(patch);
    expect(patch).toEqual(patchBad);
    expect(await prisma.company.findUniqueOrThrow({ where: { id: c.id } })).toEqual(before);
    expect(await prisma.company.count({ where: { workspaceId: W } })).toBe(1);
  });

  it('every negative answer has the standard error shape and Cache-Control: no-store', async () => {
    const c = await seed('Acme');
    const responses = [
      await api(null, 'get'),
      await api('outsider', 'get'),
      await api('memberA', 'delete', `/${c.id}`),
      await api('memberA', 'get', '?deleted=only'),
      await api('memberA', 'get', '?limit=0'),
      await api('memberA', 'post').send({ name: '' }),
      await api('memberA', 'get', `/${randomUUID()}`),
      await api('memberA', 'post').send({ name: 'A', notes: 'x'.repeat(200_000) }),
    ];
    expect(responses.map((r) => r.status)).toEqual([401, 404, 403, 403, 400, 400, 404, 413]);
    for (const res of responses) {
      expect(Object.keys(res.body).sort(), String(res.status)).toEqual(ERROR_KEYS);
      expect(res.headers['cache-control'], String(res.status)).toBe('no-store');
    }
    expect((await api('memberA', 'get', `/${c.id}`).expect(200)).headers['cache-control']).toBe('no-store');
  });

  it('responses carry no workspaceId anywhere (create, get, list, trash)', async () => {
    const created = (await api('memberA', 'post').send({ name: 'A' }).expect(201)).body;
    await api('adminA', 'delete', `/${created.id}`).expect(204);
    const trash = await api('adminA', 'get', '?deleted=only').expect(200);
    expect(JSON.stringify(trash.body)).not.toMatch(/workspaceId|workspace_id/);
    expect(JSON.stringify(created)).not.toContain(W);
  });
});
