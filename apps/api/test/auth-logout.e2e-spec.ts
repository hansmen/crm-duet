import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { cookieValue, createTestApp, setCookies } from './support/app.js';
import { cookieHeader, isCleared, login, me, refreshWith, register } from './support/auth.js';
import { resetDatabase } from './support/db.js';

describe('POST /v1/auth/logout (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  const logout = (cookie?: string) => {
    const req = request(server).post('/v1/auth/logout');
    return cookie ? req.set('Cookie', cookie) : req;
  };
  const expectBothCleared = (res: { headers: Record<string, unknown> }) => {
    expect(isCleared(res, 'access_token')).toBe(true);
    expect(isCleared(res, 'refresh_token')).toBe(true);
    const cookies = setCookies(res);
    expect(cookies.find((c) => c.startsWith('access_token='))).toMatch(/Path=\/;.*HttpOnly.*SameSite=Lax/);
    expect(cookies.find((c) => c.startsWith('refresh_token='))).toMatch(/Path=\/v1\/auth;.*HttpOnly.*SameSite=Strict/);
  };
  const snapshot = async () => ({
    sessions: await prisma.session.findMany({ orderBy: { id: 'asc' } }),
    tokens: await prisma.refreshToken.findMany({ orderBy: { id: 'asc' } }),
  });

  it('AC-L1 revokes the session at once: 204, both cookies cleared, old access and refresh give 401', async () => {
    const creds = await register(server, 'alice@acme.test');
    await me(server, creds.access).expect(200);

    const res = await logout(cookieHeader(creds)).expect(204);

    expect(res.text).toBe('');
    expectBothCleared(res);
    expect((await prisma.session.findFirstOrThrow()).revokedAt).not.toBeNull();
    await me(server, creds.access).expect(401);
    await refreshWith(server, creds.refresh).expect(401);
  });

  it('AC-L2 without cookies, and a repeated logout: 204, cookies cleared, database unchanged', async () => {
    const creds = await register(server, 'alice@acme.test');
    const untouched = await snapshot();
    expectBothCleared(await logout().expect(204));
    expect(await snapshot()).toEqual(untouched);

    await logout(cookieHeader(creds)).expect(204);
    const revoked = await snapshot();
    expectBothCleared(await logout(cookieHeader(creds)).expect(204));
    expect(await snapshot()).toEqual(revoked);
  });

  it('AC-L3 a valid access cookie alone revokes its session', async () => {
    const creds = await register(server, 'alice@acme.test');
    expectBothCleared(await logout(`access_token=${creds.access}`).expect(204));
    expect((await prisma.session.findFirstOrThrow()).revokedAt).not.toBeNull();
  });

  it('AC-L3 garbage, expired access and an unknown refresh token: 204 and nothing changes', async () => {
    const creds = await register(server, 'alice@acme.test');
    const expired = await app.get(JwtService).signAsync({ sid: (await prisma.session.findFirstOrThrow()).id }, { subject: creds.userId, expiresIn: -10 });
    const untouched = await snapshot();
    for (const cookie of [
      'access_token=garbage; refresh_token=abc',
      `access_token=${expired}; refresh_token=${'A'.repeat(43)}`,
      `refresh_token=${'a'.repeat(10_240)}`,
      'refresh_token=j:{"a":1}',
    ]) {
      expectBothCleared(await logout(cookie).expect(204));
    }
    expect(await snapshot()).toEqual(untouched);
  });

  it('AC-L4 only the current session ends: the other session of the same user keeps working', async () => {
    const s1 = await register(server, 'alice@acme.test');
    const s2 = await login(server, 'alice@acme.test');

    await logout(cookieHeader(s1)).expect(204);

    await me(server, s1.access).expect(401);
    await me(server, s2.access).expect(200);
    await refreshWith(server, s2.refresh).expect(204);
  });

  it('AC-L5 logout with an already used refresh token still revokes the session', async () => {
    const t1 = await register(server, 'alice@acme.test');
    const rotated = await refreshWith(server, t1.refresh).expect(204);

    await logout(`refresh_token=${t1.refresh}`).expect(204);

    expect((await prisma.session.findFirstOrThrow()).revokedAt).not.toBeNull();
    await me(server, cookieValue(rotated, 'access_token')!).expect(401);
  });

  it('AC-L6 a cross-origin logout is 403 and the session stays active', async () => {
    const creds = await register(server, 'alice@acme.test');
    const res = await request(server)
      .post('/v1/auth/logout')
      .set('Origin', 'https://evil.test')
      .set('Sec-Fetch-Site', 'cross-site')
      .set('Cookie', cookieHeader(creds))
      .expect(403);
    expect(res.body).toMatchObject({ statusCode: 403, path: '/v1/auth/logout' });
    expect(setCookies(res)).toEqual([]);
    expect((await prisma.session.findFirstOrThrow()).revokedAt).toBeNull();
    await me(server, creds.access).expect(200);
  });
});
