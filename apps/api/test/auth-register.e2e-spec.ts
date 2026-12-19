import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AuthResult } from '../src/auth/auth.schemas.js';
import { PasswordHasher } from '../src/auth/password-hasher.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { captureLogs, createTestApp, setCookies } from './support/app.js';
import { dropFailureTriggers, FailureTable, installFailureTrigger, resetDatabase } from './support/db.js';

const PW = 'correct horse battery';
const ERROR_SHAPE = ['error', 'message', 'path', 'requestId', 'statusCode', 'timestamp'];

describe('POST /v1/auth/register (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let hasher: PasswordHasher;
  let logs: ReturnType<typeof captureLogs>;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    hasher = app.get(PasswordHasher);
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    logs = captureLogs(vi);
  });
  afterEach(() => {
    logs.restore();
    vi.restoreAllMocks();
  });

  const register = (body: unknown) => request(server).post('/v1/auth/register').send(body as object);
  const counts = async () => ({
    users: await prisma.user.count(),
    workspaces: await prisma.workspace.count(),
    memberships: await prisma.membership.count(),
    sessions: await prisma.session.count(),
    refreshTokens: await prisma.refreshToken.count(),
  });
  const EMPTY = { users: 0, workspaces: 0, memberships: 0, sessions: 0, refreshTokens: 0 };

  it('AC1.1 creates the account: 201 with the AuthResult shape', async () => {
    const res = await register({ email: 'alice@acme.test', password: PW }).expect(201);
    const body = AuthResult.parse(res.body);
    expect(body.user.email).toBe('alice@acme.test');
    expect(body.workspaces).toHaveLength(1);
    expect(body.workspaces[0]).toMatchObject({ name: 'Personal workspace', role: 'owner' });
  });

  it('AC1.2 persists user, workspace, owner membership and session in the database', async () => {
    const res = await register({ email: 'alice@acme.test', password: PW }).expect(201);
    expect(await counts()).toEqual({ users: 1, workspaces: 1, memberships: 1, sessions: 1, refreshTokens: 1 });
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: res.body.user.id },
      include: { memberships: true },
    });
    expect(user.email).toBe('alice@acme.test');
    expect(user.memberships).toHaveLength(1);
    expect(user.memberships[0]).toMatchObject({ role: 'owner', workspaceId: res.body.workspaces[0].id });
    expect(res.body.user.createdAt).toBe(user.createdAt.toISOString());
  });

  it('AC10.2 the personal workspace gets the default pipeline "Sales" with six stages, nothing else', async () => {
    const res = await register({ email: 'alice@acme.test', password: PW }).expect(201);
    const pipelines = await prisma.pipeline.findMany({ where: { workspaceId: res.body.workspaces[0].id }, include: { stages: { orderBy: { position: 'asc' } } } });
    expect(pipelines.map((p) => p.name)).toEqual(['Sales']);
    expect(pipelines[0]!.deletedAt).toBeNull();
    expect(pipelines[0]!.stages.map((st) => [st.name, st.type, st.position, st.workspaceId])).toEqual(
      ['Lead:open', 'Qualified:open', 'Proposal:open', 'Negotiation:open', 'Won:won', 'Lost:lost'].map((v, i) => [...v.split(':'), i, res.body.workspaces[0].id]),
    );
    expect(await prisma.pipeline.count()).toBe(1);
    expect(await prisma.stage.count()).toBe(6);
    expect(Object.keys(res.body).sort()).toEqual(['user', 'workspaces']);
  });

  it('AC1.3 sets both HttpOnly cookies and signs the user in', async () => {
    const agent = request.agent(server);
    const res = await agent.post('/v1/auth/register').send({ email: 'alice@acme.test', password: PW }).expect(201);
    const cookies = setCookies(res);
    expect(cookies).toHaveLength(2);
    const access = cookies.find((c) => c.startsWith('access_token='))!;
    const refresh = cookies.find((c) => c.startsWith('refresh_token='))!;
    expect(access).toMatch(/HttpOnly/);
    expect(access).toMatch(/Path=\/;/);
    expect(access).toMatch(/SameSite=Lax/);
    expect(access).toMatch(/Max-Age=900/);
    expect(access).not.toMatch(/Secure/); // NODE_ENV=test
    expect(access).not.toMatch(/Domain=/i);
    expect(refresh).toMatch(/HttpOnly/);
    expect(refresh).toMatch(/Path=\/v1\/auth;/);
    expect(refresh).toMatch(/SameSite=Strict/);
    expect(refresh).toMatch(/Max-Age=2592000/);
    expect(refresh.split(';')[0]!.slice('refresh_token='.length)).toHaveLength(43);

    const me = await agent.get('/v1/auth/me').expect(200);
    expect(me.body.user.id).toBe(res.body.user.id);
  });

  it('AC1.3 stores only the HMAC of the refresh token', async () => {
    const res = await register({ email: 'alice@acme.test', password: PW }).expect(201);
    const token = setCookies(res).find((c) => c.startsWith('refresh_token='))!.split(';')[0]!.slice(14);
    const row = await prisma.refreshToken.findFirstOrThrow();
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.tokenHash).not.toContain(token);
    expect(row.usedAt).toBeNull();
    const session = await prisma.session.findFirstOrThrow();
    expect(session.userId).toBe(res.body.user.id);
    expect(session.revokedAt).toBeNull();
    const ttl = session.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(29 * 86_400_000);
    expect(ttl).toBeLessThanOrEqual(30 * 86_400_000);
  });

  it('AC1.4 stores an Argon2id hash, not the password', async () => {
    await register({ email: 'alice@acme.test', password: PW }).expect(201);
    const user = await prisma.user.findFirstOrThrow();
    expect(user.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(user.passwordHash).not.toContain(PW);
  });

  it('AC1.5 leaks no secrets in the body or headers', async () => {
    const res = await register({ email: 'alice@acme.test', password: PW }).expect(201);
    const headers = Object.entries(res.headers)
      .filter(([k]) => k !== 'set-cookie')
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join('\n');
    const serialized = JSON.stringify(res.body) + headers;
    for (const forbidden of ['passwordHash', 'password_hash', '$argon2', PW, 'access_token', 'refresh_token', 'eyJ']) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(Object.keys(res.body)).toEqual(['user', 'workspaces']);
  });

  it('AC1.6 two registrations get separate workspaces', async () => {
    const a = await register({ email: 'a@acme.test', password: PW }).expect(201);
    const b = await register({ email: 'b@acme.test', password: PW }).expect(201);
    expect(a.body.workspaces[0].id).not.toBe(b.body.workspaces[0].id);
    expect(await counts()).toMatchObject({ users: 2, workspaces: 2, memberships: 2 });
    const memberships = await prisma.membership.findMany();
    expect(new Set(memberships.map((m) => m.workspaceId)).size).toBe(2);
    expect(new Set(memberships.map((m) => m.userId)).size).toBe(2);
  });

  it('AC1.7 normalizes the email', async () => {
    const res = await register({ email: '  Alice@ACME.test ', password: PW }).expect(201);
    expect(res.body.user.email).toBe('alice@acme.test');
    expect((await prisma.user.findFirstOrThrow()).email).toBe('alice@acme.test');
  });

  it('AC1.8 rejects the same email in another case with 409', async () => {
    await register({ email: 'alice@acme.test', password: PW }).expect(201);
    const before = await counts();
    await register({ email: 'ALICE@Acme.Test', password: PW }).expect(409);
    expect(await counts()).toEqual(before);
  });

  it('AC1.9 a duplicate is 409 in the common format, with no cookie and no change to the existing user', async () => {
    await register({ email: 'alice@acme.test', password: PW }).expect(201);
    const before = await prisma.user.findFirstOrThrow();
    const counted = await counts();
    const res = await register({ email: 'alice@acme.test', password: 'another long password' }).expect(409);
    expect(Object.keys(res.body).sort()).toEqual(ERROR_SHAPE);
    expect(res.body).toMatchObject({ statusCode: 409, error: 'CONFLICT', message: 'Email is already registered' });
    expect(setCookies(res)).toEqual([]);
    expect(await counts()).toEqual(counted);
    const after = await prisma.user.findFirstOrThrow();
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it('AC1.10 registering over a user without a password changes nothing (409), and they still cannot log in', async () => {
    await prisma.user.create({ data: { email: 'seeded@acme.test', passwordHash: null } });
    await register({ email: 'seeded@acme.test', password: PW }).expect(409);
    expect((await prisma.user.findFirstOrThrow()).passwordHash).toBeNull();
    expect(await prisma.session.count()).toBe(0);
    await request(server).post('/v1/auth/login').send({ email: 'seeded@acme.test', password: PW }).expect(401);
  });

  it('AC1.12 an empty body names both fields', async () => {
    for (const send of [
      () => request(server).post('/v1/auth/register'),
      () => request(server).post('/v1/auth/register').send({}),
    ]) {
      const res = await send().expect(400);
      expect(res.body.statusCode).toBe(400);
      const message = (res.body.message as string[]).join('|');
      expect(message).toMatch(/email/);
      expect(message).toMatch(/password/);
    }
    await request(server)
      .post('/v1/auth/register')
      .set('Content-Type', 'application/json')
      .send('null')
      .expect(400);
    expect(await counts()).toEqual(EMPTY);
  });

  it('AC1.13 malformed JSON is 400 in the common format', async () => {
    const res = await request(server)
      .post('/v1/auth/register')
      .set('Content-Type', 'application/json')
      .send('{')
      .expect(400);
    expect(Object.keys(res.body).sort()).toEqual(ERROR_SHAPE);
    expect(setCookies(res)).toEqual([]);
    expect(await counts()).toEqual(EMPTY);
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['no at', 'not-an-email'],
    ['no domain', 'a@'],
    ['space', 'a b@acme.test'],
    ['number', 123],
    ['null', null],
    ['array', ['a@acme.test']],
    ['too long', `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.example`],
  ])('AC1.14 rejects an invalid email (%s)', async (_name, email) => {
    const res = await register({ email, password: PW }).expect(400);
    expect((res.body.message as string[]).some((m) => m.startsWith('email'))).toBe(true);
    expect(setCookies(res)).toEqual([]);
    expect(await counts()).toEqual(EMPTY);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['number', 12345678901],
    ['array', ['correct horse battery']],
    ['object', { a: 1 }],
    ['9 chars', '123456789'],
  ])('AC1.15 rejects an invalid password (%s)', async (_name, password) => {
    const res = await register({ email: 'a@acme.test', password }).expect(400);
    expect((res.body.message as string[]).some((m) => m.startsWith('password'))).toBe(true);
    expect(await counts()).toEqual(EMPTY);
  });

  it('AC1.16 accepts 10 and 128 characters (and logs in with the long one), rejects 129 without hashing', async () => {
    await register({ email: 'a@acme.test', password: 'x'.repeat(10) }).expect(201);
    const long = 'y'.repeat(128);
    await register({ email: 'b@acme.test', password: long }).expect(201);
    await request(server).post('/v1/auth/login').send({ email: 'b@acme.test', password: long }).expect(200);

    const hash = vi.spyOn(hasher, 'hash');
    const res = await register({ email: 'c@acme.test', password: 'z'.repeat(129) }).expect(400);
    expect((res.body.message as string[]).some((m) => m.startsWith('password'))).toBe(true);
    expect(hash).not.toHaveBeenCalled();
    expect(await prisma.user.count()).toBe(2);
  });

  it('AC1.17 does not trim the password', async () => {
    const pw = '  pass phrase 12  ';
    await register({ email: 'a@acme.test', password: pw }).expect(201);
    await request(server).post('/v1/auth/login').send({ email: 'a@acme.test', password: pw }).expect(200);
    await request(server).post('/v1/auth/login').send({ email: 'a@acme.test', password: pw.trim() }).expect(401);
  });

  it('AC1.18 counts code points and supports Unicode passwords', async () => {
    const pw = 'pässwörd-日本語-🔑🔑';
    await register({ email: 'a@acme.test', password: pw }).expect(201);
    await request(server).post('/v1/auth/login').send({ email: 'a@acme.test', password: pw }).expect(200);
    const nine = '🔑'.repeat(5) + 'abcd';
    expect(nine.length).toBeGreaterThanOrEqual(10);
    const res = await register({ email: 'b@acme.test', password: nine }).expect(400);
    expect((res.body.message as string[]).some((m) => m.startsWith('password'))).toBe(true);
  });

  it('AC1.19 NFC at registration, NFD at login', async () => {
    const nfc = 'é-passw0rd-é'.normalize('NFC');
    const nfd = nfc.normalize('NFD');
    expect(nfd).not.toBe(nfc);
    await register({ email: 'a@acme.test', password: nfc }).expect(201);
    await request(server).post('/v1/auth/login').send({ email: 'a@acme.test', password: nfd }).expect(200);
  });

  it('AC1.20 rejects a 10 000 character password without hashing, and a 200 KB body with 413', async () => {
    const hash = vi.spyOn(hasher, 'hash');
    const res = await register({ email: 'a@acme.test', password: 'x'.repeat(10_000) }).expect(400);
    expect((res.body.message as string[]).some((m) => m.startsWith('password'))).toBe(true);
    const big = await register({ email: 'a@acme.test', password: 'x'.repeat(200_000) }).expect(413);
    expect(Object.keys(big.body).sort()).toEqual(ERROR_SHAPE);
    expect(big.body.statusCode).toBe(413);
    expect(hash).not.toHaveBeenCalled();
    expect(await counts()).toEqual(EMPTY);
  });

  it('AC1.21 ignores extra fields (mass assignment)', async () => {
    const forgedId = '99999999-9999-4999-8999-999999999999';
    const res = await register({
      email: 'a@acme.test',
      password: PW,
      id: forgedId,
      role: 'admin',
      workspaceId: forgedId,
      passwordHash: 'forged',
      name: 'Evil',
    }).expect(201);
    expect(res.body.user.id).not.toBe(forgedId);
    expect(res.body.workspaces[0]).toMatchObject({ name: 'Personal workspace', role: 'owner' });
    expect(res.body.workspaces[0].id).not.toBe(forgedId);
    const user = await prisma.user.findFirstOrThrow();
    expect(user.id).toBe(res.body.user.id);
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    await request(server).post('/v1/auth/login').send({ email: 'a@acme.test', password: PW }).expect(200);
    await request(server).post('/v1/auth/login').send({ email: 'a@acme.test', password: 'forged' }).expect(401);
  });

  describe('AC1.23 atomicity', () => {
    afterEach(async () => {
      await dropFailureTriggers(prisma);
    });

    it.each(['memberships', 'workspaces'] as FailureTable[])(
      'a failure while inserting into %s rolls everything back: 500, no cookie, no details',
      async (table) => {
        await installFailureTrigger(prisma, table);

        const res = await register({ email: 'a@acme.test', password: PW }).expect(500);
        expect(Object.keys(res.body).sort()).toEqual(ERROR_SHAPE);
        expect(res.body).toMatchObject({ statusCode: 500, message: 'Internal server error' });
        expect(JSON.stringify(res.body)).not.toMatch(/forced failure|argon2|trigger/i);
        expect(setCookies(res)).toEqual([]);
        expect(await counts()).toEqual(EMPTY);

        await dropFailureTriggers(prisma);
        await register({ email: 'a@acme.test', password: PW }).expect(201);
        expect(await counts()).toEqual({ users: 1, workspaces: 1, memberships: 1, sessions: 1, refreshTokens: 1 });
      },
    );
  });

  it('AC1.22 neither the password nor a hash reaches the logs (success, 4xx and 5xx)', async () => {
    const secret = 'S3cret-passphrase-for-log-test';
    await register({ email: 'a@acme.test', password: secret }).expect(201);
    await register({ email: 'a@acme.test', password: secret }).expect(409);
    await register({ email: 'bad', password: secret }).expect(400);
    await register({ email: 'b@acme.test', password: 'x'.repeat(10_000) }).expect(400);
    await installFailureTrigger(prisma, 'memberships');
    try {
      await register({ email: 'c@acme.test', password: secret }).expect(500);
    } finally {
      await dropFailureTriggers(prisma);
    }
    const logged = logs.text();
    // the 500 was logged (as name and code only, CRM-030), so the checks below are meaningful
    expect(logged).toMatch(/Prisma error: PrismaClient\w+ code=\w+/);
    expect(logged).not.toContain('forced failure');
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain('$argon2');
    expect(logged).not.toContain('passwordHash');
  });
});
