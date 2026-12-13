import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import {
  MALFORMED_IDS,
  addMember,
  createTenantFixture,
  expectForbiddenRole,
  expectUnauthorized,
  expectWorkspaceNotFound,
  snapshotMemberships,
  workspaceRequest,
  type Actor,
  type TenantFixture,
} from './support/tenancy.js';

const MEMBER_NOT_FOUND = { statusCode: 404, error: 'NOT_FOUND', message: 'Member not found' };

/**
 * The T1-T10 isolation checklist of ADR 0004 / skill `tenant-isolation` for the `members` resource (CRM-032, AC5.1).
 * Two 404 axes: a foreign `workspaceId` (guard: `Workspace not found`) and a user who is not a member of the caller's
 * own workspace (pipe/service: `Member not found`). T5 does not apply: members cannot be created through the API yet.
 */
describe('workspace members tenant isolation (ADR 0004, T1-T10)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let actors: TenantFixture['actors'];

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    actors = fx.actors;
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });

  const strip = (body: Record<string, unknown>) => {
    const { path: _p, timestamp: _t, ...rest } = body;
    return rest;
  };
  const counts = async () => [await prisma.user.count(), await prisma.workspace.count(), await prisma.membership.count()];
  const withCookie = (req: request.Test, cookie: string | null) => (cookie === null ? req : req.set('Cookie', cookie));
  /** The three routes for one `cookie` (null = anonymous) and `workspaceId`; userId is any well-formed uuid. */
  const routes = (cookie: string | null, workspaceId: string, userId = randomUUID()) =>
    [
      ['GET members', () => withCookie(workspaceRequest(server, null, 'get', workspaceId, '/members'), cookie)],
      ['PATCH members/:userId', () => withCookie(workspaceRequest(server, null, 'patch', workspaceId, `/members/${userId}`).send({ role: 'admin' }), cookie)],
      ['DELETE members/:userId', () => withCookie(workspaceRequest(server, null, 'delete', workspaceId, `/members/${userId}`), cookie)],
      ['DELETE members/me', () => withCookie(workspaceRequest(server, null, 'delete', workspaceId, '/members/me'), cookie)],
    ] as const;
  const req = (actor: Actor | null, method: 'get' | 'patch' | 'delete', workspaceId: string, path = '') =>
    workspaceRequest(server, actor, method, workspaceId, `/members${path}`);

  describe('T1 non-member GET', () => {
    it('AC5.1 outsider and ownerB get the standard 404 on A; the body names no member of A', async () => {
      for (const actor of [actors.outsider, actors.ownerB]) {
        const res = await req(actor, 'get', fx.A.id);
        expectWorkspaceNotFound(res);
        const text = JSON.stringify(res.body);
        for (const a of [actors.ownerA, actors.adminA, actors.memberA, actors.multi]) {
          expect(text).not.toContain(a.email);
          expect(text).not.toContain(a.userId);
        }
      }
    });
  });

  describe('T2 non-member PATCH', () => {
    it('AC5.1 outsider / ownerB PATCH on A: 404 Workspace not found, rows of A unchanged', async () => {
      const before = await snapshotMemberships(prisma, fx.A.id);
      for (const actor of [actors.outsider, actors.ownerB]) {
        expectWorkspaceNotFound(await req(actor, 'patch', fx.A.id, `/${actors.memberA.userId}`).send({ role: 'admin' }));
        expectWorkspaceNotFound(await req(actor, 'patch', fx.A.id, '/me').send({ role: 'owner' }));
      }
      expect(await snapshotMemberships(prisma, fx.A.id)).toEqual(before);
    });

    it('AC5.1 selector A + a user of B: 404 Member not found, rows of B unchanged', async () => {
      const before = await snapshotMemberships(prisma, fx.B.id);
      const res = await req(actors.ownerA, 'patch', fx.A.id, `/${actors.ownerB.userId}`).send({ role: 'member' });
      expect(res.status).toBe(404);
      expect(strip(res.body)).toEqual(MEMBER_NOT_FOUND);
      expect(await snapshotMemberships(prisma, fx.B.id)).toEqual(before);
    });

    it('AC5.1 selector B (ownerA is not a member of B) + a user of B: 404 Workspace not found, nothing changes', async () => {
      const before = await snapshotMemberships(prisma, fx.B.id);
      expectWorkspaceNotFound(await req(actors.ownerA, 'patch', fx.B.id, `/${actors.multi.userId}`).send({ role: 'owner' }));
      expect(await snapshotMemberships(prisma, fx.B.id)).toEqual(before);
    });
  });

  describe('T3 non-member DELETE', () => {
    it('AC5.1 outsider / ownerB DELETE on A (a user id and `me`): 404 Workspace not found, rows remain', async () => {
      const before = await snapshotMemberships(prisma, fx.A.id);
      for (const actor of [actors.outsider, actors.ownerB]) {
        expectWorkspaceNotFound(await req(actor, 'delete', fx.A.id, `/${actors.memberA.userId}`));
        expectWorkspaceNotFound(await req(actor, 'delete', fx.A.id, '/me'));
      }
      expect(await snapshotMemberships(prisma, fx.A.id)).toEqual(before);
    });

    it('AC5.1 selector A + a user of B, and selector B as a non-member: rows of B remain', async () => {
      const before = await snapshotMemberships(prisma, fx.B.id);
      const own = await req(actors.ownerA, 'delete', fx.A.id, `/${actors.ownerB.userId}`);
      expect(own.status).toBe(404);
      expect(strip(own.body)).toEqual(MEMBER_NOT_FOUND);
      expectWorkspaceNotFound(await req(actors.ownerA, 'delete', fx.B.id, `/${actors.multi.userId}`));
      expect(await snapshotMemberships(prisma, fx.B.id)).toEqual(before);
    });
  });

  describe('T4 lists never mix workspaces', () => {
    it('AC1.5 AC5.1 A lists no ownerB; B lists no member of A except multi, who is owner in A and member in B', async () => {
      const a = (await req(actors.ownerA, 'get', fx.A.id).expect(200)).body.items as { userId: string; role: string }[];
      const b = (await req(actors.ownerB, 'get', fx.B.id).expect(200)).body.items as { userId: string; role: string }[];
      expect(a.map((i) => i.userId)).not.toContain(actors.ownerB.userId);
      expect(b.map((i) => i.userId).sort()).toEqual([actors.ownerB.userId, actors.multi.userId].sort());
      expect(a.find((i) => i.userId === actors.multi.userId)?.role).toBe('owner');
      expect(b.find((i) => i.userId === actors.multi.userId)?.role).toBe('member');
    });
  });

  describe('T5 create with a cross-workspace reference', () => {
    it('n/a: there is no way to add a member through the API (CRM-033); "selector A + user of B" is covered by T2/T3', () => {
      expect(true).toBe(true);
    });
  });

  describe('T6 workspaceId / role / userId in the body or query are ignored', () => {
    it('AC5.1 a PATCH with foreign ids in the body and query changes only the addressed member in A', async () => {
      const target = await addMember(prisma, fx.A.id, 'member');
      const beforeB = await snapshotMemberships(prisma, fx.B.id);
      const res = await req(actors.ownerA, 'patch', fx.A.id, `/${target.userId}?workspaceId=${fx.B.id}&role=owner&userId=${actors.ownerB.userId}`)
        .send({ role: 'admin', workspaceId: fx.B.id, userId: actors.ownerB.userId, id: randomUUID() })
        .expect(200);
      expect(res.body).toMatchObject({ userId: target.userId, role: 'admin' });
      expect(await snapshotMemberships(prisma, fx.B.id)).toEqual(beforeB);
    });

    it('AC1.3 AC5.1 a list with ?workspaceId=B still returns A', async () => {
      const res = await req(actors.ownerA, 'get', fx.A.id, `?workspaceId=${fx.B.id}`).expect(200);
      const ids = (res.body.items as { userId: string }[]).map((i) => i.userId);
      expect(ids).toContain(actors.ownerA.userId);
      expect(ids).not.toContain(actors.ownerB.userId);
    });
  });

  describe('T7 role below @MinRole', () => {
    it('AC2.8 AC3.3 admin / member PATCH is 403; admin cannot remove an owner, member cannot remove an admin; rows unchanged', async () => {
      const before = await snapshotMemberships(prisma, fx.A.id);
      for (const actor of [actors.adminA, actors.memberA]) {
        expectForbiddenRole(await req(actor, 'patch', fx.A.id, `/${actors.memberA.userId}`).send({ role: 'admin' }));
      }
      expectForbiddenRole(await req(actors.adminA, 'delete', fx.A.id, `/${actors.ownerA.userId}`));
      expectForbiddenRole(await req(actors.memberA, 'delete', fx.A.id, `/${actors.adminA.userId}`));
      expect(await snapshotMemberships(prisma, fx.A.id)).toEqual(before);
    });
  });

  describe('T8 anonymous / bad cookie', () => {
    it('AC5.1 no cookie and a garbage token are 401 on every route, with a valid and an invalid workspaceId', async () => {
      const before = await counts();
      const beforeA = await snapshotMemberships(prisma, fx.A.id);
      for (const cookie of [null, 'access_token=garbage', 'access_token=']) {
        for (const workspaceId of [fx.A.id, 'garbage']) {
          for (const [, send] of routes(cookie, workspaceId)) expectUnauthorized(await send());
        }
      }
      expect(await counts()).toEqual(before);
      expect(await snapshotMemberships(prisma, fx.A.id)).toEqual(beforeA);
    });
  });

  describe('T9 revoked session', () => {
    it('AC5.1 after logout the old access token is 401 on every route', async () => {
      const probe = await createTenantFixture(server, prisma);
      try {
        const actor = probe.actors.ownerA;
        await request(server).post('/v1/auth/logout').set('Cookie', actor.cookie).expect(204);
        const before = await counts();
        for (const [, send] of routes(`access_token=${actor.access}`, probe.A.id)) expectUnauthorized(await send());
        expect(await counts()).toEqual(before);
      } finally {
        await probe.cleanup();
      }
    });
  });

  describe('T10 unknown and malformed ids: the same 404 as a foreign one', () => {
    it('AC5.1 an unknown or malformed workspaceId answers like a foreign one, on every route', async () => {
      for (const [name, send] of routes(actors.outsider.cookie, fx.A.id)) {
        const foreign = expectWorkspaceNotFound(await send());
        for (const id of [randomUUID(), ...MALFORMED_IDS]) {
          const other = routes(actors.outsider.cookie, id).find(([n]) => n === name)![1];
          expect(expectWorkspaceNotFound(await other()), `${name} ${id}`).toEqual(foreign);
        }
      }
    });

    it('AC2.10 AC3.4 AC5.1 an unknown, foreign or malformed :userId in an own workspace answers identically on PATCH and DELETE', async () => {
      const ids = [randomUUID(), actors.ownerB.userId, actors.outsider.userId, ...MALFORMED_IDS, 'ME'];
      const reference = strip((await req(actors.ownerA, 'delete', fx.A.id, `/${actors.ownerB.userId}`).expect(404)).body);
      expect(reference).toEqual(MEMBER_NOT_FOUND);
      for (const id of ids) {
        const enc = encodeURIComponent(id);
        expect(strip((await req(actors.ownerA, 'delete', fx.A.id, `/${enc}`).expect(404)).body), `DELETE ${id}`).toEqual(reference);
        expect(strip((await req(actors.ownerA, 'patch', fx.A.id, `/${enc}`).send({ role: 'admin' }).expect(404)).body), `PATCH ${id}`).toEqual(reference);
      }
    });
  });
});
