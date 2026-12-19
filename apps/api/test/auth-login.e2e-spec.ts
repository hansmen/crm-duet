import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AuthResult } from '../src/auth/auth.schemas.js';
import { PasswordHasher } from '../src/auth/password-hasher.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { captureLogs, createTestApp, setCookies } from './support/app.js';
import { resetDatabase } from './support/db.js';

const PW = 'correct horse battery';

describe('POST /v1/auth/login (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let logs: ReturnType<typeof captureLogs>;
  let aliceId: string;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    const res = await request(server).post('/v1/auth/register').send({ email: 'alice@acme.test', password: PW }).expect(201);
    aliceId = res.body.user.id;
    logs = captureLogs(vi);
  });
  afterEach(() => {
    logs.restore();
    vi.restoreAllMocks();
  });

  const login = (body: unknown) => request(server).post('/v1/auth/login').send(body as object);
  const withoutTimestamp = (body: Record<string, unknown>) => ({ ...body, timestamp: undefined, requestId: undefined });

  it('AC2.1 signs in: 200, AuthResult, both cookies, then me works', async () => {
    const agent = request.agent(server);
    const res = await agent.post('/v1/auth/login').send({ email: 'alice@acme.test', password: PW }).expect(200);
    const body = AuthResult.parse(res.body);
    expect(body.user).toMatchObject({ id: aliceId, email: 'alice@acme.test' });
    expect(body.workspaces).toHaveLength(1);
    const cookies = setCookies(res);
    expect(cookies.find((c) => c.startsWith('access_token='))).toMatch(/HttpOnly/);
    expect(cookies.find((c) => c.startsWith('refresh_token='))).toMatch(/HttpOnly.*SameSite=Strict|SameSite=Strict.*HttpOnly/);
    await agent.get('/v1/auth/me').expect(200);
  });

  it('AC2.2 normalizes the email', async () => {
    const res = await login({ email: '  ALICE@Acme.Test ', password: PW }).expect(200);
    expect(res.body.user.id).toBe(aliceId);
  });

  it('AC2.3 changes no account data (only adds a session)', async () => {
    const before = {
      users: await prisma.user.findMany(),
      workspaces: await prisma.workspace.count(),
      memberships: await prisma.membership.count(),
      sessions: await prisma.session.count(),
    };
    await login({ email: 'alice@acme.test', password: PW }).expect(200);
    expect(await prisma.user.findMany()).toEqual(before.users);
    expect(await prisma.workspace.count()).toBe(before.workspaces);
    expect(await prisma.membership.count()).toBe(before.memberships);
    expect(await prisma.session.count()).toBe(before.sessions + 1);
    expect(await prisma.refreshToken.count()).toBe(before.sessions + 1);
  });

  it('AC2.4 unknown email, wrong password and a user without a password look identical', async () => {
    await prisma.user.create({ data: { email: 'nopass@acme.test', passwordHash: null } });
    const responses = [
      await login({ email: 'nobody@acme.test', password: PW }).expect(401),
      await login({ email: 'alice@acme.test', password: 'wrong password!!' }).expect(401),
      await login({ email: 'nopass@acme.test', password: PW }).expect(401),
    ];
    const [first, ...rest] = responses;
    expect(first!.body).toMatchObject({ statusCode: 401, error: 'UNAUTHORIZED', message: 'Invalid credentials' });
    for (const r of rest) expect(withoutTimestamp(r.body)).toEqual(withoutTimestamp(first!.body));
    const headerNames = (r: request.Response) =>
      Object.entries(r.headers)
        .filter(([k]) => !['date', 'content-length', 'etag', 'x-request-id'].includes(k))
        .map(([k, v]) => `${k}=${String(v)}`)
        .sort();
    for (const r of responses) {
      expect(setCookies(r)).toEqual([]);
      expect(headerNames(r)).toEqual(headerNames(first!));
    }
  });

  it('AC2.5 a user without a password cannot sign in with any password (empty is a 400, AC2.7 wins)', async () => {
    await prisma.user.create({ data: { email: 'nopass@acme.test', passwordHash: null } });
    for (const password of ['null', 'undefined', 'password', 'x'.repeat(128), 'nopass@acme.test']) {
      const res = await login({ email: 'nopass@acme.test', password }).expect(401);
      expect(setCookies(res)).toEqual([]);
    }
    await login({ email: 'nopass@acme.test', password: '' }).expect(400);
  });

  it.each([
    ['empty body', {}],
    ['non-string password', { email: 'alice@acme.test', password: 5 }],
    ['empty password', { email: 'alice@acme.test', password: '' }],
    ['129 characters', { email: 'alice@acme.test', password: 'x'.repeat(129) }],
    ['no email', { password: PW }],
    ['bad email', { email: 'nope', password: PW }],
  ])('AC2.7 rejects %s with 400 and no cookie', async (_n, body) => {
    const res = await login(body).expect(400);
    expect(setCookies(res)).toEqual([]);
  });

  it('AC2.7 a short password is a 401, not a 400', async () => {
    await login({ email: 'alice@acme.test', password: 'short' }).expect(401);
  });

  it('AC2.8 the same malformed input gives the same 400 whether or not the email exists', async () => {
    const known = await login({ email: 'alice@acme.test', password: '' }).expect(400);
    const unknown = await login({ email: 'nobody@acme.test', password: '' }).expect(400);
    expect(withoutTimestamp(known.body)).toEqual(withoutTimestamp(unknown.body));
  });

  it('AC2.9 signing in twice works, each time with fresh cookies, and does not revoke earlier sessions', async () => {
    const agent = request.agent(server);
    const first = await agent.post('/v1/auth/login').send({ email: 'alice@acme.test', password: PW }).expect(200);
    const second = await agent.post('/v1/auth/login').send({ email: 'alice@acme.test', password: PW }).expect(200);
    expect(setCookies(first)).toHaveLength(2);
    expect(setCookies(second)).toHaveLength(2);
    expect(setCookies(first).find((c) => c.startsWith('refresh_token='))).not.toBe(
      setCookies(second).find((c) => c.startsWith('refresh_token=')),
    );
    await agent.get('/v1/auth/me').expect(200);
    expect(await prisma.session.count()).toBe(3); // register + 2 logins
    expect(await prisma.session.count({ where: { revokedAt: null } })).toBe(3);
  });

  it('AC2.10 no password or hash in the response or the logs, on success and failure', async () => {
    const secret = 'wrong-S3cret-for-log-test';
    const ok = await login({ email: 'alice@acme.test', password: PW }).expect(200);
    const bad = await login({ email: 'alice@acme.test', password: secret }).expect(401);
    for (const r of [ok, bad]) {
      const text = JSON.stringify(r.body) + JSON.stringify(Object.entries(r.headers).filter(([k]) => k !== 'set-cookie'));
      for (const forbidden of ['passwordHash', 'password_hash', '$argon2', PW, secret]) expect(text).not.toContain(forbidden);
    }
    const logged = logs.text();
    for (const forbidden of [PW, secret, '$argon2']) expect(logged).not.toContain(forbidden);
  });

  it('AC2.6 performs exactly one password verification per attempt', async () => {
    const verify = vi.spyOn(app.get(PasswordHasher), 'verify');
    await prisma.user.create({ data: { email: 'nopass@acme.test', passwordHash: null } });
    await login({ email: 'nobody@acme.test', password: PW }).expect(401);
    await login({ email: 'alice@acme.test', password: 'wrong password!!' }).expect(401);
    await login({ email: 'nopass@acme.test', password: PW }).expect(401);
    await login({ email: 'alice@acme.test', password: PW }).expect(200);
    expect(verify).toHaveBeenCalledTimes(4);
    expect(verify.mock.calls.map((c) => c[0] === null)).toEqual([true, false, true, false]);
  });
});
