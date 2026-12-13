import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AUTH_RATE_LIMITS } from '../src/auth/auth-rate-limit.js';
import { PasswordHasher } from '../src/auth/password-hasher.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp, setCookies } from './support/app.js';
import { PW, register } from './support/auth.js';
import { resetDatabase } from './support/db.js';

const LOGIN_IP = AUTH_RATE_LIMITS.login.default.limit;
const LOGIN_EMAIL = AUTH_RATE_LIMITS.login.email.limit;
const REGISTER = AUTH_RATE_LIMITS.register.default.limit;
const REFRESH = AUTH_RATE_LIMITS.refresh.default.limit;
const LOGOUT = AUTH_RATE_LIMITS.logout.default.limit;

interface Ctx {
  app: INestApplication<App>;
  server: App;
  prisma: PrismaService;
}

async function withApp(
  options: Parameters<typeof createTestApp>[0],
  fn: (ctx: Ctx) => Promise<void>,
): Promise<void> {
  const { app, prisma, server } = await createTestApp(options);
  try {
    await resetDatabase(prisma);
    await fn({ app, prisma, server });
  } finally {
    await app.close();
  }
}

const login = (server: App, email: string, password: string, ip?: string) => {
  const req = request(server).post('/v1/auth/login').send({ email, password });
  return ip ? req.set('X-Forwarded-For', ip) : req;
};

function expectTooManyRequests(res: request.Response, path: string): void {
  expect(res.status).toBe(429);
  expect(res.body).toMatchObject({
    statusCode: 429,
    error: 'TOO_MANY_REQUESTS',
    message: 'Too many requests, try again later',
    path,
  });
  expect(setCookies(res)).toEqual([]);
}

