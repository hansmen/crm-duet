import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import net from 'node:net';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { Env } from '../src/config/env.schema.js';
import { createAppLogger } from '../src/observability/app-logger.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import {
  cookieHeader,
  PW,
  register,
  type Credentials,
} from './support/auth.js';
import {
  caught,
  dropFailureTriggers,
  installFailureTrigger,
  purgeAuditEvents,
  resetDatabase,
  sqlState,
} from './support/db.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface Line {
  level: string;
  message: string;
  context?: string;
  requestId?: string;
  [key: string]: unknown;
}

interface Raw {
  status: number;
  head: string;
  headers: Record<string, string>;
  body: string;
}

/** A hand-written HTTP/1.1 request: supertest/Node refuse to send most hostile header bytes. */
function rawRequest(
  port: number,
  requestPath: string,
  headerBytes: Buffer,
): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks: Buffer[] = [];
    socket.on('connect', () =>
      socket.write(
        Buffer.concat([
          Buffer.from(
            `GET ${requestPath} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n`,
          ),
          headerBytes,
          Buffer.from('\r\n'),
        ]),
      ),
    );
    socket.on('data', (c: Buffer) => chunks.push(c));
    socket.on('error', reject);
    socket.on('close', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const [head = '', ...rest] = text.split('\r\n\r\n');
      const [statusLine = '', ...headerLines] = head.split('\r\n');
      resolve({
        status: Number(/^HTTP\/1\.1 (\d{3})/.exec(statusLine)?.[1] ?? 0),
        head,
        headers: Object.fromEntries(
          headerLines.map((l) => [
            l.slice(0, l.indexOf(':')).toLowerCase(),
            l.slice(l.indexOf(':') + 1).trim(),
          ]),
        ),
        body: rest.join('\r\n\r\n'),
      });
    });
  });
}

