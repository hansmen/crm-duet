import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { captureLogs, cookieValue, createTestApp, setCookies } from './support/app.js';
import { isCleared, login, me, refreshWith, register } from './support/auth.js';
import { resetDatabase } from './support/db.js';

describe('POST /v1/auth/refresh (e2e)', () => {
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

  it('AC-R1 rotates: 204, new cookies with login attributes, T1 used, T2 in the same session, me works', async () => {
    const t1 = await register(server, 'alice@acme.test');
    const session = await prisma.session.findFirstOrThrow();

    const res = await refreshWith(server, t1.refresh).expect(204);

    expect(res.text).toBe('');
    const access = cookieValue(res, 'access_token')!;
    const refresh = cookieValue(res, 'refresh_token')!;
    expect(refresh).not.toBe(t1.refresh);
    const cookies = setCookies(res);
    const accessLine = cookies.find((c) => c.startsWith('access_token='))!;
    const refreshLine = cookies.find((c) => c.startsWith('refresh_token='))!;
    expect(accessLine).toMatch(/Max-Age=900;/);
    expect(accessLine).toMatch(/Path=\/;/);
    expect(accessLine).toMatch(/HttpOnly/);
    expect(accessLine).toMatch(/SameSite=Lax/);
    expect(refreshLine).toMatch(/Path=\/v1\/auth;/);
    expect(refreshLine).toMatch(/HttpOnly/);
    expect(refreshLine).toMatch(/SameSite=Strict/);
    const maxAge = Number(/Max-Age=(\d+)/.exec(refreshLine)![1]);
    const remaining = Math.ceil((session.expiresAt.getTime() - Date.now()) / 1000);
    expect(maxAge).toBeLessThanOrEqual(remaining + 1);
    expect(maxAge).toBeGreaterThan(remaining - 10);

    const rows = await prisma.refreshToken.findMany({ where: { sessionId: session.id }, orderBy: { createdAt: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.usedAt).not.toBeNull();
    expect(rows[1]!.usedAt).toBeNull();

    const meRes = await me(server, access).expect(200);
    expect(meRes.body.user.id).toBe(t1.userId);
  });

  it('AC-R2 a chain of refreshes keeps expires_at; 3 used + 1 unused token', async () => {
    const t1 = await register(server, 'alice@acme.test');
    const before = await prisma.session.findFirstOrThrow();
    const r2 = await refreshWith(server, t1.refresh).expect(204);
    const r3 = await refreshWith(server, cookieValue(r2, 'refresh_token')).expect(204);
    await refreshWith(server, cookieValue(r3, 'refresh_token')).expect(204);

    const after = await prisma.session.findFirstOrThrow();
    expect(after.expiresAt).toEqual(before.expiresAt);
    expect(after.revokedAt).toBeNull();
    const rows = await prisma.refreshToken.findMany({ where: { sessionId: before.id } });
    expect(rows.filter((r) => r.usedAt !== null)).toHaveLength(3);
    expect(rows.filter((r) => r.usedAt === null)).toHaveLength(1);
  });

  it('AC-R3 reuse: 401, cookies cleared, session revoked, the successor and its access token die, warn without secrets', async () => {
    const t1 = await register(server, 'alice@acme.test');
    const rotated = await refreshWith(server, t1.refresh).expect(204);
    const t2 = cookieValue(rotated, 'refresh_token')!;
    const access2 = cookieValue(rotated, 'access_token')!;
    await me(server, access2).expect(200);

    const logs = captureLogs(vi);
    let res: request.Response;
    try {
      res = await refreshWith(server, t1.refresh).expect(401);
    } finally {
      logs.restore();
    }

    expect(res.body).toMatchObject({ statusCode: 401, error: 'UNAUTHORIZED', message: 'Invalid refresh token', path: '/v1/auth/refresh' });
    expect(isCleared(res, 'access_token')).toBe(true);
    expect(isCleared(res, 'refresh_token')).toBe(true);
    const session = await prisma.session.findFirstOrThrow();
    expect(session.revokedAt).not.toBeNull();
    const text = logs.text();
    expect(text).toContain('Refresh token reuse detected');
    expect(text).toContain(session.id);
    for (const secret of [t1.refresh, t2, access2]) expect(text).not.toContain(secret);

    await refreshWith(server, t2).expect(401);
    await me(server, access2).expect(401);
  });

  it('AC-R4 two parallel refreshes with the same token: exactly one 204 and one 401, the session ends up revoked', async () => {
    const t1 = await register(server, 'alice@acme.test');
    const [a, b] = await Promise.all([refreshWith(server, t1.refresh), refreshWith(server, t1.refresh)]);
    expect([a.status, b.status].sort((x, y) => x - y)).toEqual([204, 401]);
    const winner = a.status === 204 ? a : b;

    expect((await prisma.session.findFirstOrThrow()).revokedAt).not.toBeNull();
    await refreshWith(server, cookieValue(winner, 'refresh_token')).expect(401);
    await me(server, cookieValue(winner, 'access_token')!).expect(401);
  });

  describe('AC-R5 missing, garbage and unknown tokens', () => {
    const unknown = 'A'.repeat(43);
    const cases: [string, string | undefined][] = [
      ['no cookie', undefined],
      ['empty cookie', ''],
      ['short garbage', 'abc'],
      ['10 KB string', 'a'.repeat(10_240)],
      ['j: cookie', 'j:{"a":1}'],
      ['well-formed but unknown', unknown],
    ];

    it('every case gives the same 401 body, clears cookies and changes nothing in the database', async () => {
      await register(server, 'alice@acme.test');
      const snapshot = async () => ({
        sessions: await prisma.session.findMany({ orderBy: { id: 'asc' } }),
        tokens: await prisma.refreshToken.findMany({ orderBy: { id: 'asc' } }),
      });
      const before = await snapshot();
      let first: Record<string, unknown> | undefined;

      for (const [name, value] of cases) {
        const res = await refreshWith(server, value).expect(401);
        const body = { ...res.body, timestamp: undefined, requestId: undefined } as Record<string, unknown>;
        first ??= body;
        expect(body, name).toEqual(first);
        expect(body['message'], name).toBe('Invalid refresh token');
        expect(isCleared(res, 'access_token'), name).toBe(true);
        expect(isCleared(res, 'refresh_token'), name).toBe(true);
      }
      expect(await snapshot()).toEqual(before);
    });
  });

  it('AC-R6 an expired session: 401, cookies cleared, no new token', async () => {
    const t1 = await register(server, 'alice@acme.test');
    await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });

    const res = await refreshWith(server, t1.refresh).expect(401);

    expect(isCleared(res, 'refresh_token')).toBe(true);
    expect(await prisma.refreshToken.count()).toBe(1);
  });

  it('AC-R7 a revoked session (logout or reuse): 401, no new tokens', async () => {
    const t1 = await register(server, 'alice@acme.test');
    await request(server).post('/v1/auth/logout').set('Cookie', `refresh_token=${t1.refresh}`).expect(204);
    await refreshWith(server, t1.refresh).expect(401);

    const t2 = await login(server, 'alice@acme.test');
    const rotated = await refreshWith(server, t2.refresh).expect(204);
    await refreshWith(server, t2.refresh).expect(401); // reuse revokes the session
    const before = await prisma.refreshToken.count();
    await refreshWith(server, cookieValue(rotated, 'refresh_token')).expect(401);
    expect(await prisma.refreshToken.count()).toBe(before);
  });

  it('AC-R8 needs no access token; a refresh cookie alone does not authenticate /me', async () => {
    const t1 = await register(server, 'alice@acme.test');
    await refreshWith(server, t1.refresh).expect(204);
    const t2 = await login(server, 'alice@acme.test');
    await request(server).get('/v1/auth/me').set('Cookie', `refresh_token=${t2.refresh}`).expect(401);
  });

  it('AC-R9 neither bodies nor logs contain tokens, hashes or secrets (success, 401, reuse)', async () => {
    const t1 = await register(server, 'alice@acme.test');
    const logs = captureLogs(vi);
    let bodies = '';
    let t2: string;
    try {
      const ok = await refreshWith(server, t1.refresh).expect(204);
      t2 = cookieValue(ok, 'refresh_token')!;
      bodies += JSON.stringify(ok.body) + ok.text;
      bodies += JSON.stringify((await refreshWith(server, 'A'.repeat(43)).expect(401)).body);
      bodies += JSON.stringify((await refreshWith(server, t1.refresh).expect(401)).body);
    } finally {
      logs.restore();
    }
    const hashes = (await prisma.refreshToken.findMany()).map((r) => r.tokenHash);
    const secrets = [t1.refresh, t2, t1.access, ...hashes, process.env['JWT_ACCESS_SECRET']!, process.env['JWT_REFRESH_SECRET']!];
    for (const secret of secrets) {
      expect(bodies).not.toContain(secret);
      expect(logs.text()).not.toContain(secret);
    }
  });

  it('AC-R10 a cross-origin refresh is 403: no Set-Cookie, the token stays unused', async () => {
    const t1 = await register(server, 'alice@acme.test');
    const res = await request(server)
      .post('/v1/auth/refresh')
      .set('Origin', 'https://evil.test')
      .set('Sec-Fetch-Site', 'cross-site')
      .set('Cookie', `refresh_token=${t1.refresh}`)
      .expect(403);
    expect(res.body).toMatchObject({ statusCode: 403, error: 'FORBIDDEN', path: '/v1/auth/refresh' });
    expect(setCookies(res)).toEqual([]);
    expect((await prisma.refreshToken.findMany()).every((r) => r.usedAt === null)).toBe(true);
    await refreshWith(server, t1.refresh).expect(204);
  });

});
