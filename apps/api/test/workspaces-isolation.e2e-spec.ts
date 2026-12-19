import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import {
  MALFORMED_IDS,
  createTenantFixture,
  expectForbiddenRole,
  expectUnauthorized,
  expectWorkspaceNotFound,
  snapshotWorkspace,
  workspaceRequest,
  type TenantFixture,
} from './support/tenancy.js';

/**
 * The T1-T10 isolation checklist of ADR 0004 / skill `tenant-isolation`, applied to the workspace resource
 * (T3 and T5 do not apply: a workspace has no delete and no relations). CRM-007+ copies this file's structure.
 */
describe('workspaces tenant isolation (ADR 0004, T1-T10)', () => {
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

  const counts = async () => [
    await prisma.user.count(),
    await prisma.workspace.count(),
    await prisma.membership.count(),
  ];
  const comparable = (headers: Record<string, unknown>) => {
    const { date: _d, etag: _e, 'content-length': _l, 'x-request-id': _r, ...rest } = headers;
    return rest;
  };
  /** The four routes of this ticket as [name, request builder]; `cookie` null = anonymous. */
  const routes = (cookie: string | null, workspaceId = fx.A.id) =>
    [
      ['GET /v1/workspaces', () => withCookie(request(server).get('/v1/workspaces'), cookie)],
      ['POST /v1/workspaces', () => withCookie(request(server).post('/v1/workspaces').send({ name: 'T8' }), cookie)],
      ['GET /v1/workspaces/:id', () => withCookie(workspaceRequest(server, null, 'get', workspaceId), cookie)],
      ['PATCH /v1/workspaces/:id', () => withCookie(workspaceRequest(server, null, 'patch', workspaceId).send({ name: 'T8' }), cookie)],
    ] as const;
  const withCookie = (req: request.Test, cookie: string | null) => (cookie === null ? req : req.set('Cookie', cookie));

  describe('T1 non-member GET and T10 unknown / malformed selector: one and the same 404', () => {
    it('AC3.4 AC3.5 AC3.6 a foreign, an unknown, a former and a malformed workspace answer identically', async () => {
      // a former member: the outsider's membership in a throwaway workspace is deleted
      const former = await prisma.workspace.create({
        data: { name: 'Former', memberships: { create: { userId: actors.outsider.userId, role: 'member' } } },
      });
      await prisma.membership.deleteMany({ where: { workspaceId: former.id } });
      try {
        const ids = [fx.B.id, randomUUID(), former.id, ...MALFORMED_IDS];
        const responses = [];
        for (const id of ids) responses.push(await workspaceRequest(server, actors.outsider, 'get', id));
        const bodies = responses.map((r) => expectWorkspaceNotFound(r));
        for (const body of bodies) expect(body).toEqual(bodies[0]);
        for (const r of responses) expect(comparable(r.headers)).toEqual(comparable(responses[0]!.headers));
        for (const r of responses) {
          expect(JSON.stringify(r.body)).not.toContain(fx.B.name);
          expect(Object.keys(r.body).sort()).toEqual(['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp']);
        }
      } finally {
        await prisma.workspace.delete({ where: { id: former.id } });
      }
    });

    it('AC3.6 an upper-case UUID of an own workspace is valid: 200', async () => {
      const res = await workspaceRequest(server, actors.ownerA, 'get', fx.A.id.toUpperCase()).expect(200);
      expect(res.body.id).toBe(fx.A.id);
    });

    it('AC3.6 the same malformed ids on PATCH are 404 too, not 400 or 500', async () => {
      for (const id of MALFORMED_IDS) {
        expectWorkspaceNotFound(await workspaceRequest(server, actors.ownerA, 'patch', id).send({ name: 'x' }));
      }
    });

    it('AC5.7 AC3.7 membership removed in the database: the same token gets 404 at once', async () => {
      const extra = await prisma.membership.create({ data: { userId: actors.outsider.userId, workspaceId: fx.A.id, role: 'member' } });
      await workspaceRequest(server, actors.outsider, 'get', fx.A.id).expect(200);
      await prisma.membership.delete({ where: { id: extra.id } });
      expectWorkspaceNotFound(await workspaceRequest(server, actors.outsider, 'get', fx.A.id));
    });
  });

  describe('T2 non-member PATCH → 404, row unchanged', () => {
    it('AC4.4 AC4.10 a stranger cannot rename B, with or without a workspaceId in the body', async () => {
      const before = await snapshotWorkspace(prisma, fx.B.id);
      const beforeA = await snapshotWorkspace(prisma, fx.A.id);
      for (const body of [{ name: 'Hacked' }, { name: 'Hacked', workspaceId: fx.A.id }, {}, { name: 123 }]) {
        expectWorkspaceNotFound(await workspaceRequest(server, actors.outsider, 'patch', fx.B.id).send(body));
        expectWorkspaceNotFound(await workspaceRequest(server, actors.ownerA, 'patch', fx.B.id).send(body));
      }
      expectWorkspaceNotFound(await workspaceRequest(server, actors.outsider, 'patch', randomUUID()).send({ name: 'x' }));
      expect(await snapshotWorkspace(prisma, fx.B.id)).toEqual(before);
      expect(await snapshotWorkspace(prisma, fx.A.id)).toEqual(beforeA);
    });
  });

  describe('T4 list never contains another workspace', () => {
    it('AC1.3 each list has only the workspaces of its user and nothing about the other user', async () => {
      for (const [mine, other, otherActor] of [
        [actors.ownerA, fx.B, actors.ownerB],
        [actors.ownerB, fx.A, actors.ownerA],
      ] as const) {
        const res = await request(server).get('/v1/workspaces').set('Cookie', mine.cookie).expect(200);
        const text = JSON.stringify(res.body);
        expect(res.body.items.map((i: { id: string }) => i.id)).not.toContain(other.id);
        expect(text).not.toContain(other.name);
        expect(text).not.toContain(otherActor.email);
        expect(text).not.toContain(otherActor.userId);
      }
    });
  });

  describe('T6 workspaceId / role in body or query are ignored', () => {
    it('AC6.2 AC6.3 AC6.5 a member cannot raise the role with ?role, x-role or a role cookie', async () => {
      const before = await snapshotWorkspace(prisma, fx.A.id);
      const attempts = [
        workspaceRequest(server, actors.memberA, 'patch', fx.A.id, '?role=owner').send({ name: 'x' }),
        workspaceRequest(server, actors.memberA, 'patch', fx.A.id).set('x-role', 'owner').send({ name: 'x' }),
        workspaceRequest(server, null, 'patch', fx.A.id).set('Cookie', `${actors.memberA.cookie}; role=owner`).send({ name: 'x' }),
        workspaceRequest(server, actors.memberA, 'patch', fx.A.id).send({ name: 'x', role: 'owner' }),
      ];
      for (const attempt of attempts) {
        const res = await attempt;
        expectForbiddenRole(res);
        expect(Object.keys(res.body).sort()).toEqual(['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp']);
      }
      expect(await snapshotWorkspace(prisma, fx.A.id)).toEqual(before);
    });

    it('AC6.4 a stranger on an admin route gets 404, never 403', async () => {
      expectWorkspaceNotFound(await workspaceRequest(server, actors.outsider, 'patch', fx.A.id).send({ name: 'x' }));
    });
  });

  describe('T7 role below @MinRole → 403, row unchanged; roles are read per request', () => {
    it('AC4.3 AC6.1 admin and owner pass, member gets 403', async () => {
      const before = await snapshotWorkspace(prisma, fx.A.id);
      expectForbiddenRole(await workspaceRequest(server, actors.memberA, 'patch', fx.A.id).send({ name: 'x' }));
      expect(await snapshotWorkspace(prisma, fx.A.id)).toEqual(before);
      await workspaceRequest(server, actors.adminA, 'patch', fx.A.id).send({ name: 'Workspace A' }).expect(200);
      await workspaceRequest(server, actors.ownerA, 'patch', fx.A.id).send({ name: 'Workspace A' }).expect(200);
    });

    it('AC4.11 a role change in the database applies to the next request with the same token', async () => {
      const m = await prisma.membership.findUniqueOrThrow({
        where: { workspaceId_userId: { workspaceId: fx.A.id, userId: actors.memberA.userId } },
      });
      try {
        await prisma.membership.update({ where: { id: m.id }, data: { role: 'admin' } });
        await workspaceRequest(server, actors.memberA, 'patch', fx.A.id).send({ name: 'Workspace A' }).expect(200);
        await prisma.membership.update({ where: { id: m.id }, data: { role: 'member' } });
        expectForbiddenRole(await workspaceRequest(server, actors.memberA, 'patch', fx.A.id).send({ name: 'Workspace A' }));
        await prisma.membership.update({ where: { id: m.id }, data: { role: 'admin' } });
        await workspaceRequest(server, actors.memberA, 'patch', fx.A.id).send({ name: 'Workspace A' }).expect(200);
      } finally {
        await prisma.membership.update({ where: { id: m.id }, data: { role: 'member' } });
      }
    });

    it('AC4.3 AC5.3 BR7 order of checks: anonymous 401, stranger 404, member 403, owner 400', async () => {
      const invalid = { name: '' };
      expectUnauthorized(await workspaceRequest(server, null, 'patch', fx.A.id).send(invalid));
      expectWorkspaceNotFound(await workspaceRequest(server, actors.outsider, 'patch', fx.A.id).send(invalid));
      expectForbiddenRole(await workspaceRequest(server, actors.memberA, 'patch', fx.A.id).send(invalid));
      const res = await workspaceRequest(server, actors.ownerA, 'patch', fx.A.id).send(invalid).expect(400);
      expect((res.body.message as string[]).join('|')).toMatch(/name/);
    });
  });

  describe('T8 anonymous / bad cookie → 401 on every route', () => {
    it('AC1.7 AC2.9 AC3.8 AC4.13 no cookie and every kind of bad access token give the same 401, DB unchanged', async () => {
      const session = await prisma.session.findFirstOrThrow({ where: { userId: actors.ownerA.userId } });
      const jwt = app.get(JwtService);
      const sign = (service: JwtService, opts: object = {}) =>
        service.signAsync({ sid: session.id }, { subject: actors.ownerA.userId, ...opts });
      const [h, p, s] = (await sign(jwt)).split('.') as [string, string, string];
      const tokens: Record<string, string | null> = {
        'no cookie': null,
        empty: '',
        garbage: 'not-a-token',
        tampered: `${h}.${p}.${s.slice(0, -2)}${s.endsWith('AA') ? 'BB' : 'AA'}`,
        expired: await sign(jwt, { expiresIn: -10 }),
        'foreign secret': await sign(new JwtService({ secret: 'z'.repeat(40) })),
        'refresh secret': await sign(new JwtService({ secret: process.env['JWT_REFRESH_SECRET']! })),
      };
      const before = await counts();
      const beforeA = await snapshotWorkspace(prisma, fx.A.id);
      for (const [kind, token] of Object.entries(tokens)) {
        for (const [name, send] of routes(token === null ? null : `access_token=${token}`)) {
          const res = await send();
          expectUnauthorized(res);
          expect(res.body.message, `${kind} ${name}`).toBe('Authentication required');
        }
      }
      expect(await counts()).toEqual(before);
      expect(await snapshotWorkspace(prisma, fx.A.id)).toEqual(beforeA);
    });
  });

  describe('T9 revoked session → 401 on every route', () => {
    it('AC1.8 AC5.7 after logout the old access token is rejected everywhere', async () => {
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
});
