import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import net from 'node:net';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import type { Env } from '../src/config/env.schema.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { setupApp } from '../src/setup-app.js';

const SECRET_USER = 'secretuser';
const SECRET_PASSWORD = 'secretpass';
const LEAK_MARKERS = [SECRET_USER, SECRET_PASSWORD, 'P2010', "Can't reach", 'ECONNREFUSED', 'at '];

async function createApp(prisma?: PrismaService): Promise<INestApplication<App>> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (prisma) builder = builder.overrideProvider(PrismaService).useValue(prisma);
  const app = (await builder.compile()).createNestApplication<INestApplication<App>>();
  setupApp(app);
  await app.init();
  return app;
}

function prismaFor(url: string): PrismaService {
  return new PrismaService(new ConfigService<Env, true>({ DATABASE_URL: url }));
}

/** A port nobody listens on: bind to 0, then release it. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function expectNotReadyBody(body: Record<string, unknown>, path = '/ready'): void {
  expect(Object.keys(body).sort()).toEqual(['error', 'message', 'path', 'statusCode', 'timestamp']);
  expect(body).toMatchObject({
    statusCode: 503,
    error: 'SERVICE_UNAVAILABLE',
    message: 'Database is not reachable',
    path,
  });
  expect(new Date(body['timestamp'] as string).toISOString()).toBe(body['timestamp']);
}

describe('GET /ready (e2e)', () => {
  describe('database available', () => {
    let app: INestApplication<App>;

    beforeAll(async () => {
      app = await createApp();
    });

    afterAll(async () => {
      await app.close();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('AC4.1 returns 200 {"status":"ok"} anonymously', async () => {
      const res = await request(app.getHttpServer()).get('/ready').expect(200);
      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(res.body).toEqual({ status: 'ok' });
    });

    it('AC5.1 the application talks to the test database', async () => {
      const [{ name }] = await app
        .get(PrismaService)
        .$queryRaw<[{ name: string }]>`SELECT current_database() AS name`;
      const expected = new URL(process.env['TEST_DATABASE_URL']!).pathname.slice(1);
      expect(name).toBe(expected);
      expect(name.endsWith('_test')).toBe(true);
    });

    it('AC4.5 recovers without a restart after a failed check', async () => {
      const prisma = app.get(PrismaService);
      vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('down'));
      expectNotReadyBody((await request(app.getHttpServer()).get('/ready').expect(503)).body);
      await request(app.getHttpServer()).get('/ready').expect(200).expect({ status: 'ok' });
    });

    it('AC4.7 /health never queries the database', async () => {
      const spy = vi.spyOn(app.get(PrismaService), '$queryRaw').mockRejectedValue(new Error('down'));
      await request(app.getHttpServer()).get('/health').expect(200).expect({ status: 'ok' });
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('database refuses connections (closed port)', () => {
    let app: INestApplication<App>;

    beforeAll(async () => {
      const port = await closedPort();
      // app.init() must not fail without a database (AC4.6)
      app = await createApp(
        prismaFor(`postgresql://${SECRET_USER}:${SECRET_PASSWORD}@127.0.0.1:${port}/nowhere`),
      );
    });

    afterAll(async () => {
      await app.close();
    });

    it('AC4.2 / AC4.3 returns a sanitized 503', async () => {
      const res = await request(app.getHttpServer()).get('/ready').expect(503);
      expectNotReadyBody(res.body);
      const text = JSON.stringify(res.body);
      for (const marker of LEAK_MARKERS) expect(text).not.toContain(marker);
      expect(text).not.toContain('127.0.0.1');
      expect(text).not.toContain(':' + new URL(process.env['DATABASE_URL']!).port + '/');
    });

    it('AC4.6 the app starts without a database: /health is 200, /ready is 503', async () => {
      await request(app.getHttpServer()).get('/health').expect(200).expect({ status: 'ok' });
      await request(app.getHttpServer()).get('/ready').expect(503);
    });
  });

  describe('database accepts the connection but never answers (black hole)', () => {
    let app: INestApplication<App>;
    let server: net.Server;
    const sockets = new Set<net.Socket>();

    beforeAll(async () => {
      server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on('error', () => undefined);
        socket.on('close', () => sockets.delete(socket));
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as net.AddressInfo;
      app = await createApp(prismaFor(`postgresql://u:p@127.0.0.1:${port}/nowhere`));
    });

    afterAll(async () => {
      await app.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('AC4.4 answers 503 within 3 seconds', async () => {
      const started = Date.now();
      const res = await request(app.getHttpServer()).get('/ready').expect(503);
      expect(Date.now() - started).toBeLessThan(3_000);
      expectNotReadyBody(res.body);
    });
  });
});
