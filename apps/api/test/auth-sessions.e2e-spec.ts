import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';
import { MAX_ACTIVE_SESSIONS } from '../src/auth/session.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import request from 'supertest';
import { login, me, refreshWith, register } from './support/auth.js';
import { resetDatabase } from './support/db.js';

describe('Sessions behind the access guard (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let jwt: JwtService;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    jwt = app.get(JwtService);
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  const unauthorized = (res: { status: number; body: { message: string } }) => {
    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Authentication required');
  };

  it('AC-S1 a correctly signed, unexpired JWT of a revoked session is 401', async () => {
    const creds = await register(server, 'alice@acme.test');
    await me(server, creds.access).expect(200);
    await prisma.session.updateMany({ data: { revokedAt: new Date() } });
    unauthorized(await me(server, creds.access));
  });

  it('AC-S2 a valid JWT of an expired session is 401', async () => {
    const creds = await register(server, 'alice@acme.test');
    await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    unauthorized(await me(server, creds.access));
  });

  it('AC-S3 a JWT signed with the right secret but a random sid is 401', async () => {
    const creds = await register(server, 'alice@acme.test');
    const forged = await jwt.signAsync({ sid: randomUUID() }, { subject: creds.userId });
    unauthorized(await me(server, forged));
  });

  it('AC-S3 sub = user A with the sid of user B is 401 (and B is not exposed)', async () => {
    const a = await register(server, 'a@acme.test');
    await register(server, 'b@acme.test');
    const sessionOfB = await prisma.session.findFirstOrThrow({ where: { userId: { not: a.userId } } });
    const forged = await jwt.signAsync({ sid: sessionOfB.id }, { subject: a.userId });
    unauthorized(await me(server, forged));
  });

  it('AC-S4 a deleted user (sessions cascade) is 401', async () => {
    const creds = await register(server, 'alice@acme.test');
    await prisma.user.delete({ where: { id: creds.userId } });
    unauthorized(await me(server, creds.access));
  });

  it('AC-S5 public routes still work with a revoked session cookie', async () => {
    const creds = await register(server, 'alice@acme.test');
    await prisma.session.updateMany({ data: { revokedAt: new Date() } });
    await request(server).get('/health').set('Cookie', `access_token=${creds.access}`).expect(200);
  });

  describe('session limit', () => {
    it('AC-C1 the 11th login revokes only the oldest session; its refresh and access stop working', async () => {
      await register(server, 'alice@acme.test'); // session 1
      const sessions = [] as Awaited<ReturnType<typeof login>>[];
      for (let i = 1; i < MAX_ACTIVE_SESSIONS; i++) sessions.push(await login(server, 'alice@acme.test'));
      expect(await prisma.session.count({ where: { revokedAt: null } })).toBe(MAX_ACTIVE_SESSIONS);
      const oldest = await prisma.session.findFirstOrThrow({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

      const newest = await login(server, 'alice@acme.test'); // 11th

      expect(await prisma.session.count({ where: { revokedAt: null } })).toBe(MAX_ACTIVE_SESSIONS);
      const revoked = await prisma.session.findMany({ where: { revokedAt: { not: null } } });
      expect(revoked.map((s) => s.id)).toEqual([oldest.id]);
      await me(server, newest.access).expect(200);
      await me(server, sessions.at(-1)!.access).expect(200);
    });

    it('AC-C1 the evicted session is the one created first (its tokens die)', async () => {
      const firstLogin = await register(server, 'alice@acme.test');
      for (let i = 1; i <= MAX_ACTIVE_SESSIONS; i++) await login(server, 'alice@acme.test');
      unauthorized(await me(server, firstLogin.access));
      await refreshWith(server, firstLogin.refresh).expect(401);
    });

    it('AC-C2 revoked and expired sessions do not count towards the limit', async () => {
      const first = await register(server, 'alice@acme.test');
      for (let i = 1; i < MAX_ACTIVE_SESSIONS; i++) await login(server, 'alice@acme.test');
      await request(server).post('/v1/auth/logout').set('Cookie', `access_token=${first.access}`).expect(204);

      await login(server, 'alice@acme.test'); // 10 active again, nobody evicted
      expect(await prisma.session.count({ where: { revokedAt: null } })).toBe(MAX_ACTIVE_SESSIONS);
      expect(await prisma.session.count({ where: { revokedAt: { not: null } } })).toBe(1);

      // An expired one does not count either.
      const oldest = await prisma.session.findFirstOrThrow({ where: { revokedAt: null }, orderBy: { createdAt: 'asc' } });
      await prisma.session.update({ where: { id: oldest.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await login(server, 'alice@acme.test');
      expect(await prisma.session.count({ where: { revokedAt: null, expiresAt: { gt: new Date() } } })).toBe(MAX_ACTIVE_SESSIONS);
      expect(await prisma.session.count({ where: { revokedAt: { not: null } } })).toBe(1);
    });

    it("another user's sessions are never evicted", async () => {
      const bob = await register(server, 'bob@acme.test');
      await register(server, 'alice@acme.test');
      for (let i = 1; i <= MAX_ACTIVE_SESSIONS; i++) await login(server, 'alice@acme.test');
      await me(server, bob.access).expect(200);
    });
  });
});
