import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AuthResult } from '../src/auth/auth.schemas.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp, setCookies } from './support/app.js';
import { resetDatabase } from './support/db.js';

const PW = 'correct horse battery';

describe('GET /v1/auth/me (e2e)', () => {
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

  const signUp = async (email: string) => {
    const agent = request.agent(server);
    const res = await agent.post('/v1/auth/register').send({ email, password: PW }).expect(201);
    return { agent, body: res.body as AuthResult };
  };
  const withToken = (token: string) => request(server).get('/v1/auth/me').set('Cookie', `access_token=${token}`);

  it('AC3.1 returns the user and workspaces after register and after login, equal to the database', async () => {
    const { agent, body } = await signUp('alice@acme.test');
    const afterRegister = await agent.get('/v1/auth/me').expect(200);
    expect(afterRegister.body).toEqual(body);

    const loginAgent = request.agent(server);
    await loginAgent.post('/v1/auth/login').send({ email: 'alice@acme.test', password: PW }).expect(200);
    const afterLogin = await loginAgent.get('/v1/auth/me').expect(200);
    expect(AuthResult.parse(afterLogin.body)).toEqual(body);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: body.user.id }, include: { memberships: { include: { workspace: true } } } });
    expect(afterLogin.body.user).toEqual({ id: user.id, email: user.email, createdAt: user.createdAt.toISOString() });
    expect(afterLogin.body.workspaces).toEqual([
      { id: user.memberships[0]!.workspaceId, name: user.memberships[0]!.workspace.name, role: user.memberships[0]!.role },
    ]);
  });

  it('AC3.2 without a cookie: 401 in the common format, no Set-Cookie', async () => {
    const res = await request(server).get('/v1/auth/me').expect(401);
    expect(res.body).toMatchObject({ statusCode: 401, error: 'UNAUTHORIZED', message: 'Authentication required', path: '/v1/auth/me' });
    expect(setCookies(res)).toEqual([]);
  });

  it('AC3.3 every kind of bad cookie gives the same 401', async () => {
    const { body } = await signUp('alice@acme.test');
    const session = await prisma.session.findFirstOrThrow();
    const jwt = app.get(JwtService);
    const sign = (service: JwtService, opts: object = {}) =>
      service.signAsync({ sid: session.id }, { subject: body.user.id, ...opts });
    const good = await sign(jwt);
    const [h, p, s] = good.split('.') as [string, string, string];
    const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const tokens: Record<string, string> = {
      empty: '',
      garbage: 'not-a-token',
      'tampered signature': `${h}.${p}.${s.slice(0, -2)}${s.endsWith('AA') ? 'BB' : 'AA'}`,
      'tampered payload': `${h}.${Buffer.from(JSON.stringify({ sub: randomUUID(), sid: session.id, exp: 4_102_444_800 })).toString('base64url')}.${s}`,
      'alg none': `${noneHeader}.${p}.`,
      expired: await sign(jwt, { expiresIn: -10 }),
      'no exp (correct secret)': await sign(new JwtService({ secret: process.env['JWT_ACCESS_SECRET']! })),
      'foreign secret': await sign(new JwtService({ secret: 'z'.repeat(40) })),
      'refresh secret': await sign(new JwtService({ secret: process.env['JWT_REFRESH_SECRET']! })),
    };
    const first = await request(server).get('/v1/auth/me').expect(401);
    for (const [name, token] of Object.entries(tokens)) {
      const res = await withToken(token);
      expect(res.status, name).toBe(401);
      expect({ ...res.body, timestamp: undefined, requestId: undefined }, name).toEqual({ ...first.body, timestamp: undefined, requestId: undefined });
      expect(setCookies(res), name).toEqual([]);
    }
    await withToken(good).expect(200);
  });

  it('QA G4: a refresh_token cookie alone does not authenticate', async () => {
    const { body } = await signUp('alice@acme.test');
    const res = await request(server).post('/v1/auth/login').send({ email: 'alice@acme.test', password: PW }).expect(200);
    const refresh = setCookies(res).find((c) => c.startsWith('refresh_token='))!.split(';')[0]!;
    expect(body.user.id).toBeDefined();
    await request(server).get('/v1/auth/me').set('Cookie', refresh).expect(401);
  });

  it('AC3.4 a deleted user gets 401 even with a still-valid token', async () => {
    const { agent, body } = await signUp('alice@acme.test');
    await agent.get('/v1/auth/me').expect(200);
    await prisma.user.delete({ where: { id: body.user.id } });
    const res = await agent.get('/v1/auth/me').expect(401);
    expect(res.body.message).toBe('Authentication required');
  });

  it('AC3.5 exposes exactly user{id,email,createdAt} and workspaces[{id,name,role}]', async () => {
    const { agent } = await signUp('alice@acme.test');
    const res = await agent.get('/v1/auth/me').expect(200);
    expect(Object.keys(res.body).sort()).toEqual(['user', 'workspaces']);
    expect(Object.keys(res.body.user).sort()).toEqual(['createdAt', 'email', 'id']);
    expect(Object.keys(res.body.workspaces[0]).sort()).toEqual(['id', 'name', 'role']);
  });

  it('AC3.6 each user sees only their own workspace', async () => {
    const a = await signUp('a@acme.test');
    const b = await signUp('b@acme.test');
    const meA = (await a.agent.get('/v1/auth/me').expect(200)).body as AuthResult;
    const meB = (await b.agent.get('/v1/auth/me').expect(200)).body as AuthResult;
    expect(meA.workspaces.map((w) => w.id)).toEqual([a.body.workspaces[0]!.id]);
    expect(meB.workspaces.map((w) => w.id)).toEqual([b.body.workspaces[0]!.id]);
    const serializedA = JSON.stringify(meA);
    expect(serializedA).not.toContain(b.body.user.id);
    expect(serializedA).not.toContain('b@acme.test');
    expect(serializedA).not.toContain(b.body.workspaces[0]!.id);
    // `me` takes no parameters: a foreign id in the query string changes nothing.
    const spoofed = await a.agent.get('/v1/auth/me').query({ userId: b.body.user.id, id: b.body.user.id }).expect(200);
    expect(spoofed.body).toEqual(meA);
  });

  it('AC3.7 lists all memberships ordered by created_at, then id', async () => {
    const { agent, body } = await signUp('alice@acme.test');
    const other = await prisma.workspace.create({ data: { name: 'Second' } });
    const third = await prisma.workspace.create({ data: { name: 'Third' } });
    const t0 = new Date(Date.now() + 1000);
    await prisma.membership.create({ data: { userId: body.user.id, workspaceId: other.id, role: 'member', createdAt: t0 } });
    await prisma.membership.create({ data: { userId: body.user.id, workspaceId: third.id, role: 'admin', createdAt: t0 } });
    const res = await agent.get('/v1/auth/me').expect(200);
    const members = await prisma.membership.findMany({ where: { userId: body.user.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { workspace: true } });
    expect(res.body.workspaces).toHaveLength(3);
    expect(res.body.workspaces).toEqual(members.map((m) => ({ id: m.workspaceId, name: m.workspace.name, role: m.role })));
    expect(res.body.workspaces[0].role).toBe('owner');
  });

  it('AC3.8 is read-only', async () => {
    const { agent } = await signUp('alice@acme.test');
    const snapshot = async () => ({
      users: await prisma.user.findMany(),
      memberships: await prisma.membership.findMany(),
      workspaces: await prisma.workspace.findMany(),
      sessions: await prisma.session.findMany(),
      tokens: await prisma.refreshToken.findMany(),
    });
    const before = await snapshot();
    const res = await agent.get('/v1/auth/me').expect(200);
    expect(setCookies(res)).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it('AC3.9 POST /v1/auth/me does not exist', async () => {
    const { agent } = await signUp('alice@acme.test');
    const res = await agent.post('/v1/auth/me').expect(404);
    expect(res.body).toMatchObject({ statusCode: 404, error: 'NOT_FOUND', path: '/v1/auth/me' });
  });
});
