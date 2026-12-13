import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { runSeed, SEED_USERS, USER_ERIN } from '../prisma/seed-data.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp, setCookies } from './support/app.js';
import { resetDatabase } from './support/db.js';

const PW = 'correct horse battery';

describe('auth security (e2e)', () => {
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

  describe('CSRF protection (ADR 0003)', () => {
    it('rejects a cross-origin POST /login with 403 in the common format and no cookie', async () => {
      const res = await request(server)
        .post('/v1/auth/login')
        .set('Origin', 'https://evil.test')
        .set('Sec-Fetch-Site', 'cross-site')
        .send({ email: 'a@acme.test', password: PW })
        .expect(403);
      expect(res.body).toMatchObject({ statusCode: 403, error: 'FORBIDDEN', path: '/v1/auth/login' });
      expect(setCookies(res)).toEqual([]);
    });

    it('rejects a cross-origin POST /register and creates nothing', async () => {
      await request(server)
        .post('/v1/auth/register')
        .set('Origin', 'https://evil.test')
        .set('Sec-Fetch-Site', 'cross-site')
        .send({ email: 'a@acme.test', password: PW })
        .expect(403);
      expect(await prisma.user.count()).toBe(0);
    });

    it('lets a trusted origin (CORS_ORIGIN) through', async () => {
      const origin = (process.env['CORS_ORIGIN'] ?? 'http://localhost:5173').split(',')[0]!.trim();
      await request(server).post('/v1/auth/register').set('Origin', origin).send({ email: 'a@acme.test', password: PW }).expect(201);
      await request(server).post('/v1/auth/login').set('Origin', origin).send({ email: 'a@acme.test', password: PW }).expect(200);
    });

    it('lets a request without an Origin header through (curl, server-to-server)', async () => {
      await request(server).post('/v1/auth/register').send({ email: 'a@acme.test', password: PW }).expect(201);
    });
  });

  describe('global guard', () => {
    it.each(['/health', '/ready', '/docs-json'])('%s stays public', async (path) => {
      await request(server).get(path).expect(200);
    });

    it('protects /v1/auth/me but not register/login', async () => {
      await request(server).get('/v1/auth/me').expect(401);
      await request(server).post('/v1/auth/login').send({ email: 'a@acme.test', password: PW }).expect(401);
    });
  });

  describe('seeded accounts have no password (CRM-004 data)', () => {
    beforeEach(async () => {
      await runSeed(prisma);
    });

    it('AC4.1 nobody can sign in with any of five passwords', async () => {
      for (const { email } of SEED_USERS) {
        for (const password of ['password', 'Password123!', '', 'x'.repeat(128), email]) {
          const res = await request(server).post('/v1/auth/login').send({ email, password });
          expect(res.status, `${email} / ${password.slice(0, 12)}`).toBe(password === '' ? 400 : 401);
          expect(setCookies(res)).toEqual([]);
        }
      }
    });

    it('AC4.2 registering a seeded email is 409 and leaves the data untouched', async () => {
      for (const { email } of SEED_USERS) {
        await request(server).post('/v1/auth/register').send({ email, password: PW }).expect(409);
      }
      const users = await prisma.user.findMany();
      expect(users).toHaveLength(5);
      expect(users.every((u) => u.passwordHash === null)).toBe(true);
      expect(await prisma.workspace.count()).toBe(2);
      expect(await prisma.membership.count()).toBe(6);
      expect(await prisma.session.count()).toBe(0);
    });

    it('AC4.3 the seeded memberships are not reachable without authentication', async () => {
      expect(await prisma.membership.count({ where: { userId: USER_ERIN } })).toBe(2);
      const res = await request(server).get('/v1/auth/me').expect(401);
      expect(JSON.stringify(res.body)).not.toContain('erin@example.test');
    });
  });

  it('documents the three auth endpoints in OpenAPI', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const paths = res.body.paths;
    expect(paths['/v1/auth/register'].post.responses).toHaveProperty('201');
    expect(Object.keys(paths['/v1/auth/register'].post.responses)).toEqual(expect.arrayContaining(['201', '400', '403', '409', '413', '500']));
    expect(Object.keys(paths['/v1/auth/login'].post.responses)).toEqual(expect.arrayContaining(['200', '400', '401', '403', '413']));
    expect(paths['/v1/auth/me'].get.responses).toHaveProperty('200');
    expect(paths['/v1/auth/me'].get.responses).toHaveProperty('401');
    expect(paths['/v1/auth/me'].get.security).toEqual([{ access_token: [] }]);
    expect(res.body.components.securitySchemes.access_token).toMatchObject({ type: 'apiKey', in: 'cookie' });
    const requestSchema = paths['/v1/auth/register'].post.requestBody?.content?.['application/json']?.schema;
    expect(JSON.stringify(requestSchema)).toMatch(/email/);
    expect(JSON.stringify(requestSchema)).toMatch(/password/);
    const okSchema = paths['/v1/auth/me'].get.responses['200'].content?.['application/json']?.schema;
    expect(JSON.stringify(okSchema)).toMatch(/workspaces/);
  });

  it('CRM-023 documents refresh, logout, the refresh_token scheme and 429 in OpenAPI', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const paths = res.body.paths;
    expect(res.body.components.securitySchemes.refresh_token).toMatchObject({ type: 'apiKey', in: 'cookie', name: 'refresh_token' });

    const refresh = paths['/v1/auth/refresh'].post;
    expect(Object.keys(refresh.responses)).toEqual(expect.arrayContaining(['204', '401', '403', '429']));
    expect(refresh.security).toEqual([{ refresh_token: [] }]);

    const logout = paths['/v1/auth/logout'].post;
    expect(Object.keys(logout.responses)).toEqual(expect.arrayContaining(['204', '403', '429']));
    expect(logout.responses).not.toHaveProperty('401');
    expect(logout.security).toEqual(expect.arrayContaining([{ refresh_token: [] }, { access_token: [] }]));

    expect(paths['/v1/auth/register'].post.responses).toHaveProperty('429');
    expect(paths['/v1/auth/login'].post.responses).toHaveProperty('429');
    expect(paths['/v1/auth/me'].get.responses).not.toHaveProperty('429');
  });

  it('AC4.4 the code never updates passwordHash of an existing user', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const dir = new URL('../src/auth/', import.meta.url);
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))) {
      const src = readFileSync(new URL(file, dir), 'utf8');
      expect(src, file).not.toMatch(/user\.(update|upsert|updateMany)\(/);
    }
  });
});
