import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import request from 'supertest';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createTenantFixture, type TenantFixture, workspaceRequest } from './support/tenancy.js';

const ERROR_KEYS = ['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp'];

/** CRM-035: write rate limit per user and per-workspace quota. */
describe('write limits (CRM-035)', () => {
  describe('rate limit', () => {
    let app: INestApplication<App>;
    let server: App;
    let prisma: PrismaService;
    let fx: TenantFixture;

    beforeAll(async () => {
      ({ app, prisma, server } = await createTestApp({ throttle: true, env: { WRITE_RATE_LIMIT: '5', WRITE_RATE_WINDOW_SECONDS: '60' } }));
      await resetDatabase(prisma);
      fx = await createTenantFixture(server, prisma);
    });
    afterAll(async () => {
      await fx.cleanup();
      await app.close();
    });

    const post = (actor: keyof TenantFixture['actors'], i: number) =>
      workspaceRequest(server, fx.actors[actor], 'post', fx.A.id, '/companies').send({ name: `Co ${actor} ${i}` });

    it('AC9 the 6th write of a user is a 429 in the standard error format with Retry-After; reads, other users and auth are not affected', async () => {
      for (let i = 1; i <= 5; i++) await post('memberA', i).expect(201);
      const res = await post('memberA', 6).expect(429);
      expect(Object.keys(res.body).sort()).toEqual(ERROR_KEYS);
      expect(res.body).toMatchObject({ statusCode: 429, error: 'TOO_MANY_REQUESTS', message: 'Too many requests, try again later' });
      expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      // PATCH/DELETE of the same user are counted too
      const created = await prisma.company.findFirstOrThrow({ where: { workspaceId: fx.A.id } });
      await workspaceRequest(server, fx.actors.memberA, 'delete', fx.A.id, `/companies/${created.id}`).expect(429);
      // reads are not counted
      await workspaceRequest(server, fx.actors.memberA, 'get', fx.A.id, '/companies').expect(200);
      // another user has their own counter
      await post('adminA', 1).expect(201);
      // auth routes are outside this limit (own limits)
      await request(server).post('/v1/auth/logout').expect((r) => expect(r.status).not.toBe(429));
    });

    it('AC9 user-level POST /v1/workspaces is counted per user as well', async () => {
      for (let i = 1; i <= 5; i++) {
        await request(server).post('/v1/workspaces').set('Cookie', fx.actors.outsider.cookie).send({ name: `W${i}` }).expect(201);
      }
      await request(server).post('/v1/workspaces').set('Cookie', fx.actors.outsider.cookie).send({ name: 'W6' }).expect(429);
    });

    it('an unauthenticated write is still a 401, not a 429', async () => {
      for (let i = 0; i < 7; i++) await workspaceRequest(server, null, 'post', fx.A.id, '/companies').send({ name: 'x' }).expect(401);
    });
  });

  describe('quota', () => {
    let app: INestApplication<App>;
    let server: App;
    let prisma: PrismaService;
    let fx: TenantFixture;

    beforeAll(async () => {
      ({ app, prisma, server } = await createTestApp({ env: { QUOTA_COMPANIES: '2', QUOTA_CONTACTS: '2', QUOTA_TASKS: '2' } }));
      await resetDatabase(prisma);
      fx = await createTenantFixture(server, prisma);
    });
    afterAll(async () => {
      await fx.cleanup();
      await app.close();
    });

    const api = (path: string, ws = fx.A.id) => workspaceRequest(server, fx.actors.memberA, 'post', ws, path);

    it.each([
      ['companies', '/companies', (i: number) => ({ name: `C${i}` })],
      ['contacts', '/contacts', (i: number) => ({ firstName: `F${i}` })],
      ['tasks', '/tasks', (i: number) => ({ title: `T${i}` })],
    ] as const)('AC11 %s: at the limit POST is a 409; a soft delete frees room; another workspace is unaffected', async (resource, path, body) => {
      await api(path).send(body(1)).expect(201);
      const second = await api(path).send(body(2)).expect(201);
      const res = await api(path).send(body(3)).expect(409);
      expect(Object.keys(res.body).sort()).toEqual(ERROR_KEYS);
      expect(res.body.message).toBe(`Workspace limit reached: at most 2 ${resource}`);

      await workspaceRequest(server, fx.actors.adminA, 'delete', fx.A.id, `${path}/${second.body.id}`).expect(204);
      await api(path).send(body(4)).expect(201); // room again
      // restoring the deleted one now would exceed the limit
      await workspaceRequest(server, fx.actors.adminA, 'post', fx.A.id, `${path}/${second.body.id}/restore`).expect(409);
      // workspace B has its own counter
      await workspaceRequest(server, fx.actors.ownerB, 'post', fx.B.id, path).send(body(1)).expect(201);
    });
  });
});