describe('Auth rate limits (e2e)', () => {
  it('AC-T1 the 11th login from one IP within the window is 429 even with the right password; no hashing, no cookies', async () => {
    await withApp({ throttle: true }, async ({ app, server }) => {
      await register(server, 'alice@acme.test');
      const verify = vi.spyOn(app.get(PasswordHasher), 'verify');
      for (let i = 0; i < LOGIN_IP; i++) {
        const res = await login(server, 'alice@acme.test', i % 2 ? 'wrong password' : PW);
        expect([200, 401]).toContain(res.status);
      }
      verify.mockClear();

      const res = await login(server, 'alice@acme.test', PW);

      expectTooManyRequests(res, '/v1/auth/login');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(60);
      expect(verify).not.toHaveBeenCalled();
    });
  });

  it('AC-T1 invalid bodies count too (the guard runs before validation)', async () => {
    await withApp({ throttle: true }, async ({ server }) => {
      for (let i = 0; i < LOGIN_IP; i++) await request(server).post('/v1/auth/login').send({}).expect(400);
      expectTooManyRequests(await request(server).post('/v1/auth/login').send({}), '/v1/auth/login');
    });
  });

  it('AC-T2 the email limit holds across IPs, ignores case and spaces, and does not touch other emails', async () => {
    await withApp({ throttle: true, env: { TRUST_PROXY: '1' } }, async ({ server }) => {
      const variants = ['alice@acme.test', 'ALICE@acme.test', '  Alice@Acme.test  '];
      for (let i = 0; i < LOGIN_EMAIL; i++) {
        const res = await login(server, variants[i % variants.length]!, 'wrong password', `10.0.0.${i + 1}`);
        expect(res.status).toBe(401);
      }

      const blocked = await login(server, 'alice@acme.test', 'wrong password', '10.0.1.1');
      expectTooManyRequests(blocked, '/v1/auth/login');
      // The standard header carries the wait; the email counter itself is never exposed (security review #3).
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(900);
      expect(Object.keys(blocked.headers).filter((h) => h.includes('-email'))).toEqual([]);

      expect((await login(server, 'bob@acme.test', 'wrong password', '10.0.1.1')).status).toBe(401);
    });
  });

  it('AC-T2 the email counter ignores padding: 300 spaces around the address still count (security review #1)', async () => {
    await withApp({ throttle: true, env: { TRUST_PROXY: '1' } }, async ({ server }) => {
      const padded = `${' '.repeat(300)}Victim@Example.com`; // raw length <= 320: accepted by the schema
      const variants = ['victim@example.com', padded, ' Victim@Example.com\t', 'VICTIM@example.com'];
      for (let i = 0; i < LOGIN_EMAIL; i++) {
        const res = await login(server, variants[i % variants.length]!, 'wrong password', `10.0.0.${i + 1}`);
        expect(res.status).toBe(401);
      }
      expectTooManyRequests(await login(server, 'victim@example.com', 'wrong password', '10.0.1.1'), '/v1/auth/login');
      expectTooManyRequests(await login(server, ` ${'Victim@Example.com'}  `, 'wrong password', '10.0.1.2'), '/v1/auth/login');
    });
  });

  it('a raw email over 320 characters is a 400 (it cannot hide an address from the email counter)', async () => {
    await withApp({ throttle: true, env: { TRUST_PROXY: '1' } }, async ({ server }) => {
      const padded = `${' '.repeat(400)}victim@example.com`;
      const res = await login(server, padded, 'wrong password', '10.0.0.1');
      expect(res.status).toBe(400);
      await request(server).post('/v1/auth/register').send({ email: padded, password: PW }).expect(400);
    });
  });

  it('AC-T1 an IP block also sends the standard Retry-After and no *-email headers', async () => {
    await withApp({ throttle: true }, async ({ server }) => {
      for (let i = 0; i < LOGIN_IP; i++) await login(server, 'a@acme.test', 'wrong password');
      const res = await login(server, 'a@acme.test', 'wrong password');
      expectTooManyRequests(res, '/v1/auth/login');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Object.keys(res.headers).filter((h) => h.includes('-email'))).toEqual([]);
    });
  });

  it('AC-T3 the 11th register from one IP within an hour is 429 and creates no user', async () => {
    await withApp({ throttle: true }, async ({ server, prisma }) => {
      for (let i = 0; i < REGISTER; i++) {
        await request(server).post('/v1/auth/register').send({ email: `u${i}@acme.test`, password: PW }).expect(201);
      }
      const res = await request(server).post('/v1/auth/register').send({ email: 'late@acme.test', password: PW });
      expectTooManyRequests(res, '/v1/auth/register');
      expect(await prisma.user.count()).toBe(REGISTER);
    });
  });

  it('AC-T4 the 31st refresh and the 31st logout from one IP within a minute are 429', async () => {
    await withApp({ throttle: true }, async ({ server }) => {
      for (let i = 0; i < REFRESH; i++) await request(server).post('/v1/auth/refresh').expect(401);
      expectTooManyRequests(await request(server).post('/v1/auth/refresh'), '/v1/auth/refresh');

      for (let i = 0; i < LOGOUT; i++) await request(server).post('/v1/auth/logout').expect(204);
      expectTooManyRequests(await request(server).post('/v1/auth/logout'), '/v1/auth/logout');
    });
  });

  it('AC-T5 counters are per route; me, /health, /ready and /docs-json are not limited and carry no rate-limit headers', async () => {
    await withApp({ throttle: true }, async ({ server }) => {
      for (let i = 0; i < LOGIN_IP; i++) await login(server, 'nobody@acme.test', 'wrong password');
      expectTooManyRequests(await login(server, 'nobody@acme.test', 'wrong password'), '/v1/auth/login');

      await request(server).post('/v1/auth/refresh').expect(401);
      await request(server).post('/v1/auth/register').send({ email: 'alice@acme.test', password: PW }).expect(201);

      for (const path of ['/v1/auth/me', '/health', '/ready', '/docs-json']) {
        for (let i = 0; i < LOGIN_IP + 5; i++) {
          const res = await request(server).get(path);
          expect(res.status, path).not.toBe(429);
          expect(Object.keys(res.headers).filter((h) => h.startsWith('x-ratelimit') || h.startsWith('retry-after')), path).toEqual([]);
        }
      }
    });
  });

  it('AC-T5 login exposes only the IP counter headers, never the email counter', async () => {
    await withApp({ throttle: true }, async ({ server }) => {
      const res = await login(server, 'a@acme.test', 'wrong password');
      expect(res.headers['x-ratelimit-limit']).toBe(String(LOGIN_IP));
      expect(Object.keys(res.headers).filter((h) => h.includes('-email'))).toEqual([]);
    });
  });

  it('AC-T5 rate-limited routes expose the standard headers', async () => {
    await withApp({ throttle: true }, async ({ server }) => {
      const res = await request(server).post('/v1/auth/refresh');
      expect(res.headers['x-ratelimit-limit']).toBe(String(REFRESH));
      expect(res.headers['x-ratelimit-remaining']).toBe(String(REFRESH - 1));
    });
  });

  it('AC-T6 with TRUST_PROXY=0 a spoofed X-Forwarded-For does not give a fresh counter', async () => {
    await withApp({ throttle: true }, async ({ server }) => {
      for (let i = 0; i < LOGIN_IP; i++) await login(server, `u${i}@acme.test`, 'wrong password', `10.0.0.${i + 1}`);
      expectTooManyRequests(await login(server, 'u99@acme.test', 'wrong password', '10.0.9.9'), '/v1/auth/login');
    });
  });

  it('with TRUST_PROXY=1 different forwarded IPs have separate counters', async () => {
    await withApp({ throttle: true, env: { TRUST_PROXY: '1' } }, async ({ server }) => {
      for (let i = 0; i < LOGIN_IP; i++) await login(server, `u${i}@acme.test`, 'wrong password', '10.0.0.1');
      expectTooManyRequests(await login(server, 'x@acme.test', 'wrong password', '10.0.0.1'), '/v1/auth/login');
      expect((await login(server, 'x@acme.test', 'wrong password', '10.0.0.2')).status).toBe(401);
    });
  });

  it('the shared test app (throttle off by default) never returns 429', async () => {
    await withApp({}, async ({ server }) => {
      for (let i = 0; i < LOGIN_IP + 5; i++) {
        expect((await login(server, 'nobody@acme.test', 'wrong password')).status).toBe(401);
      }
    });
  });
});
