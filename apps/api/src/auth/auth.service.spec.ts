import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { defaultPipelineNestedCreate } from '../pipelines/default-pipeline.js';
import { AuthService } from './auth.service.js';
import type { PasswordHasher } from './password-hasher.js';
import type { SessionService } from './session.service.js';
import type { TokenService } from './token.service.js';

const USER = {
  id: '0b6f4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f',
  email: 'alice@acme.test',
  createdAt: new Date('2026-12-13T10:00:00.000Z'),
  memberships: [{ role: 'owner' as const, workspace: { id: '7c1e4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f', name: 'Personal workspace' } }],
};
const SESSION_ID = '9d1e4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f';

function setup() {
  const prisma = {
    user: { create: vi.fn(), findUnique: vi.fn() },
    $executeRaw: vi.fn().mockResolvedValue(1), // auditActor (CRM-046)
    $transaction: vi.fn(async (ops: Promise<unknown>[], _options?: unknown) => Promise.all(ops)),
  };
  const sessions = {
    create: vi.fn().mockResolvedValue({ sessionId: SESSION_ID, refreshToken: 'refresh' }),
    rotate: vi.fn(),
    revoke: vi.fn().mockResolvedValue(undefined),
    sessionIdByRefreshToken: vi.fn().mockResolvedValue(null),
  };
  const hasher = { hash: vi.fn().mockResolvedValue('$argon2id$hash'), verify: vi.fn() };
  const tokens = {
    signAccess: vi.fn().mockResolvedValue('access.jwt.token'),
    verifyAccess: vi.fn().mockResolvedValue(null),
    newRefreshToken: vi.fn().mockReturnValue({ token: 'refresh', hash: 'h'.repeat(64) }),
  };
  const config = new ConfigService<Env, true>({ JWT_ACCESS_TTL: 900, JWT_REFRESH_TTL: 2_592_000 });
  const service = new AuthService(
    prisma as unknown as PrismaService,
    hasher as unknown as PasswordHasher,
    tokens as unknown as TokenService,
    config,
    sessions as unknown as SessionService,
  );
  return { prisma, hasher, tokens, sessions, service };
}

describe('AuthService.register', () => {
  it('creates user, personal workspace, owner membership and session in one nested write', async () => {
    const { prisma, hasher, service } = setup();
    prisma.user.create.mockResolvedValue({ ...USER, sessions: [{ id: SESSION_ID }] });

    const { result, tokens } = await service.register({ email: 'alice@acme.test', password: 'correct horse battery' });

    expect(hasher.hash).toHaveBeenCalledWith('correct horse battery');
    expect(prisma.user.create).toHaveBeenCalledTimes(1);
    const args = prisma.user.create.mock.calls[0]![0];
    expect(args.data.id).toMatch(/^[0-9a-f-]{36}$/); // the actor of the audit events of the new membership
    expect(args.data.email).toBe('alice@acme.test');
    expect(args.data.passwordHash).toBe('$argon2id$hash');
    // AC10.2 / ADR 0009: the default pipeline is part of the same nested write
    expect(args.data.memberships.create).toEqual({
      role: 'owner',
      workspace: { create: { name: 'Personal workspace', pipelines: { create: defaultPipelineNestedCreate() } } },
    });
    expect(args.data.sessions.create.refreshTokens.create).toEqual({ tokenHash: 'h'.repeat(64) });
    expect(args.data.sessions.create.expiresAt).toBeInstanceOf(Date);
    expect(result).toEqual({
      user: { id: USER.id, email: USER.email, createdAt: '2026-12-13T10:00:00.000Z' },
      workspaces: [{ id: USER.memberships[0]!.workspace.id, name: 'Personal workspace', role: 'owner' }],
    });
    expect(tokens).toEqual({ accessToken: 'access.jwt.token', refreshToken: 'refresh', accessTtlSeconds: 900, refreshTtlSeconds: 2_592_000 });
  });

  it('maps a unique violation (P2002) to 409 and never touches the existing user', async () => {
    const { prisma, service } = setup();
    prisma.user.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }),
    );
    const err = await service.register({ email: 'a@acme.test', password: 'correct horse battery' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toBe('Email is already registered');
  });

  it('lets other errors through (500)', async () => {
    const { prisma, service } = setup();
    const boom = new Error('boom');
    prisma.user.create.mockRejectedValue(boom);
    await expect(service.register({ email: 'a@acme.test', password: 'correct horse battery' })).rejects.toBe(boom);
  });
});

