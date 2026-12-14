import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { AuthResult } from '../src/auth/auth.schemas.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { WorkspaceList, WorkspaceView } from '../src/workspaces/workspaces.schemas.js';
import { createTestApp } from './support/app.js';
import { me, register, type Credentials } from './support/auth.js';
import { resetDatabase } from './support/db.js';
import {
  createTenantFixture,
  expectForbiddenRole,
  expectUnauthorized,
  expectWorkspaceNotFound,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const KEYS = ['createdAt', 'id', 'name', 'role'];
const email = (tag: string) => `${tag}-${randomUUID()}@acme.test`;

describe('workspaces (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
  });
  afterAll(async () => {
    await app.close();
  });

  const as = (creds: Pick<Credentials, 'access'>) => `access_token=${creds.access}`;
  const list = (creds: Credentials, query = '') =>
    request(server).get(`/v1/workspaces${query}`).set('Cookie', as(creds));
  const create = (creds: Credentials, body: unknown) =>
    request(server).post('/v1/workspaces').set('Cookie', as(creds)).send(body as object);
  const counts = async () => [
    await prisma.user.count(),
    await prisma.workspace.count(),
    await prisma.membership.count(),
  ];
  const own = async (userId: string, count: number) => {
    for (let i = 0; i < count; i++) {
      await prisma.workspace.create({ data: { name: `W${i}`, memberships: { create: { userId, role: 'owner' } } } });
    }
  };
  /** `owner` creates W through the API; `admin` and `member` are registered and added to it directly (BR14). */
  const withRoles = async () => {
    const owner = await register(server, email('owner'));
    const admin = await register(server, email('admin'));
    const member = await register(server, email('member'));
    const ws = WorkspaceView.parse((await create(owner, { name: 'Old' }).expect(201)).body);
    await prisma.membership.create({ data: { userId: admin.userId, workspaceId: ws.id, role: 'admin' } });
    await prisma.membership.create({ data: { userId: member.userId, workspaceId: ws.id, role: 'member' } });
    return { owner, admin, member, ws };
  };
  const rename = (creds: Credentials, workspaceId: string, body: unknown) =>
    request(server).patch(`/v1/workspaces/${workspaceId}`).set('Cookie', as(creds)).send(body as object);
  const nameInDb = async (id: string) => (await prisma.workspace.findUniqueOrThrow({ where: { id } })).name;

  describe('GET /v1/workspaces', () => {
    it('AC1.1 AC1.9 AC1.10 one personal workspace, exactly four keys, nothing is written', async () => {
      const user = await register(server, email('a'));
      const rows = await prisma.workspace.findMany({ orderBy: { id: 'asc' } });
      const before = [await counts(), rows];
      const res = await list(user).expect(200);
      expect(Object.keys(res.body)).toEqual(['items']);
      expect(res.body.items).toHaveLength(1);
      expect(Object.keys(res.body.items[0]).sort()).toEqual(KEYS);
      expect(res.body.items[0]).toMatchObject({ name: 'Personal workspace', role: 'owner' });
      expect(res.body.items[0].createdAt).toMatch(ISO);
      expect(WorkspaceList.parse(res.body)).toEqual(res.body);
      const meBody = (await me(server, user.access).expect(200)).body as AuthResult;
      expect(res.body.items[0].id).toBe(meBody.workspaces[0]!.id);
      expect([await counts(), await prisma.workspace.findMany({ orderBy: { id: 'asc' } })]).toEqual(before);
    });

    it('AC1.2 AC7.5 several memberships: roles of each workspace, in membership order', async () => {
      const fx = await createTenantFixture(server, prisma);
      try {
        const multi = fx.actors.multi;
        const res = await list(multi).expect(200);
        const rows = await prisma.membership.findMany({
          where: { userId: multi.userId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          include: { workspace: true },
        });
        expect(res.body.items.map((i: { id: string; role: string }) => [i.id, i.role])).toEqual(
          rows.map((r) => [r.workspaceId, r.role]),
        );
        // personal (owner), then A (owner), then B (member): the fixture creates them in this order
        expect(res.body.items.map((i: { role: string }) => i.role)).toEqual(['owner', 'owner', 'member']);
        expect(res.body.items.map((i: { id: string }) => i.id).slice(1)).toEqual([fx.A.id, fx.B.id]);
        // AC7.5: rename A -> 200, B -> 403
        await workspaceRequest(server, multi, 'patch', fx.A.id).send({ name: 'Renamed by multi' }).expect(200);
        expectForbiddenRole(await workspaceRequest(server, multi, 'patch', fx.B.id).send({ name: 'No' }));
      } finally {
        await fx.cleanup();
      }
    });

    it('AC1.4 AC2.16 the list equals me.workspaces; a created workspace shows up in both', async () => {
      const user = await register(server, email('a'));
      const created = WorkspaceView.parse((await create(user, { name: 'Acme Sales' }).expect(201)).body);
      const items = (await list(user).expect(200)).body.items as { id: string; name: string; role: string }[];
      const meBody = (await me(server, user.access).expect(200)).body as AuthResult;
      expect(items.map(({ id, name, role }) => ({ id, name, role }))).toEqual(meBody.workspaces);
      expect(items.at(-1)).toMatchObject({ id: created.id, name: 'Acme Sales', role: 'owner' });
    });

    it('AC1.5 a created workspace is listed; a rename shows the new name', async () => {
      const user = await register(server, email('a'));
      const ws = WorkspaceView.parse((await create(user, { name: 'Before' }).expect(201)).body);
      expect(((await list(user)).body.items as { id: string }[]).map((i) => i.id)).toContain(ws.id);
      await rename(user, ws.id, { name: 'After' }).expect(200);
      const item = ((await list(user)).body.items as { id: string; name: string }[]).find((i) => i.id === ws.id);
      expect(item?.name).toBe('After');
    });

    it('AC1.6 no pagination: limit/offset/page are ignored, all 20 are returned', async () => {
      const user = await register(server, email('a'));
      await own(user.userId, 19);
      const res = await list(user, '?limit=1&offset=5&page=2').expect(200);
      expect(res.body.items).toHaveLength(20);
      expect(Object.keys(res.body)).toEqual(['items']);
    });

    it('AC3.6 the empty selector `/v1/workspaces/` is the list route; PATCH there has no route (404, not 500)', async () => {
      const user = await register(server, email('a'));
      const res = await request(server).get('/v1/workspaces/').set('Cookie', as(user)).expect(200);
      expect(res.body.items).toHaveLength(1);
      const patch = await request(server).patch('/v1/workspaces/').set('Cookie', as(user)).send({ name: 'X' }).expect(404);
      expect(patch.body).toMatchObject({ statusCode: 404, error: 'NOT_FOUND' });
    });

    it('BR16 DELETE on a workspace has no route: 404 for a member and for a stranger alike', async () => {
      const { owner, ws } = await withRoles();
      const stranger = await register(server, email('s'));
      for (const creds of [owner, stranger]) {
        const res = await request(server).delete(`/v1/workspaces/${ws.id}`).set('Cookie', as(creds)).expect(404);
        expect(res.body.message).toMatch(/Cannot DELETE/);
      }
      expect(await prisma.workspace.count({ where: { id: ws.id } })).toBe(1);
    });
  });

  describe('POST /v1/workspaces', () => {
    it('AC2.1 creates the workspace and the owner membership; 201 with a four-key body', async () => {
      const user = await register(server, email('a'));
      const before = await counts();
      const res = await create(user, { name: 'Acme Sales' }).expect(201);
      expect(Object.keys(res.body).sort()).toEqual(KEYS);
      expect(res.body).toMatchObject({ name: 'Acme Sales', role: 'owner' });
      expect(res.body.createdAt).toMatch(ISO);
      expect(WorkspaceView.parse(res.body)).toEqual(res.body);
      const [, workspaces, memberships] = await counts();
      expect([workspaces, memberships]).toEqual([before[1]! + 1, before[2]! + 1]);
      const membership = await prisma.membership.findFirstOrThrow({ where: { workspaceId: res.body.id } });
      expect(membership).toMatchObject({ userId: user.userId, role: 'owner' });
    });

    it('AC2.2 trims the edges only, in the response and in the database', async () => {
      const user = await register(server, email('a'));
      const res = await create(user, { name: '  Acme Sales \t' }).expect(201);
      expect(res.body.name).toBe('Acme Sales');
      expect(await nameInDb(res.body.id)).toBe('Acme Sales');
      expect((await create(user, { name: 'A  B' }).expect(201)).body.name).toBe('A  B');
    });

    it('AC2.3 length limits in code points: 1 and 100 pass, 101 fails with `name` in the message', async () => {
      const user = await register(server, email('a'));
      const before = await counts();
      await create(user, { name: 'A' }).expect(201);
      await create(user, { name: 'x'.repeat(100) }).expect(201);
      await create(user, { name: '😀'.repeat(100) }).expect(201);
      const after201 = await counts();
      for (const name of ['', '   ', '\u00A0\u2003', 'x'.repeat(101), '😀'.repeat(101)]) {
        const res = await create(user, { name }).expect(400);
        expect((res.body.message as string[]).join('|')).toMatch(/^name/);
      }
      expect(await counts()).toEqual(after201);
      expect(after201[1]).toBe(before[1]! + 3);
    });

    it('AC2.4 a missing or wrongly typed name is a 400 naming `name`; nothing is created', async () => {
      const user = await register(server, email('a'));
      const before = await counts();
      const bodies: unknown[] = [{}, { name: null }, { name: 123 }, { name: ['a'] }, { name: {} }];
      for (const body of bodies) {
        const res = await create(user, body).expect(400);
        expect((res.body.message as string[]).join('|')).toMatch(/name/);
      }
      const empty = await request(server).post('/v1/workspaces').set('Cookie', as(user)).expect(400);
      expect((empty.body.message as string[]).join('|')).toMatch(/name/);
      await request(server).post('/v1/workspaces').set('Cookie', as(user)).set('Content-Type', 'application/json').send('{').expect(400);
      await request(server).post('/v1/workspaces').set('Cookie', as(user)).set('Content-Type', 'application/json').send('null').expect(400);
      expect(await counts()).toEqual(before);
    });

    it('AC2.5 control characters inside the name are a 400 (no 500); edge ones are trimmed', async () => {
      const user = await register(server, email('a'));
      const before = await counts();
      for (const name of ['a\nb', 'a\rb', 'a\tb', 'a\u0000b']) {
        const res = await create(user, { name }).expect(400);
        expect((res.body.message as string[]).join('|')).toMatch(/name/);
      }
      expect(await counts()).toEqual(before);
      expect((await create(user, { name: '\n\tEdge\n' }).expect(201)).body.name).toBe('Edge');
    });

    it('security #3 invisible and bidirectional characters inside the name are a 400 on create and on rename', async () => {
      const { owner, ws } = await withRoles();
      const before = await counts();
      for (const name of ['Ac\u200Bme', 'Ac\u200Eme', 'Ac\u200Fme', 'Ac\u061Cme', 'Ac\u00ADme', 'Ac\u2060me', 'Ac\uFEFFme', 'Acme\u202Egnp.exe', 'Ac\u2066me']) {
        const created = await create(owner, { name }).expect(400);
        expect((created.body.message as string[]).join('|')).toMatch(/^name/);
        await rename(owner, ws.id, { name }).expect(400);
      }
      expect(await counts()).toEqual(before);
      expect(await nameInDb(ws.id)).toBe('Old');
    });

    it('BR1 emoji sequences and Persian text with ZWJ/ZWNJ are accepted on create and on rename', async () => {
      const { owner, ws } = await withRoles();
      for (const name of ['👩\u200D💻', '👨\u200D👩\u200D👧', 'می\u200Cخواهم']) {
        expect((await create(owner, { name }).expect(201)).body.name).toBe(name);
        expect((await rename(owner, ws.id, { name }).expect(200)).body.name).toBe(name);
        expect(await nameInDb(ws.id)).toBe(name);
      }
    });

    it('AC2.6 unicode and special characters are stored verbatim', async () => {
      const user = await register(server, email('a'));
      for (const name of ['Ательє «Київ» — 北京 🚀', '<script>alert(1)</script>', "'; DROP TABLE workspaces;--"]) {
        const res = await create(user, { name }).expect(201);
        expect(res.body.name).toBe(name);
        expect(await nameInDb(res.body.id)).toBe(name);
      }
      expect(await prisma.workspace.count()).toBeGreaterThan(0);
    });

    it('AC2.7 duplicate names are allowed, for the same and for another user', async () => {
      const a = await register(server, email('a'));
      const b = await register(server, email('b'));
      const ids = new Set<string>();
      for (const [user, name] of [[a, 'Acme'], [a, 'Acme'], [a, 'acme'], [b, 'Acme']] as const) {
        ids.add((await create(user, { name }).expect(201)).body.id);
      }
      expect(ids.size).toBe(4);
    });

    it('AC2.8 id, workspaceId, role, createdAt, userId in the body are ignored', async () => {
      const a = await register(server, email('a'));
      const b = await register(server, email('b'));
      const wb = (await list(b)).body.items[0].id as string;
      const wbBefore = await prisma.workspace.findUniqueOrThrow({ where: { id: wb } });
      const wbMembers = await prisma.membership.count({ where: { workspaceId: wb } });
      const res = await create(a, {
        name: 'X',
        id: wb,
        workspaceId: wb,
        role: 'member',
        createdAt: '2000-01-01T00:00:00Z',
        userId: b.userId,
      }).expect(201);
      expect(res.body.id).not.toBe(wb);
      expect(res.body.role).toBe('owner');
      expect(new Date(res.body.createdAt).getFullYear()).toBeGreaterThan(2000);
      expect(await prisma.membership.findFirstOrThrow({ where: { workspaceId: res.body.id } })).toMatchObject({ userId: a.userId, role: 'owner' });
      expect(await prisma.workspace.findUniqueOrThrow({ where: { id: wb } })).toEqual(wbBefore);
      expect(await prisma.membership.count({ where: { workspaceId: wb } })).toBe(wbMembers);
    });

    it('AC2.11 the 20th is created and the 21st is a 409 with the limit in the message; nothing is written', async () => {
      const user = await register(server, email('a'));
      await own(user.userId, 18); // 19 owned with the personal one
      await create(user, { name: 'twentieth' }).expect(201);
      const before = await counts();
      const res = await create(user, { name: 'twenty-first' }).expect(409);
      expect(res.body).toMatchObject({
        statusCode: 409,
        error: 'CONFLICT',
        message: 'Workspace limit reached: you can own at most 20 workspaces',
      });
      expect(await counts()).toEqual(before);
      expect((await list(user)).body.items).toHaveLength(20);
    });

    it('AC2.13 admin/member memberships in other workspaces do not count', async () => {
      const user = await register(server, email('a'));
      for (let i = 0; i < 25; i++) {
        await prisma.workspace.create({ data: { name: `X${i}`, memberships: { create: { userId: user.userId, role: i % 2 ? 'admin' : 'member' } } } });
      }
      await create(user, { name: 'ok' }).expect(201);
    });

    it('AC2.14 the limit is per user', async () => {
      const a = await register(server, email('a'));
      const b = await register(server, email('b'));
      await own(a.userId, 19);
      await create(a, { name: 'x' }).expect(409);
      await create(b, { name: 'x' }).expect(201);
    });

    it('AC2.15 five parallel POSTs at 18 owned: two 201, three 409, no 500', async () => {
      const user = await register(server, email('a'));
      await own(user.userId, 17);
      const responses = await Promise.all(Array.from({ length: 5 }, (_, i) => create(user, { name: `race-${i}` })));
      const statuses = responses.map((r) => r.status).sort((x, y) => x - y);
      expect(statuses).toEqual([201, 201, 409, 409, 409]);
      expect(await prisma.membership.count({ where: { userId: user.userId, role: 'owner' } })).toBe(20);
    });

    it('AC2.17 a body over 100 KB is a 413 and creates nothing', async () => {
      const user = await register(server, email('a'));
      const before = await counts();
      await create(user, { name: 'x'.repeat(200_000) }).expect(413);
      expect(await counts()).toEqual(before);
    });

    it('CSRF a cross-origin POST is rejected, an allowed Origin passes', async () => {
      const user = await register(server, email('a'));
      await request(server).post('/v1/workspaces').set('Cookie', as(user)).set('Origin', 'https://evil.test').send({ name: 'X' }).expect(403);
      await request(server).post('/v1/workspaces').set('Cookie', as(user)).set('Origin', 'http://localhost:5173').send({ name: 'X' }).expect(201);
    });
  });

  describe('AC2.12 configurable limit', () => {
    it('MAX_OWNED_WORKSPACES=3: two creates succeed (personal + 2), the third is a 409', async () => {
      const small = await createTestApp({ env: { MAX_OWNED_WORKSPACES: '3' } });
      try {
        const user = await register(small.server, email('a'));
        const post = () =>
          request(small.server).post('/v1/workspaces').set('Cookie', as(user)).send({ name: 'W' });
        await post().expect(201);
        await post().expect(201);
        const res = await post().expect(409);
        expect(res.body.message).toBe('Workspace limit reached: you can own at most 3 workspaces');
      } finally {
        await small.app.close();
      }
    });
  });

  describe('GET /v1/workspaces/:workspaceId', () => {
    let fx: TenantFixture;
    beforeAll(async () => {
      fx = await createTenantFixture(server, prisma);
    });
    afterAll(async () => {
      await fx.cleanup();
    });
    const get = (actor: Actor, id: string) => workspaceRequest(server, actor, 'get', id);

    it('AC3.1 AC3.9 AC3.10 owner view equals the database; four keys; nothing is written', async () => {
      const row = await prisma.workspace.findUniqueOrThrow({ where: { id: fx.A.id } });
      const res = await get(fx.actors.ownerA, fx.A.id).expect(200);
      expect(res.body).toEqual({ id: fx.A.id, name: row.name, role: 'owner', createdAt: row.createdAt.toISOString() });
      expect(Object.keys(res.body).sort()).toEqual(KEYS);
      expect(await prisma.workspace.findUniqueOrThrow({ where: { id: fx.A.id } })).toEqual(row);
    });

    it('AC3.2 admin and member get their own role', async () => {
      expect((await get(fx.actors.adminA, fx.A.id).expect(200)).body.role).toBe('admin');
      expect((await get(fx.actors.memberA, fx.A.id).expect(200)).body.role).toBe('member');
    });

    it('AC3.3 the role depends on the workspace', async () => {
      expect((await get(fx.actors.multi, fx.A.id).expect(200)).body.role).toBe('owner');
      expect((await get(fx.actors.multi, fx.B.id).expect(200)).body.role).toBe('member');
    });

    it('AC3.4 AC3.8 a stranger gets 404 without any data of B; anonymous gets 401', async () => {
      const res = await get(fx.actors.outsider, fx.B.id);
      expectWorkspaceNotFound(res);
      expect(JSON.stringify(res.body)).not.toContain(fx.B.name);
      expectUnauthorized(await workspaceRequest(server, null, 'get', fx.B.id));
    });

    it('NFR Cache-Control: no-store on 200 and on 404', async () => {
      expect((await get(fx.actors.ownerA, fx.A.id).expect(200)).headers['cache-control']).toBe('no-store');
      expect((await get(fx.actors.outsider, fx.A.id).expect(404)).headers['cache-control']).toBe('no-store');
    });
  });

  describe('PATCH /v1/workspaces/:workspaceId', () => {
    it('AC4.1 AC4.12 owner renames; createdAt is unchanged, updated_at grows, list and me show it, roles untouched', async () => {
      const { owner, ws } = await withRoles();
      const before = await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } });
      const memberships = await prisma.membership.findMany({ where: { workspaceId: ws.id }, orderBy: { id: 'asc' } });
      const res = await rename(owner, ws.id, { name: '  New name ' }).expect(200);
      expect(res.body).toEqual({ id: ws.id, name: 'New name', role: 'owner', createdAt: ws.createdAt });
      const after = await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } });
      expect(after.name).toBe('New name');
      expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
      expect((await list(owner)).body.items.find((i: { id: string }) => i.id === ws.id).name).toBe('New name');
      const meBody = (await me(server, owner.access)).body as AuthResult;
      expect(meBody.workspaces.find((w) => w.id === ws.id)?.name).toBe('New name');
      expect(await prisma.membership.findMany({ where: { workspaceId: ws.id }, orderBy: { id: 'asc' } })).toEqual(memberships);
    });

    it('AC4.2 admin renames and sees role admin', async () => {
      const { admin, ws } = await withRoles();
      const res = await rename(admin, ws.id, { name: 'By admin' }).expect(200);
      expect(res.body).toMatchObject({ name: 'By admin', role: 'admin' });
    });

    it('AC4.3 member gets 403 for a valid and for an invalid body; name and updated_at are unchanged', async () => {
      const { member, ws } = await withRoles();
      const before = await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } });
      for (const body of [{ name: 'Hack' }, {}, { name: 123 }]) {
        expectForbiddenRole(await rename(member, ws.id, body));
      }
      expect(await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } })).toEqual(before);
    });

    it('AC4.5 the role is per workspace: owner of W1 is only a member of W2', async () => {
      const { member, ws: w2 } = await withRoles();
      const w1 = WorkspaceView.parse((await create(member, { name: 'Mine' }).expect(201)).body);
      await rename(member, w1.id, { name: 'Mine 2' }).expect(200);
      expectForbiddenRole(await rename(member, w2.id, { name: 'Nope' }));
      expect(await nameInDb(w2.id)).toBe('Old');
    });

    it('AC4.6 an invalid name is a 400 naming `name`; the name does not change', async () => {
      const { owner, ws } = await withRoles();
      const bodies: unknown[] = [{ name: '' }, { name: '   ' }, { name: 'x'.repeat(101) }, { name: 1 }, {}, { name: 'a\u0000b' }, { name: 'a\nb' }];
      for (const body of bodies) {
        const res = await rename(owner, ws.id, body).expect(400);
        expect((res.body.message as string[]).join('|')).toMatch(/name/);
      }
      expect(await nameInDb(ws.id)).toBe('Old');
    });

    it('AC4.7 AC4.8 the same name is fine; a duplicate of another workspace is fine', async () => {
      const owner = await register(server, email('a'));
      const w1 = WorkspaceView.parse((await create(owner, { name: 'Alpha' }).expect(201)).body);
      const w2 = WorkspaceView.parse((await create(owner, { name: 'Beta' }).expect(201)).body);
      await rename(owner, w1.id, { name: 'Alpha' }).expect(200);
      await rename(owner, w2.id, { name: 'Alpha' }).expect(200);
      expect([await nameInDb(w1.id), await nameInDb(w2.id)]).toEqual(['Alpha', 'Alpha']);
    });

    it('AC4.9 AC4.10 only the name of the selected workspace changes; a foreign workspaceId in the body is ignored', async () => {
      const a = await register(server, email('a'));
      const b = await register(server, email('b'));
      const wa = (await list(a)).body.items[0] as { id: string; createdAt: string };
      const wb = (await list(b)).body.items[0] as { id: string };
      const wbBefore = await prisma.workspace.findUniqueOrThrow({ where: { id: wb.id } });
      const roles = await prisma.membership.findMany({ where: { workspaceId: wa.id } });
      const res = await rename(a, wa.id, {
        name: 'Hacked',
        id: randomUUID(),
        workspaceId: wb.id,
        role: 'member',
        createdAt: '2000-01-01T00:00:00Z',
      }).expect(200);
      expect(res.body).toMatchObject({ id: wa.id, name: 'Hacked', role: 'owner', createdAt: wa.createdAt });
      expect(await prisma.workspace.findUniqueOrThrow({ where: { id: wb.id } })).toEqual(wbBefore);
      expect(await prisma.membership.findMany({ where: { workspaceId: wa.id } })).toEqual(roles);
      // and the other way round: selector B (not a member) with workspaceId A in the body -> 404, nothing changes
      const waRow = await prisma.workspace.findUniqueOrThrow({ where: { id: wa.id } });
      expectWorkspaceNotFound(await rename(a, wb.id, { name: 'Hacked', workspaceId: wa.id }));
      expect(await prisma.workspace.findUniqueOrThrow({ where: { id: wa.id } })).toEqual(waRow);
      expect(await prisma.workspace.findUniqueOrThrow({ where: { id: wb.id } })).toEqual(wbBefore);
    });

    it('AC4.14 two parallel renames: both 200 and one whole name wins', async () => {
      const { owner, ws } = await withRoles();
      const [r1, r2] = await Promise.all([rename(owner, ws.id, { name: 'Name A' }), rename(owner, ws.id, { name: 'Name B' })]);
      expect([r1.status, r2.status]).toEqual([200, 200]);
      expect(['Name A', 'Name B']).toContain(await nameInDb(ws.id));
    });

    it('AC4.15 a body over 100 KB is a 413 and the name does not change', async () => {
      const { owner, ws } = await withRoles();
      await rename(owner, ws.id, { name: 'x'.repeat(200_000) }).expect(413);
      expect(await nameInDb(ws.id)).toBe('Old');
    });

    it('CSRF a cross-origin PATCH is a 403 (not the role 403); an allowed Origin passes', async () => {
      const { owner, ws } = await withRoles();
      const res = await request(server)
        .patch(`/v1/workspaces/${ws.id}`)
        .set('Cookie', as(owner))
        .set('Origin', 'https://evil.test')
        .send({ name: 'X' })
        .expect(403);
      expect(res.body.message).not.toBe('Insufficient role');
      expect(await nameInDb(ws.id)).toBe('Old');
      await request(server)
        .patch(`/v1/workspaces/${ws.id}`)
        .set('Cookie', as(owner))
        .set('Origin', 'http://localhost:5173')
        .send({ name: 'X' })
        .expect(200);
    });
  });

  describe('Swagger', () => {
    it('NFR documents both workspace paths, the uuid path parameter and the cookie scheme', async () => {
      const doc = (await request(server).get('/docs-json').expect(200)).body;
      expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(['/v1/workspaces', '/v1/workspaces/{workspaceId}']));
      const one = doc.paths['/v1/workspaces/{workspaceId}'];
      expect(Object.keys(one).sort()).toEqual(['get', 'patch']);
      for (const op of [one.get, one.patch]) {
        expect(op.parameters).toEqual(
          expect.arrayContaining([expect.objectContaining({ name: 'workspaceId', in: 'path', required: true, schema: expect.objectContaining({ format: 'uuid' }) })]),
        );
        expect(op.security).toEqual(expect.arrayContaining([{ access_token: [] }]));
      }
      expect(Object.keys(doc.paths['/v1/workspaces']).sort()).toEqual(['get', 'post']);
      expect(doc.paths['/v1/workspaces'].post.responses).toHaveProperty('409');
      expect(one.patch.responses).toEqual(expect.objectContaining({ 200: expect.anything(), 400: expect.anything(), 403: expect.anything(), 404: expect.anything() }));
    });
  });
  describe('default pipeline (CRM-037, ADR 0009)', () => {
    const SALES = [
      ['Lead', 'open', 0], ['Qualified', 'open', 1], ['Proposal', 'open', 2], ['Negotiation', 'open', 3], ['Won', 'won', 4], ['Lost', 'lost', 5],
    ];
    const pipelines = (creds: Credentials, ws: string) =>
      request(server).get(`/v1/workspaces/${ws}/pipelines`).set('Cookie', as(creds));
    const stagesOf = (p: { stages: { name: string; type: string; position: number }[] }) => p.stages.map((s) => [s.name, s.type, s.position]);

    it('AC10.1 AC10.7 a created workspace has exactly one "Sales" with the six stages; the response is unchanged', async () => {
      const user = await register(server, email('a'));
      const res = await create(user, { name: 'Acme' }).expect(201);
      expect(Object.keys(res.body).sort()).toEqual(KEYS);
      const got = (await pipelines(user, res.body.id).expect(200)).body;
      expect(got.items).toHaveLength(1);
      expect(got.items[0]).toMatchObject({ name: 'Sales', deletedAt: null });
      expect(stagesOf(got.items[0])).toEqual(SALES);
      // the pipeline limit counts it: nine more fit
      for (let i = 0; i < 9; i++) {
        await request(server).post(`/v1/workspaces/${res.body.id}/pipelines`).set('Cookie', as(user)).send({ name: `P${i}` }).expect(201);
      }
      await request(server).post(`/v1/workspaces/${res.body.id}/pipelines`).set('Cookie', as(user)).send({ name: 'P9' }).expect(409);
    });

    it('AC10.2 the personal workspace of a registered user has the same "Sales"', async () => {
      const user = await register(server, email('b'));
      const ws = (await me(server, user.access).expect(200)).body.workspaces[0].id;
      const got = (await pipelines(user, ws).expect(200)).body;
      expect(got.items.map((p: { name: string }) => p.name)).toEqual(['Sales']);
      expect(stagesOf(got.items[0])).toEqual(SALES);
    });

    it('AC10.4 a refused create (limit) leaves no workspace, pipeline or stage behind', async () => {
      const user = await register(server, email('c'));
      await own(user.userId, 19); // + the personal one = 20 owned
      const before = [await prisma.workspace.count(), await prisma.pipeline.count(), await prisma.stage.count()];
      await create(user, { name: 'Over the limit' }).expect(409);
      expect([await prisma.workspace.count(), await prisma.pipeline.count(), await prisma.stage.count()]).toEqual(before);
    });
  });
});
