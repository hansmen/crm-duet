import { ThrottlerStorage } from '@nestjs/throttler';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PasswordHasher } from '../src/auth/password-hasher.js';
import { AUTH_RATE_LIMITS } from '../src/auth/auth-rate-limit.js';
import { RedisThrottlerStorage } from '../src/rate-limit/redis-throttler-storage.js';
import { RATE_LIMIT_UNAVAILABLE_MESSAGE } from '../src/rate-limit/storage-failure.js';
import { captureLogs, createTestApp, type TestApp } from './support/app.js';
import { cookieHeader, PW, register } from './support/auth.js';
import { resetDatabase } from './support/db.js';

const URL = process.env['REDIS_URL'] ?? 'redis://127.0.0.1:6379';
const LOGIN_IP = AUTH_RATE_LIMITS.login.default.limit;

/** An API instance whose throttler storage is Redis (RATE_LIMIT_STORAGE=redis), under `prefix`, or an unreachable Redis. */
const instance = (prefix: string, url = URL, env: Record<string, string> = {}): Promise<TestApp> =>
  createTestApp({
    throttle: true,
    env,
    overrides: (b) => b.overrideProvider(ThrottlerStorage).useValue(new RedisThrottlerStorage({ url, prefix, timeoutMs: 300 })),
  });

const loginWrong = (server: App) => request(server).post('/v1/auth/login').send({ email: 'nobody@acme.test', password: 'wrong password' });

/** CRM-047: throttler counters in Redis (shared by instances) and the behaviour when Redis is unavailable. */
describe('Rate limits on Redis storage (CRM-047)', () => {
  describe('shared counters', () => {
    const prefix = `crm-test-${randomBytes(4).toString('hex')}`;
    let a: TestApp;
    let b: TestApp;
    beforeAll(async () => {
      a = await instance(prefix, URL, { WRITE_RATE_LIMIT: '3', WRITE_RATE_WINDOW_SECONDS: '60' });
      b = await instance(prefix, URL, { WRITE_RATE_LIMIT: '3', WRITE_RATE_WINDOW_SECONDS: '60' });
      await resetDatabase(a.prisma);
    });
    afterAll(async () => {
      await a.app.close();
      await b.app.close();
    });

    it('the login limit of an IP is shared by two instances: 10 attempts on A, the 11th on B is a 429 with Retry-After', async () => {
      for (let i = 0; i < LOGIN_IP; i++) await loginWrong(a.server).expect(401);
      const res = await loginWrong(b.server);
      expect(res.status).toBe(429);
      expect(res.body).toMatchObject({ statusCode: 429, error: 'TOO_MANY_REQUESTS', message: 'Too many requests, try again later' });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('the write limit of a user is shared by two instances: 3 writes on A, the 4th on B is a 429; reads are free', async () => {
      const user = await register(a.server, `writer-${randomBytes(4).toString('hex')}@acme.test`);
      const cookie = cookieHeader(user);
      for (let i = 1; i <= 3; i++) await request(a.server).post('/v1/workspaces').set('Cookie', cookie).send({ name: `W${i}` }).expect(201);
      const blocked = await request(b.server).post('/v1/workspaces').set('Cookie', cookie).send({ name: 'W4' });
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      await request(b.server).get('/v1/workspaces').set('Cookie', cookie).expect(200);
    });
  });

  describe('Redis unavailable', () => {
    let app: TestApp;
    let user: Awaited<ReturnType<typeof register>>;
    const userEmail = `real-${randomBytes(4).toString('hex')}@acme.test`;
    beforeAll(async () => {
      app = await instance(`crm-test-${randomBytes(4).toString('hex')}`, 'redis://127.0.0.1:1');
      await resetDatabase(app.prisma);
      // the user is created by a healthy app (register is fail-closed on the broken one) in the same database
      const healthy = await createTestApp();
      try {
        user = await register(healthy.server, userEmail);
      } finally {
        await healthy.app.close();
      }
    });
    afterAll(() => app.app.close());

    const expect503 = (res: request.Response, path: string) => {
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ statusCode: 503, error: 'SERVICE_UNAVAILABLE', message: RATE_LIMIT_UNAVAILABLE_MESSAGE, path });
    };

    it('write limit fails OPEN: the write succeeds and the outage is logged once', async () => {
      const logs = captureLogs(vi);
      try {
        for (let i = 1; i <= 4; i++) await request(app.server).post('/v1/workspaces').set('Cookie', cookieHeader(user)).send({ name: `W${i}` }).expect(201);
        const lines = logs.text().split('\n').filter((l) => l.includes('Rate limit storage unavailable for writes'));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('failing open');
      } finally {
        logs.restore();
      }
    });

    it('login fails CLOSED: an existing user with the right password gets 503 (not 200/401) in the standard error format, no cookies', async () => {
      const res = await request(app.server).post('/v1/auth/login').send({ email: userEmail, password: PW });
      expect503(res, '/v1/auth/login');
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('password reset request and confirm fail CLOSED with 503', async () => {
      expect503(await request(app.server).post('/v1/auth/password-reset/request').send({ email: 'a@acme.test' }), '/v1/auth/password-reset/request');
      expect503(
        await request(app.server).post('/v1/auth/password-reset/confirm').send({ token: 'x'.repeat(43), password: PW }),
        '/v1/auth/password-reset/confirm',
      );
    });

    it('register fails CLOSED: 503 for a new and for a taken email alike (no enumeration, no argon2), nothing is created', async () => {
      const hash = vi.spyOn(app.app.get(PasswordHasher), 'hash');
      const fresh = `reg-${randomBytes(4).toString('hex')}@acme.test`;
      expect503(await request(app.server).post('/v1/auth/register').send({ email: fresh, password: PW }), '/v1/auth/register');
      expect503(await request(app.server).post('/v1/auth/register').send({ email: userEmail, password: PW }), '/v1/auth/register');
      expect(hash).not.toHaveBeenCalled();
      expect(await app.prisma.user.count({ where: { email: fresh } })).toBe(0);
      hash.mockRestore();
    });

    it('refresh and logout fail OPEN (their own answers, not 503)', async () => {
      await request(app.server).post('/v1/auth/refresh').expect(401);
      await request(app.server).post('/v1/auth/logout').expect((r) => expect(r.status).not.toBe(503));
    });

    it('a request does not hang: the answer comes within the Redis timeout (+ margin)', async () => {
      const started = Date.now();
      await loginWrong(app.server).expect(503);
      expect(Date.now() - started).toBeLessThan(1500);
    });
  });
});