describe('AuthService.login', () => {
  it.each([
    ['unknown email', null],
    ['user without a password', { id: USER.id, passwordHash: null }],
    ['wrong password', { id: USER.id, passwordHash: '$argon2id$stored' }],
  ])('AC2.6 %s: exactly one verify, always 401 "Invalid credentials"', async (_name, found) => {
    const { prisma, hasher, sessions, service } = setup();
    prisma.user.findUnique.mockResolvedValue(found);
    hasher.verify.mockResolvedValue(false);

    const err = await service.login({ email: 'a@acme.test', password: 'x' }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(UnauthorizedException);
    expect((err as UnauthorizedException).message).toBe('Invalid credentials');
    expect(hasher.verify).toHaveBeenCalledTimes(1);
    expect(hasher.verify).toHaveBeenCalledWith(found?.passwordHash ?? null, 'x');
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('a (buggy) true verify for a user without a hash still gives 401', async () => {
    const { prisma, hasher, service } = setup();
    prisma.user.findUnique.mockResolvedValue({ id: USER.id, passwordHash: null });
    hasher.verify.mockResolvedValue(true);
    await expect(service.login({ email: 'a@acme.test', password: 'x' })).rejects.toThrow(UnauthorizedException);
  });

  it('on success creates a new session with a refresh token and returns AuthResult + tokens', async () => {
    const { prisma, hasher, sessions, tokens: tokenService, service } = setup();
    prisma.user.findUnique
      .mockResolvedValueOnce({ id: USER.id, passwordHash: '$argon2id$stored' })
      .mockResolvedValueOnce(USER);
    hasher.verify.mockResolvedValue(true);

    const { result, tokens } = await service.login({ email: 'alice@acme.test', password: 'pw' });

    expect(sessions.create).toHaveBeenCalledWith(USER.id);
    expect(tokenService.signAccess).toHaveBeenCalledWith({ userId: USER.id, sessionId: SESSION_ID });
    expect(result.user.id).toBe(USER.id);
    expect(tokens).toEqual({ accessToken: 'access.jwt.token', refreshToken: 'refresh', accessTtlSeconds: 900, refreshTtlSeconds: 2_592_000 });
  });
});

describe('AuthService.me', () => {
  it('AC3.4 a missing user is 401 "Authentication required"', async () => {
    const { prisma, service } = setup();
    prisma.user.findUnique.mockResolvedValue(null);
    const err = await service.me(USER.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect((err as UnauthorizedException).message).toBe('Authentication required');
  });

  it('AC3.5/AC3.6 returns only the allowed keys and queries by the given user id', async () => {
    const { prisma, service } = setup();
    prisma.user.findUnique.mockResolvedValue({ ...USER, passwordHash: 'leak', updatedAt: new Date() });
    const result = await service.me(USER.id);
    expect(prisma.user.findUnique.mock.calls[0]![0].where).toEqual({ id: USER.id });
    expect(Object.keys(result)).toEqual(['user', 'workspaces']);
    expect(Object.keys(result.user)).toEqual(['id', 'email', 'createdAt']);
    expect(Object.keys(result.workspaces[0]!)).toEqual(['id', 'name', 'role']);
  });

  it('AC3.7 asks Prisma for memberships ordered by created_at, then id', async () => {
    const { prisma, service } = setup();
    prisma.user.findUnique.mockResolvedValue(USER);
    await service.me(USER.id);
    expect(prisma.user.findUnique.mock.calls[0]![0].select.memberships.orderBy).toEqual([
      { createdAt: 'asc' },
      { id: 'asc' },
    ]);
  });
});

describe('AuthService.refresh', () => {
  it('AC-R1 signs a new access token for the rotated session and returns the remaining lifetime', async () => {
    const { sessions, tokens: tokenService, service } = setup();
    sessions.rotate.mockResolvedValue({ userId: USER.id, sessionId: SESSION_ID, refreshToken: 'next', refreshTtlSeconds: 1234 });

    const tokens = await service.refresh('raw-cookie');

    expect(sessions.rotate).toHaveBeenCalledWith('raw-cookie');
    expect(tokenService.signAccess).toHaveBeenCalledWith({ userId: USER.id, sessionId: SESSION_ID });
    expect(tokens).toEqual({ accessToken: 'access.jwt.token', refreshToken: 'next', accessTtlSeconds: 900, refreshTtlSeconds: 1234 });
  });

  it('AC-R3 a rejected rotation is passed through and no access token is signed', async () => {
    const { sessions, tokens, service } = setup();
    const err = new UnauthorizedException('Invalid refresh token');
    sessions.rotate.mockRejectedValue(err);
    await expect(service.refresh('x')).rejects.toBe(err);
    expect(tokens.signAccess).not.toHaveBeenCalled();
  });
});

describe('AuthService.logout', () => {
  it('AC-L1 revokes the sessions of both cookies, once each', async () => {
    const { sessions, tokens, service } = setup();
    sessions.sessionIdByRefreshToken.mockResolvedValue('s-1');
    tokens.verifyAccess.mockResolvedValue({ userId: USER.id, sessionId: 's-1' });
    await service.logout('refresh-cookie', 'access-cookie');
    expect(sessions.sessionIdByRefreshToken).toHaveBeenCalledWith('refresh-cookie');
    expect(tokens.verifyAccess).toHaveBeenCalledWith('access-cookie');
    expect(sessions.revoke).toHaveBeenCalledWith(['s-1']);
  });

  it('AC-L3 uses the access token alone when there is no refresh cookie', async () => {
    const { sessions, tokens, service } = setup();
    tokens.verifyAccess.mockResolvedValue({ userId: USER.id, sessionId: 's-2' });
    await service.logout(undefined, 'access-cookie');
    expect(sessions.revoke).toHaveBeenCalledWith(['s-2']);
  });

  it('AC-L2/L3 revokes nothing for garbage, missing or unverifiable cookies', async () => {
    const { sessions, tokens, service } = setup();
    await service.logout(undefined, undefined);
    await service.logout('abc', '');
    await service.logout({ a: 1 }, { b: 2 });
    expect(tokens.verifyAccess).toHaveBeenCalledTimes(0);
    expect(sessions.revoke).not.toHaveBeenCalled();
    await service.logout('abc', 'expired.jwt');
    expect(tokens.verifyAccess).toHaveBeenCalledWith('expired.jwt');
    expect(sessions.revoke).not.toHaveBeenCalled();
  });

  it('AC-L1 two different sessions are both revoked', async () => {
    const { sessions, tokens, service } = setup();
    sessions.sessionIdByRefreshToken.mockResolvedValue('s-1');
    tokens.verifyAccess.mockResolvedValue({ userId: USER.id, sessionId: 's-2' });
    await service.logout('r', 'a');
    expect(sessions.revoke).toHaveBeenCalledWith(['s-1', 's-2']);
  });
});
