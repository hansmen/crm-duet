import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { AuthResult } from '../src/auth/auth.schemas.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { MemberList, MemberView } from '../src/workspaces/members.schemas.js';
import { createTestApp } from './support/app.js';
import { me } from './support/auth.js';
import { resetDatabase } from './support/db.js';
import {
  MALFORMED_IDS,
  addMember,
  createTenantFixture,
  expectForbiddenRole,
  expectWorkspaceNotFound,
  snapshotMemberships,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const LAST_OWNER = 'A workspace must have at least one owner';
const MEMBER_NOT_FOUND = { statusCode: 404, error: 'NOT_FOUND', message: 'Member not found' };

describe('workspace members (e2e, CRM-032)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
  });
  afterAll(async () => {
    await app.close();
  });

  const list = (actor: Actor | null, workspaceId: string, query = '') => workspaceRequest(server, actor, 'get', workspaceId, `/members${query}`);
  const patch = (actor: Actor | null, workspaceId: string, userId: string) => workspaceRequest(server, actor, 'patch', workspaceId, `/members/${userId}`);
  const remove = (actor: Actor | null, workspaceId: string, userId: string) => workspaceRequest(server, actor, 'delete', workspaceId, `/members/${userId}`);
  const roleOf = async (workspaceId: string, userId: string) =>
    (await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } }))?.role ?? null;
  const owners = (workspaceId: string) => prisma.membership.count({ where: { workspaceId, role: 'owner' } });
  const strip = (body: Record<string, unknown>) => {
    const { path: _p, timestamp: _t, requestId: _r__t, ...rest } = body;
    return rest;
  };

  describe('read-only and denied scenarios (one shared fixture)', () => {
    beforeAll(async () => {
      fx = await createTenantFixture(server, prisma);
      actors = fx.actors;
    });
    afterAll(async () => {
      await fx.cleanup();
    });

    // The fixture grants adminA, memberA, multi their A memberships an hour ago, in this order; ownerA's own
    // membership of A is the newest (created at registration), so it comes last.
    const orderedA = () => [actors.adminA, actors.memberA, actors.multi, actors.ownerA];

    describe('AC1 list', () => {
      it.each(['ownerA', 'adminA', 'memberA'] as const)('AC1.1 %s gets 200 { items, total, limit, offset } ordered by joinedAt', async (name) => {
        const res = await list(actors[name], fx.A.id).expect(200);
        const body = MemberList.parse(res.body);
        expect(body).toMatchObject({ total: 4, limit: 20, offset: 0 });
        expect(body.items.map((i) => i.userId)).toEqual(orderedA().map((a) => a.userId));
        expect(body.items.map((i) => i.role)).toEqual(['admin', 'member', 'owner', 'owner']);
        expect(body.items.map((i) => i.email)).toEqual(orderedA().map((a) => a.email));
        const times = body.items.map((i) => Date.parse(i.joinedAt));
        expect(times).toEqual([...times].sort((a, b) => a - b));
      });

      it('AC1.2 limit and offset window the list; total stays full; an offset past the end is an empty page', async () => {
        const all = MemberList.parse((await list(actors.ownerA, fx.A.id).expect(200)).body).items;
        const page = MemberList.parse((await list(actors.ownerA, fx.A.id, '?limit=2&offset=1').expect(200)).body);
        expect(page.items).toEqual(all.slice(1, 3));
        expect(page).toMatchObject({ total: 4, limit: 2, offset: 1 });
        const past = (await list(actors.ownerA, fx.A.id, '?offset=100').expect(200)).body;
        expect(past).toEqual({ items: [], total: 4, limit: 20, offset: 100 });
        const last = (await list(actors.ownerA, fx.A.id, '?limit=100&offset=3').expect(200)).body;
        expect(last.items).toEqual(all.slice(3));
      });

      it.each(['limit=0', 'limit=101', 'limit=-1', 'limit=1.5', 'limit=abc', 'limit=', 'limit=1&limit=2', 'offset=-1', 'offset=1000001', 'offset=abc'])(
        'AC1.3 ?%s is a 400 naming the field',
        async (query) => {
          const res = await list(actors.ownerA, fx.A.id, `?${query}`).expect(400);
          expect((res.body.message as string[]).join('|')).toMatch(query.startsWith('limit') ? /limit/ : /offset/);
        },
      );

      it('AC1.3 unknown query keys are ignored', async () => {
        const res = await list(actors.ownerA, fx.A.id, `?workspaceId=${fx.B.id}&role=owner&page=2`).expect(200);
        expect(res.body.total).toBe(4);
        expect(res.body.items.map((i: { userId: string }) => i.userId)).toEqual(orderedA().map((a) => a.userId));
      });

      it('AC1.4 an item is exactly { userId, email, role, joinedAt } with an ISO UTC date; no internal fields', async () => {
        const res = await list(actors.memberA, fx.A.id).expect(200);
        for (const item of res.body.items as Record<string, string>[]) {
          expect(Object.keys(item).sort()).toEqual(['email', 'joinedAt', 'role', 'userId']);
          expect(item.joinedAt).toMatch(ISO);
        }
        expect(Object.keys(res.body).sort()).toEqual(['items', 'limit', 'offset', 'total']);
        const text = JSON.stringify(res.body);
        for (const secret of ['passwordHash', 'password', 'workspaceId', 'updatedAt', 'session', 'argon']) expect(text).not.toContain(secret);
      });

      it('AC1.5 the list of A has no ownerB; multi is owner in A and member in B', async () => {
        const a = MemberList.parse((await list(actors.ownerA, fx.A.id).expect(200)).body).items;
        expect(a.map((i) => i.userId)).not.toContain(actors.ownerB.userId);
        expect(a.find((i) => i.userId === actors.multi.userId)?.role).toBe('owner');
        const b = MemberList.parse((await list(actors.ownerB, fx.B.id).expect(200)).body).items;
        expect(b.find((i) => i.userId === actors.multi.userId)?.role).toBe('member');
        expect(b.map((i) => i.userId).sort()).toEqual([actors.ownerB.userId, actors.multi.userId].sort());
      });
    });

    describe('AC2 denied and invalid updates', () => {
      it('AC2.5 the only owner cannot demote self (me and own uuid): 409, nothing changes', async () => {
        const before = await snapshotMemberships(prisma, fx.B.id);
        for (const target of ['me', actors.ownerB.userId]) {
          const res = await patch(actors.ownerB, fx.B.id, target).send({ role: 'admin' }).expect(409);
          expect(res.body).toMatchObject({ statusCode: 409, error: 'CONFLICT', message: LAST_OWNER });
        }
        expect(await snapshotMemberships(prisma, fx.B.id)).toEqual(before);
      });

      it('AC2.7 setting the current role is a 200 no-op (on an extra user, not on a shared actor)', async () => {
        const target = await addMember(prisma, fx.A.id, 'admin');
        const res = await patch(actors.ownerA, fx.A.id, target.userId).send({ role: 'admin' }).expect(200);
        expect(res.body).toMatchObject({ userId: target.userId, role: 'admin' });
      });

      it('AC2.8 admin and member get 403 on PATCH, also with an invalid body and on themselves; rows unchanged', async () => {
        const target = await addMember(prisma, fx.A.id, 'member');
        const before = await snapshotMemberships(prisma, fx.A.id);
        for (const actor of [actors.adminA, actors.memberA]) {
          for (const id of [target.userId, 'me', actor.userId, actors.ownerA.userId]) {
            expectForbiddenRole(await patch(actor, fx.A.id, id).send({ role: 'owner' }));
            expectForbiddenRole(await patch(actor, fx.A.id, id).send({ role: 'nope' }));
            expectForbiddenRole(await patch(actor, fx.A.id, id));
          }
        }
        expect(await snapshotMemberships(prisma, fx.A.id)).toEqual(before);
      });

      it('AC2.9 a missing or wrong role is a 400 naming `role`; unknown keys are ignored', async () => {
        const target = await addMember(prisma, fx.A.id, 'member');
        const before = await snapshotMemberships(prisma, fx.A.id);
        const bodies: unknown[] = [{}, { role: 'OWNER' }, { role: 'guest' }, { role: null }, { role: 1 }, { role: '' }, { userId: target.userId }];
        for (const body of bodies) {
          const res = await patch(actors.ownerA, fx.A.id, target.userId).send(body as object).expect(400);
          expect((res.body.message as string[]).join('|')).toMatch(/role/);
        }
        const empty = await patch(actors.ownerA, fx.A.id, target.userId).expect(400);
        expect((empty.body.message as string[]).join('|')).toMatch(/role/);
        for (const raw of ['{', 'null', '[]']) {
          await patch(actors.ownerA, fx.A.id, target.userId).set('Content-Type', 'application/json').send(raw).expect(400);
        }
        expect(await snapshotMemberships(prisma, fx.A.id)).toEqual(before);
        const ok = await patch(actors.ownerA, fx.A.id, target.userId)
          .send({ role: 'admin', workspaceId: fx.B.id, userId: actors.ownerB.userId })
          .expect(200);
        expect(ok.body).toMatchObject({ userId: target.userId, role: 'admin' });
      });

      it('AC2.10 an unknown user, a non-member, a malformed id and ME are one and the same 404 Member not found', async () => {
        const before = await snapshotMemberships(prisma, fx.A.id);
        const ids = [randomUUID(), actors.ownerB.userId, actors.outsider.userId, ...MALFORMED_IDS, 'ME', 'Me'];
        const bodies: Record<string, unknown>[] = [];
        for (const id of ids) {
          const res = await patch(actors.ownerA, fx.A.id, encodeURIComponent(id)).send({ role: 'admin' }).expect(404);
          expect(strip(res.body)).toEqual(MEMBER_NOT_FOUND);
          bodies.push(strip(res.body));
        }
        // a malformed id wins over an invalid body: 404, not 400 (a well-formed unknown id with a bad body is a 400)
        for (const id of [...MALFORMED_IDS, 'ME', 'Me']) {
          const res = await patch(actors.ownerA, fx.A.id, encodeURIComponent(id)).send({ role: 'nope' }).expect(404);
          expect(strip(res.body)).toEqual(MEMBER_NOT_FOUND);
        }
        await patch(actors.ownerA, fx.A.id, randomUUID()).send({ role: 'nope' }).expect(400);
        expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
        expect(await snapshotMemberships(prisma, fx.A.id)).toEqual(before);
      });

      it('an upper-case user uuid finds the member', async () => {
        const target = await addMember(prisma, fx.A.id, 'member');
        const res = await patch(actors.ownerA, fx.A.id, target.userId.toUpperCase()).send({ role: 'admin' }).expect(200);
        expect(MemberView.parse(res.body)).toMatchObject({ userId: target.userId, email: target.email, role: 'admin' });
        expect(res.body.joinedAt).toMatch(ISO);
      });
    });

    describe('AC3 denied and missing removals', () => {
      it('AC3.3 admin cannot remove an owner or another admin; member cannot remove anyone else; rows unchanged', async () => {
        const otherAdmin = await addMember(prisma, fx.A.id, 'admin');
        const before = await snapshotMemberships(prisma, fx.A.id);
        for (const id of [actors.ownerA.userId, actors.multi.userId, otherAdmin.userId]) expectForbiddenRole(await remove(actors.adminA, fx.A.id, id));
        for (const id of [actors.ownerA.userId, actors.adminA.userId, otherAdmin.userId]) expectForbiddenRole(await remove(actors.memberA, fx.A.id, id));
        expect(await snapshotMemberships(prisma, fx.A.id)).toEqual(before);
      });

      it('AC3.4 an unknown, a foreign and a malformed user id are 404 Member not found', async () => {
        const before = await snapshotMemberships(prisma, fx.A.id);
        for (const id of [randomUUID(), actors.ownerB.userId, actors.outsider.userId, ...MALFORMED_IDS, 'ME']) {
          for (const actor of [actors.ownerA, actors.adminA, actors.memberA]) {
            const res = await remove(actor, fx.A.id, encodeURIComponent(id)).expect(404);
            expect(strip(res.body)).toEqual(MEMBER_NOT_FOUND);
          }
        }
        expect(await snapshotMemberships(prisma, fx.A.id)).toEqual(before);
      });

      it('AC3.4 removing an already removed member is a 404, not a 204', async () => {
        const target = await addMember(prisma, fx.A.id, 'member');
        const first = await remove(actors.ownerA, fx.A.id, target.userId).expect(204);
        expect(first.text).toBe('');
        await remove(actors.ownerA, fx.A.id, target.userId).expect(404);
      });

      it('AC3.2 / AC3.1 admin removes a member, an owner removes an admin (extra users), 204 without a body', async () => {
        const m = await addMember(prisma, fx.A.id, 'member');
        const a = await addMember(prisma, fx.A.id, 'admin');
        const o = await addMember(prisma, fx.A.id, 'owner');
        expect((await remove(actors.adminA, fx.A.id, m.userId).expect(204)).text).toBe('');
        await remove(actors.ownerA, fx.A.id, a.userId).expect(204);
        await remove(actors.ownerA, fx.A.id, o.userId).expect(204);
        expect(await roleOf(fx.A.id, m.userId)).toBeNull();
      });
    });

    describe('AC4.3 the last owner cannot leave', () => {
      it('ownerB, the only owner of B, gets 409 on `me` and on the own uuid; the membership stays', async () => {
        for (const target of ['me', actors.ownerB.userId]) {
          const res = await remove(actors.ownerB, fx.B.id, target).expect(409);
          expect(res.body).toMatchObject({ statusCode: 409, error: 'CONFLICT', message: LAST_OWNER });
        }
        expect(await roleOf(fx.B.id, actors.ownerB.userId)).toBe('owner');
      });

      it('applies to the personal workspace too', async () => {
        const mine = await prisma.membership.findFirstOrThrow({ where: { userId: actors.outsider.userId }, select: { workspaceId: true } });
        await remove(actors.outsider, mine.workspaceId, 'me').expect(409);
        expect(await roleOf(mine.workspaceId, actors.outsider.userId)).toBe('owner');
      });

      it('an owner removing the only other owner is fine, removing oneself last is not', async () => {
        const extra = await addMember(prisma, fx.B.id, 'owner');
        await remove(actors.ownerB, fx.B.id, extra.userId).expect(204);
        await remove(actors.ownerB, fx.B.id, 'me').expect(409);
      });
    });

    it('AC5.3 /docs-json describes the three operations with their responses', async () => {
      const doc = (await request(server).get('/docs-json').expect(200)).body;
      const get = doc.paths['/v1/workspaces/{workspaceId}/members'].get;
      const update = doc.paths['/v1/workspaces/{workspaceId}/members/{userId}'].patch;
      const del = doc.paths['/v1/workspaces/{workspaceId}/members/{userId}'].delete;
      expect(Object.keys(get.responses)).toEqual(expect.arrayContaining(['200', '400', '401', '404']));
      expect(Object.keys(update.responses)).toEqual(expect.arrayContaining(['200', '400', '401', '403', '404', '409']));
      expect(Object.keys(del.responses)).toEqual(expect.arrayContaining(['204', '401', '403', '404', '409']));
      expect(update.parameters.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(['workspaceId', 'userId']));
      const param = (name: string) => get.parameters.find((p: { name: string }) => p.name === name);
      expect(param('limit')).toMatchObject({ in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } });
      expect(param('offset')).toMatchObject({ in: 'query', schema: { type: 'integer', minimum: 0, maximum: 1_000_000, default: 0 } });
      expect(get.parameters.filter((p: { name: string }) => p.name === 'limit')).toHaveLength(1);
    });

    it('a request of a non-member stays a 404 Workspace not found (guard before the pipe)', async () => {
      expectWorkspaceNotFound(await patch(actors.outsider, fx.A.id, 'garbage').send({ role: 'nope' }));
    });
  });

  describe('scenarios that change the actors themselves (a fresh fixture per test)', () => {
    beforeEach(async () => {
      fx = await createTenantFixture(server, prisma);
      actors = fx.actors;
    });
    afterEach(async () => {
      await fx.cleanup();
    });

    it('AC2.1 an owner promotes a member to admin; the new role works from the next request', async () => {
      await workspaceRequest(server, actors.memberA, 'patch', fx.A.id).send({ name: 'Nope' }).expect(403);
      const res = await patch(actors.ownerA, fx.A.id, actors.memberA.userId).send({ role: 'admin' }).expect(200);
      expect(MemberView.parse(res.body)).toEqual({
        userId: actors.memberA.userId,
        email: actors.memberA.email,
        role: 'admin',
        joinedAt: expect.stringMatching(ISO),
      });
      await workspaceRequest(server, actors.memberA, 'patch', fx.A.id).send({ name: 'By new admin' }).expect(200);
    });

    it('AC2.2 an owner promotes an admin to owner: three owners', async () => {
      await patch(actors.ownerA, fx.A.id, actors.adminA.userId).send({ role: 'owner' }).expect(200);
      expect(await owners(fx.A.id)).toBe(3);
    });

    it('AC2.3 an owner demotes another owner', async () => {
      await patch(actors.ownerA, fx.A.id, actors.multi.userId).send({ role: 'member' }).expect(200);
      expect(await roleOf(fx.A.id, actors.multi.userId)).toBe('member');
      expect(await owners(fx.A.id)).toBe(1);
    });

    it.each(['me', 'own uuid'])('AC2.4 with two owners an owner demotes self (%s); later owner actions are 403', async (how) => {
      const target = how === 'me' ? 'me' : actors.ownerA.userId;
      const res = await patch(actors.ownerA, fx.A.id, target).send({ role: 'admin' }).expect(200);
      expect(res.body).toMatchObject({ userId: actors.ownerA.userId, role: 'admin' });
      expectForbiddenRole(await patch(actors.ownerA, fx.A.id, actors.memberA.userId).send({ role: 'admin' }));
    });

    it.each([
      ['memberA', 'memberA'],
      ['adminA', 'adminA'],
      ['multi (an owner, as there are two owners)', 'multi'],
    ] as const)('AC3.1 an owner removes %s: 204, A is gone for them, their session and other workspaces work', async (_label, name) => {
      const victim = actors[name];
      expect((await remove(actors.ownerA, fx.A.id, victim.userId).expect(204)).text).toBe('');
      expect(await roleOf(fx.A.id, victim.userId)).toBeNull();
      expectWorkspaceNotFound(await workspaceRequest(server, victim, 'get', fx.A.id));
      expectWorkspaceNotFound(await list(victim, fx.A.id));
      const workspaces = (await request(server).get('/v1/workspaces').set('Cookie', victim.cookie).expect(200)).body.items as { id: string }[];
      expect(workspaces.length).toBeGreaterThanOrEqual(1);
      expect(workspaces.map((w) => w.id)).not.toContain(fx.A.id);
      const profile = (await me(server, victim.access).expect(200)).body as AuthResult;
      expect(profile.workspaces.map((w) => w.id)).not.toContain(fx.A.id);
    });

    it('AC3.2 an admin removes a member', async () => {
      await remove(actors.adminA, fx.A.id, actors.memberA.userId).expect(204);
      expect(await roleOf(fx.A.id, actors.memberA.userId)).toBeNull();
    });

    it.each(['me', 'own uuid'])('AC4.1 a member and an admin leave through %s; A disappears for them', async (how) => {
      for (const actor of [actors.memberA, actors.adminA]) {
        await remove(actor, fx.A.id, how === 'me' ? 'me' : actor.userId).expect(204);
        expectWorkspaceNotFound(await workspaceRequest(server, actor, 'get', fx.A.id));
        const items = (await request(server).get('/v1/workspaces').set('Cookie', actor.cookie).expect(200)).body.items as { id: string }[];
        expect(items.map((w) => w.id)).not.toContain(fx.A.id);
        const profile = (await me(server, actor.access).expect(200)).body as AuthResult;
        expect(profile.workspaces.map((w) => w.id)).not.toContain(fx.A.id);
      }
    });

    it('AC4.2 an owner leaves when another owner remains', async () => {
      await remove(actors.ownerA, fx.A.id, 'me').expect(204);
      expect(await owners(fx.A.id)).toBe(1);
      expectWorkspaceNotFound(await list(actors.ownerA, fx.A.id));
    });

    it('a member can leave all workspaces and still create a new one', async () => {
      const mine = await prisma.membership.findMany({ where: { userId: actors.memberA.userId, role: 'owner' }, select: { workspaceId: true } });
      for (const m of mine) await prisma.membership.deleteMany({ where: { workspaceId: m.workspaceId, userId: actors.memberA.userId } });
      await remove(actors.memberA, fx.A.id, 'me').expect(204);
      const items = (await request(server).get('/v1/workspaces').set('Cookie', actors.memberA.cookie).expect(200)).body.items;
      expect(items).toEqual([]);
      await request(server).post('/v1/workspaces').set('Cookie', actors.memberA.cookie).send({ name: 'Again' }).expect(201);
    });
  });
});