/** A port nobody listens on. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('observability QA gaps (CRM-048)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let port: number;
  let written: string[];

  const text = (): string => written.join('');
  const lines = (): Line[] =>
    text()
      .split('\n')
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l) as Line);
  const accessLines = (): Line[] =>
    lines().filter((l) => l.context === 'HttpAccess');
  const capture = (): void => {
    written = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(
      (chunk: unknown) => (written.push(String(chunk)), true),
    );
    vi.spyOn(process.stderr, 'write').mockImplementation(
      (chunk: unknown) => (written.push(String(chunk)), true),
    );
  };
  const ownerWorkspace = async (creds: Credentials): Promise<string> =>
    (
      await prisma.membership.findFirstOrThrow({
        where: { userId: creds.userId },
      })
    ).workspaceId;

  beforeAll(async () => {
    const mute = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    ({ app, prisma, server } = await createTestApp({
      logger: createAppLogger({
        NODE_ENV: 'production',
        LOG_FORMAT: 'json',
        LOG_LEVEL: 'debug',
      }),
    }));
    await app.listen(0, '127.0.0.1');
    port = ((app.getHttpServer() as net.Server).address() as net.AddressInfo)
      .port;
    mute.mockRestore();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    capture();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('hostile X-Request-Id (AC4, AC5)', () => {
    const bytes = (value: string | Buffer): Buffer =>
      Buffer.concat([
        Buffer.from('X-Request-Id: '),
        Buffer.from(value),
        Buffer.from('\r\n'),
      ]);

    it('accepts exactly 128 characters, rejects the 129th, and an empty or whitespace-only value', async () => {
      const ok = 'a'.repeat(128);
      expect(
        (
          await request(server)
            .get('/health')
            .set('X-Request-Id', ok)
            .expect(200)
        ).headers['x-request-id'],
      ).toBe(ok);
      for (const bad of ['a'.repeat(129), ' ', '\t', 'a\tb', 'a b']) {
        const res = await rawRequest(port, '/health', bytes(bad));
        expect(res.status).toBe(200);
        expect(res.headers['x-request-id'], JSON.stringify(bad)).toMatch(UUID);
      }
    });

    it('a CRLF-injected value never becomes a response header, a log field or a second request ID', async () => {
      // a literal (percent-encoded) CRLF is just invalid characters
      const encoded = await rawRequest(
        port,
        '/health',
        bytes('abc%0d%0aSet-Cookie:evil=1'),
      );
      expect(encoded.headers['x-request-id']).toMatch(UUID);
      expect(encoded.headers['set-cookie']).toBeUndefined();
      // a real LF / CR inside the value: the parser either refuses the request or treats it as a new header line
      for (const evil of ['good\nX-Evil: 1', 'good\rX-Evil: 1']) {
        const res = await rawRequest(port, '/health', bytes(evil));
        expect([200, 400], evil).toContain(res.status);
        expect(res.head).not.toMatch(/\r\nX-Evil:/i);
        if (res.status === 200)
          expect(res.headers['x-request-id']).toMatch(/^(good|[0-9a-f-]{36})$/);
      }
      expect(text()).not.toMatch(/Set-Cookie|X-Evil|evil=1/i);
    });

    it('unicode (Cyrillic, emoji, RTL override, fullwidth letters, zero-width space) is replaced by a UUID and never logged', async () => {
      for (const bad of [
        '\u0456d-\u0443',
        'id-\u{1F600}',
        'id\u202Ereversed',
        '\uFF41\uFF42\uFF43',
        'id\u200Bx',
      ]) {
        const res = await rawRequest(
          port,
          '/health',
          bytes(Buffer.from(bad, 'utf8')),
        );
        expect(res.status, bad).toBe(200);
        expect(res.headers['x-request-id'], bad).toMatch(UUID);
      }
      const all = text();
      for (const marker of [
        '\u0456d',
        '\u{1F600}',
        '\u202E',
        '\uFF41',
        '\u200B',
      ])
        expect(all).not.toContain(marker);
    });

    it('a repeated X-Request-Id header is not trusted: one fresh UUID, never the first or the joined value', async () => {
      const res = await rawRequest(
        port,
        '/health',
        Buffer.concat([bytes('first-id'), bytes('second-id')]),
      );
      expect(res.status).toBe(200);
      expect(res.headers['x-request-id']).toMatch(UUID);
      expect(res.head.match(/x-request-id:/gi)).toHaveLength(1);
    });

    it('an invalid ID on an error response: the body and the header carry the same generated UUID, the hostile value is nowhere', async () => {
      const res = await request(server)
        .post('/v1/auth/register')
        .set('X-Request-Id', 'bad id with spaces')
        .send({ email: 'nope' })
        .expect(400);
      const id = res.headers['x-request-id'] as string;
      expect(id).toMatch(UUID);
      expect((res.body as { requestId: string }).requestId).toBe(id);
      expect(JSON.stringify(res.body)).not.toContain('bad id');
      expect(text()).not.toContain('bad id');
      expect(accessLines().at(-1)).toMatchObject({
        requestId: id,
        status: 400,
      });
    });

    it('the same ID is in the header and the error body for 401, 403 and 404 as well', async () => {
      const creds = await register(server, 'owner@acme.test');
      const workspaceId = await ownerWorkspace(creds);
      const anonymous = await request(server)
        .get(`/v1/workspaces/${workspaceId}/companies`)
        .set('X-Request-Id', 'rid-401')
        .expect(401);
      const outsider = await register(server, 'outsider@acme.test');
      const notMember = await request(server)
        .get(`/v1/workspaces/${workspaceId}/companies`)
        .set('Cookie', cookieHeader(outsider))
        .set('X-Request-Id', 'rid-404')
        .expect(404);
      const crossOrigin = await request(server)
        .post('/v1/auth/logout')
        .set('Cookie', cookieHeader(creds))
        .set('Origin', 'https://evil.example')
        .set('X-Request-Id', 'rid-403');
      for (const [res, id] of [
        [anonymous, 'rid-401'],
        [notMember, 'rid-404'],
        [crossOrigin, 'rid-403'],
      ] as const) {
        expect(res.headers['x-request-id']).toBe(id);
        if (res.status >= 400)
          expect((res.body as { requestId?: string }).requestId).toBe(id);
      }
    });
  });

  describe('the request ID stays out of success bodies', () => {
    it('/health, /ready, register, a list and a create answer without requestId in the body (it is a header only)', async () => {
      const id = 'rid-success-body-1';
      const bodies: string[] = [];
      bodies.push(
        JSON.stringify(
          (
            await request(server)
              .get('/health')
              .set('X-Request-Id', id)
              .expect(200)
          ).body,
        ),
      );
      bodies.push(
        JSON.stringify(
          (
            await request(server)
              .get('/ready')
              .set('X-Request-Id', id)
              .expect(200)
          ).body,
        ),
      );
      const reg = await request(server)
        .post('/v1/auth/register')
        .set('X-Request-Id', id)
        .send({ email: 'a@acme.test', password: PW })
        .expect(201);
      expect(reg.headers['x-request-id']).toBe(id);
      bodies.push(JSON.stringify(reg.body));
      const cookies = (reg.headers['set-cookie'] as unknown as string[])
        .map((c) => c.split(';')[0]!)
        .join('; ');
      const workspaceId = (
        await prisma.membership.findFirstOrThrow({
          where: { user: { email: 'a@acme.test' } },
        })
      ).workspaceId;
      bodies.push(
        JSON.stringify(
          (
            await request(server)
              .get(`/v1/workspaces/${workspaceId}/companies`)
              .set('Cookie', cookies)
              .set('X-Request-Id', id)
              .expect(200)
          ).body,
        ),
      );
      bodies.push(
        JSON.stringify(
          (
            await request(server)
              .post(`/v1/workspaces/${workspaceId}/companies`)
              .set('Cookie', cookies)
              .set('X-Request-Id', id)
              .send({ name: 'Acme' })
              .expect(201)
          ).body,
        ),
      );
      for (const body of bodies) {
        expect(body).not.toContain(id);
        expect(body).not.toMatch(/requestId/i);
      }
    });
  });

  describe('access log content (AC7)', () => {
    it('a request with an e-mail in the query, path-like secrets, cookies and a JSON body logs only the whitelisted fields', async () => {
      const creds = await register(server, 'owner@acme.test');
      const workspaceId = await ownerWorkspace(creds);
      written.length = 0;
      await request(server)
        .get(
          `/v1/workspaces/${workspaceId}/companies?q=owner@acme.test&token=tok_SECRET123&page=2`,
        )
        .set('Cookie', `${cookieHeader(creds)}; tracking=cookie-value-xyz`)
        .set('X-Forwarded-For', '203.0.113.9')
        .set('User-Agent', 'agent-with-secret/9')
        .expect(200);
      await request(server)
        .post('/v1/auth/login')
        .query({ email: 'owner@acme.test' })
        .send({ email: 'owner@acme.test', password: PW })
        .expect(200);
      const access = accessLines();
      expect(access).toHaveLength(2);
      for (const line of access) {
        expect(Object.keys(line).sort()).toEqual(
          expect.arrayContaining([
            'context',
            'durationMs',
            'level',
            'message',
            'method',
            'requestId',
            'route',
            'status',
          ]),
        );
        for (const key of Object.keys(line)) {
          expect(
            [
              'context',
              'durationMs',
              'level',
              'message',
              'method',
              'pid',
              'requestId',
              'route',
              'status',
              'timestamp',
              'userId',
              'workspaceId',
            ],
            key,
          ).toContain(key);
        }
      }
      expect(text()).not.toMatch(
        /owner@acme|tok_SECRET123|cookie-value-xyz|203\.0\.113\.9|agent-with-secret|page=2|access_token|refresh_token|owner%40/,
      );
      expect(text()).not.toContain(PW);
      expect(text()).not.toContain(creds.access);
      expect(text()).not.toContain(creds.refresh);
    });
  });

  describe('error log of a Prisma error (AC11)', () => {
    it('a database failure during register logs class and codes only: no e-mail, password, SQL, params, stack or raw message', async () => {
      await installFailureTrigger(prisma, 'memberships');
      try {
        const res = await request(server)
          .post('/v1/auth/register')
          .send({ email: 'leaky.person@acme.test', password: PW })
          .expect(500);
        expect(JSON.stringify(res.body)).not.toMatch(
          /leaky|forced failure|INSERT|prisma/i,
        );
      } finally {
        await dropFailureTriggers(prisma);
      }
      const errors = lines().filter((l) => l.level === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0]!.message).toMatch(
        /^Prisma error: PrismaClient\w+( [\w.]+=\w+)*$/,
      );
      expect(errors[0]).not.toHaveProperty('stack');
      expect(text()).not.toMatch(
        /leaky|acme\.test|forced failure|INSERT INTO|memberships|\$1|correct horse|\n\s+at /,
      );
      expect(text()).not.toContain(PW);
    });
  });

  describe('audit guard, beyond the integration test (AC21-AC23)', () => {
    it('the retention setting is transaction-local: after the job-style purge a plain DELETE/TRUNCATE fails again; "off" does not unlock', async () => {
      const creds = await register(server, 'owner@acme.test');
      const workspaceId = await ownerWorkspace(creds);
      await prisma.company.create({ data: { workspaceId, name: 'Acme' } });
      expect(await purgeAuditEvents(prisma, workspaceId)).toBeGreaterThan(0);
      await prisma.company.create({ data: { workspaceId, name: 'Again' } });
      expect(
        sqlState(
          await caught(() => prisma.$executeRaw`DELETE FROM audit_events`),
        ),
      ).toBe('23001');
      expect(
        sqlState(
          await caught(() => prisma.$executeRaw`TRUNCATE TABLE audit_events`),
        ),
      ).toBe('23001');
      for (const value of ['off', '', 'ON ', 'true']) {
        const err = await caught(() =>
          prisma.$transaction([
            prisma.$executeRaw`SELECT set_config('crm.audit_purge', ${value}, true)`,
            prisma.$executeRaw`DELETE FROM audit_events`,
          ]),
        );
        expect(sqlState(err), JSON.stringify(value)).toBe('23001');
      }
      const [{ n }] = await prisma.$queryRaw<
        [{ n: number }]
      >`SELECT count(*)::int AS n FROM audit_events WHERE workspace_id = ${workspaceId}::uuid`;
      expect(n).toBeGreaterThan(0);
    });

    it('deleting a workspace through the cascade works even when its members acted (events with an actor); a leftover row elsewhere survives', async () => {
      const a = await register(server, 'a@acme.test');
      const b = await register(server, 'b@acme.test');
      const wsA = await ownerWorkspace(a);
      const wsB = await ownerWorkspace(b);
      const created = await request(server)
        .post(`/v1/workspaces/${wsA}/companies`)
        .set('Cookie', cookieHeader(a))
        .send({ name: 'Acme' })
        .expect(201);
      expect(created.body).toHaveProperty('id');
      await request(server)
        .post(`/v1/workspaces/${wsB}/companies`)
        .set('Cookie', cookieHeader(b))
        .send({ name: 'Other' })
        .expect(201);
      const count = async (ws: string): Promise<number> =>
        (
          await prisma.$queryRaw<
            [{ n: number }]
          >`SELECT count(*)::int AS n FROM audit_events WHERE workspace_id = ${ws}::uuid`
        )[0].n;
      expect(await count(wsA)).toBeGreaterThan(0);
      await prisma.workspace.delete({ where: { id: wsA } });
      expect(await count(wsA)).toBe(0);
      expect(await count(wsB)).toBeGreaterThan(0);
    });

    it('PUT stages/order through the API writes no audit event; renaming a stage through the API does', async () => {
      const creds = await register(server, 'owner@acme.test');
      const workspaceId = await ownerWorkspace(creds);
      const pipeline = await prisma.pipeline.findFirstOrThrow({
        where: { workspaceId, deletedAt: null },
      });
      const stages = await prisma.stage.findMany({
        where: { pipelineId: pipeline.id, deletedAt: null },
        orderBy: { position: 'asc' },
      });
      expect(stages.length).toBeGreaterThan(2);
      const stageEvents = async (): Promise<number> =>
        (
          await prisma.$queryRaw<
            [{ n: number }]
          >`SELECT count(*)::int AS n FROM audit_events WHERE workspace_id = ${workspaceId}::uuid AND entity_type = 'stage'`
        )[0].n;
      const before = await stageEvents();
      const url = `/v1/workspaces/${workspaceId}/pipelines/${pipeline.id}/stages`;
      await request(server)
        .put(`${url}/order`)
        .set('Cookie', cookieHeader(creds))
        .send({ stageIds: [...stages].reverse().map((s) => s.id) })
        .expect(200);
      expect(
        (
          await prisma.stage.findMany({
            where: { pipelineId: pipeline.id, deletedAt: null },
            orderBy: { position: 'asc' },
          })
        ).map((s) => s.id),
      ).toEqual([...stages].reverse().map((s) => s.id));
      expect(await stageEvents()).toBe(before);
      await request(server)
        .patch(`${url}/${stages[0]!.id}`)
        .set('Cookie', cookieHeader(creds))
        .send({ name: 'Renamed by QA' })
        .expect(200);
      expect(await stageEvents()).toBe(before + 1);
    });
  });

  describe('idempotency replay keeps the stored status (AC24)', () => {
    it('the replay answers with the status stored in the row, not a hard-coded 201; the body is the stored one', async () => {
      const creds = await register(server, 'owner@acme.test');
      const workspaceId = await ownerWorkspace(creds);
      const url = `/v1/workspaces/${workspaceId}/companies`;
      const first = await request(server)
        .post(url)
        .set('Cookie', cookieHeader(creds))
        .set('Idempotency-Key', 'qa-status-1')
        .send({ name: 'Acme' })
        .expect(201);
      const [row] = await prisma.$queryRaw<
        { response_status: number | null }[]
      >`SELECT response_status FROM idempotency_keys`;
      expect(row?.response_status).toBe(201);
      await prisma.$executeRaw`UPDATE idempotency_keys SET response_status = 200`;
      const replay = await request(server)
        .post(url)
        .set('Cookie', cookieHeader(creds))
        .set('Idempotency-Key', 'qa-status-1')
        .send({ name: 'Acme' })
        .expect(200);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(first.body);
      expect(await prisma.company.count({ where: { workspaceId } })).toBe(1);
    });
  });

  describe('readiness with BOTH dependencies down (AC15, AC16, AC17)', () => {
    let down: Awaited<ReturnType<typeof createTestApp>>;
    let readyLog: string;

    beforeAll(async () => {
      const dbPort = await closedPort();
      const redisPort = await closedPort();
      const prismaDown = new PrismaService(
        new ConfigService<Env, true>({
          DATABASE_URL: `postgresql://dbuser:dbsecret@127.0.0.1:${dbPort}/nowhere`,
        }),
      );
      down = await createTestApp({
        logger: createAppLogger({
          NODE_ENV: 'production',
          LOG_FORMAT: 'json',
          LOG_LEVEL: 'debug',
        }),
        queue: {
          redisUrl: `redis://:redissecret@127.0.0.1:${redisPort}`,
          workerEnabled: false,
        },
        overrides: (b) =>
          b.overrideProvider(PrismaService).useValue(prismaDown),
      });
    });
    afterAll(async () => {
      await down.app.close();
    });

    it('/ready is a sanitized 503 {database: down, redis: down} within 3 s with the request ID header; /health stays 200', async () => {
      written.length = 0;
      const started = Date.now();
      const res = await request(down.server)
        .get('/ready')
        .set('X-Request-Id', 'rid-ready-down')
        .expect(503);
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(res.body).toEqual({
        status: 'error',
        checks: { database: 'down', redis: 'down' },
      });
      expect(res.headers['x-request-id']).toBe('rid-ready-down');
      await request(down.server)
        .get('/health')
        .expect(200)
        .expect({ status: 'ok' });
      readyLog = text();
      expect(readyLog).not.toMatch(
        /dbuser|dbsecret|redissecret|redis:\/\/|postgresql:\/\//,
      );
    });

    it('the readiness warning logs no raw Prisma message (CRM-030: class and codes only)', async () => {
      written.length = 0;
      await request(down.server).get('/ready').expect(503);
      // BUG: ReadinessService logs err.message verbatim (src/health/readiness.service.ts:82-83): host, port, query text.
      expect(text()).not.toMatch(
        /Invalid `prisma|Can't reach database server|127\.0\.0\.1|ECONNREFUSED/,
      );
    });
  });
});
