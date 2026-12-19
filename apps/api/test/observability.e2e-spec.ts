import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createAppLogger } from '../src/observability/app-logger.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { cookieHeader, login, PW, register } from './support/auth.js';
import { dropFailureTriggers, installFailureTrigger, resetDatabase } from './support/db.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface Line {
  level: string;
  message: string;
  context?: string;
  requestId?: string;
  [key: string]: unknown;
}

describe('observability (CRM-048, e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let written: string[];

  /** Every JSON line the app logged since the last call. */
  const lines = (): Line[] =>
    written
      .join('')
      .split('\n')
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l) as Line);
  const accessLines = (): Line[] => lines().filter((l) => l.context === 'HttpAccess');

  beforeAll(async () => {
    const mute = vi.spyOn(process.stdout, 'write').mockImplementation(() => true); // Nest's route-mapping lines at start
    ({ app, prisma, server } = await createTestApp({
      logger: createAppLogger({ NODE_ENV: 'production', LOG_FORMAT: 'json', LOG_LEVEL: 'debug' }),
    }));
    mute.mockRestore();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    written = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => (written.push(String(chunk)), true));
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => (written.push(String(chunk)), true));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('request IDs', () => {
    it('AC3 a request without X-Request-Id gets a UUID in the response header', async () => {
      const res = await request(server).get('/health').expect(200);
      expect(res.headers['x-request-id']).toMatch(UUID);
    });

    it('AC4 a valid inbound X-Request-Id is echoed unchanged', async () => {
      const res = await request(server).get('/health').set('X-Request-Id', 'client-req_1.2:3').expect(200);
      expect(res.headers['x-request-id']).toBe('client-req_1.2:3');
    });

    it.each([['too long', 'x'.repeat(129)], ['with spaces', 'a b c'], ['with a semicolon', 'a;b'], ['non-ASCII', 'caf\u00e9']])(
      'AC5 an invalid inbound ID (%s) is replaced by a generated UUID',
      async (_name, bad) => {
        const res = await request(server).get('/health').set('X-Request-Id', bad).expect(200);
        expect(res.headers['x-request-id']).toMatch(UUID);
        expect(res.headers['x-request-id']).not.toBe(bad);
      },
    );

    it('AC6 the error body carries requestId equal to the header; the other keys are unchanged (400, 404, 500)', async () => {
      const bad = await request(server).post('/v1/auth/register').set('X-Request-Id', 'rid-400').send({ email: 'nope' }).expect(400);
      const missing = await request(server).get('/v1/nothing-here').expect(404);
      await installFailureTrigger(prisma, 'memberships');
      let boom: request.Response;
      try {
        boom = await request(server).post('/v1/auth/register').send({ email: 'a@acme.test', password: PW }).expect(500);
      } finally {
        await dropFailureTriggers(prisma);
      }
      for (const res of [bad, missing, boom]) {
        expect(Object.keys(res.body as object).sort()).toEqual(['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp']);
        expect((res.body as { requestId: string }).requestId).toBe(res.headers['x-request-id']);
      }
      expect((bad.body as { requestId: string }).requestId).toBe('rid-400');
      expect((boom.body as { message: string }).message).toBe('Internal server error');
      // AC11: the 500 is one error line carrying the same ID, in the CRM-030 shape
      const errors = lines().filter((l) => l.level === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ requestId: (boom.body as { requestId: string }).requestId });
      expect(errors[0]!.message).toMatch(/^Prisma error: PrismaClient\w+ code=\w+/);
    });
  });

  describe('access log', () => {
    it('AC7 one line per request: ID, method, route pattern, status, duration, caller; no query, cookie, header or body', async () => {
      const creds = await register(server, 'owner@acme.test');
      written.length = 0;
      const workspaceId = (await prisma.membership.findFirstOrThrow({ where: { userId: creds.userId } })).workspaceId;
      const res = await request(server)
        .get(`/v1/workspaces/${workspaceId}/companies?q=needle-in-query`)
        .set('Cookie', cookieHeader(creds))
        .set('Authorization', 'Bearer should-never-be-logged')
        .set('X-Request-Id', 'rid-access')
        .expect(200);
      expect(res.headers['x-request-id']).toBe('rid-access');
      const access = accessLines();
      expect(access).toHaveLength(1);
      expect(access[0]).toMatchObject({
        level: 'log',
        requestId: 'rid-access',
        method: 'GET',
        route: '/v1/workspaces/:workspaceId/companies',
        status: 200,
        userId: creds.userId,
        workspaceId,
      });
      expect(typeof access[0]!['durationMs']).toBe('number');
      const text = JSON.stringify(access);
      expect(text).not.toMatch(new RegExp(`needle-in-query|should-never-be-logged|${creds.access}|${creds.refresh}|${workspaceId}/companies`));
    });

    it('an unmatched route is logged as "unmatched", never with the raw URL; probes are debug lines', async () => {
      await request(server).get('/v1/secret-path/123?token=abc').expect(404);
      await request(server).get('/health').expect(200);
      const [notFound, health] = accessLines();
      expect(notFound).toMatchObject({ level: 'log', route: 'unmatched', status: 404 });
      expect(JSON.stringify(notFound)).not.toMatch(/secret-path|token=abc/);
      expect(health).toMatchObject({ level: 'debug', route: '/health', status: 200 });
    });
  });

  it('AC8 concurrent requests keep their own ID in the lines the pipeline writes (ALS survives body parsing and awaits)', async () => {
    await installFailureTrigger(prisma, 'memberships');
    const ids = Array.from({ length: 12 }, (_, i) => `rid-${i}`);
    try {
      const responses = await Promise.all(
        ids.map((id, i) => request(server).post('/v1/auth/register').set('X-Request-Id', id).send({ email: `u${i}@acme.test`, password: PW })),
      );
      responses.forEach((res, i) => {
        expect(res.status).toBe(500);
        expect((res.body as { requestId: string }).requestId).toBe(ids[i]);
      });
    } finally {
      await dropFailureTriggers(prisma);
    }
    const errorIds = lines()
      .filter((l) => l.level === 'error')
      .map((l) => l.requestId)
      .sort((a, b) => String(a).localeCompare(String(b)));
    expect(errorIds).toEqual([...ids].sort((a, b) => a.localeCompare(b)));
  });

  it('AC10 failure paths of login and password reset log no password, token or full e-mail', async () => {
    await register(server, 'victim@acme.test');
    written.length = 0;
    await request(server).post('/v1/auth/login').send({ email: 'victim@acme.test', password: 'wrong password!!' }).expect(401);
    await request(server).post('/v1/auth/login').send({ email: 'ghost@acme.test', password: 'wrong password!!' }).expect(401);
    await request(server).post('/v1/auth/password-reset/request').send({ email: 'victim@acme.test' }).expect(202);
    await request(server).post('/v1/auth/password-reset/confirm').send({ token: 'tok_'.padEnd(43, 'Z'), password: 'brand new passphrase' }).expect(400);
    await login(server, 'victim@acme.test');
    const all = written.join('');
    expect(all.length).toBeGreaterThan(0);
    expect(all).not.toMatch(/wrong password|brand new passphrase|tok_ZZZ|victim@acme|ghost@acme/);
    // the access lines of these requests are there, each with its own ID
    expect(accessLines().filter((l) => String(l['route']).startsWith('/v1/auth/')).length).toBeGreaterThanOrEqual(5);
  });
});