describe('AC2.6 owner limit on promotion (MAX_OWNED_WORKSPACES = 3)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp({ env: { MAX_OWNED_WORKSPACES: '3' } }));
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });

  const own = async (userId: string, count: number) => {
    for (let i = 0; i < count; i++) {
      await prisma.workspace.create({ data: { name: `own-${randomUUID()}`, memberships: { create: { userId, role: 'owner' } } } });
    }
  };

  it('a user who already owns 3 workspaces cannot be promoted: 409 naming the limit; nothing changes', async () => {
    const target = await addMember(prisma, fx.A.id, 'admin');
    await own(target.userId, 3);
    const before = await snapshotMemberships(prisma, fx.A.id);
    const res = await workspaceRequest(server, fx.actors.ownerA, 'patch', fx.A.id, `/members/${target.userId}`).send({ role: 'owner' }).expect(409);
    expect(res.body).toMatchObject({
      statusCode: 409,
      error: 'CONFLICT',
      message: 'The user already owns the maximum number of workspaces (3)',
    });
    expect(await snapshotMemberships(prisma, fx.A.id)).toEqual(before);
  });

  it('at limit - 1 the promotion is a 200; an existing owner at the limit can be "promoted" again (200)', async () => {
    const target = await addMember(prisma, fx.A.id, 'member');
    await own(target.userId, 2);
    const ok = await workspaceRequest(server, fx.actors.ownerA, 'patch', fx.A.id, `/members/${target.userId}`).send({ role: 'owner' }).expect(200);
    expect(ok.body).toMatchObject({ userId: target.userId, role: 'owner' });
    await workspaceRequest(server, fx.actors.ownerA, 'patch', fx.A.id, `/members/${target.userId}`).send({ role: 'owner' }).expect(200);
    expect(await prisma.membership.count({ where: { userId: target.userId, role: 'owner' } })).toBe(3);
  });
});
