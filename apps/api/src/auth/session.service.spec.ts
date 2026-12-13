import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { MAX_ACTIVE_SESSIONS, SessionService } from './session.service.js';
import type { TokenService } from './token.service.js';

const USER = '0b6f4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f';
const SESSION = '9d1e4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f';
const VALID_TOKEN = 'A'.repeat(43);
const NOW = new Date('2026-12-13T10:00:00.000Z');

function setup() {
  const prisma = {
    session: { create: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    refreshToken: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
  };
  const tokens = {
    newRefreshToken: vi.fn().mockReturnValue({ token: 'NEXT', hash: 'n'.repeat(64) }),
    hashRefreshToken: vi.fn().mockReturnValue('h'.repeat(64)),
  };
  const config = new ConfigService<Env, true>({ JWT_REFRESH_TTL: 2_592_000 });
  const service = new SessionService(
    prisma as unknown as PrismaService,
    tokens as unknown as TokenService,
    config,
  );
  return { prisma, tokens, service };
}

const row = (over: Record<string, unknown> = {}, session: Record<string, unknown> = {}) => ({
  id: 'rt-1',
  usedAt: null,
  session: {
    id: SESSION,
    userId: USER,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
    revokedAt: null,
    ...session,
  },
  ...over,
});

describe('SessionService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  describe('rotate', () => {
    it.each([
      ['undefined', undefined],
      ['empty string', ''],
      ['not a string', { a: 1 }],
      ['too short', 'abc'],
      ['10 KB string', 'a'.repeat(10_240)],
      ['j: cookie', 'j:{"a":1}'],
      ['44 chars', 'A'.repeat(44)],
      ['invalid alphabet', `${'A'.repeat(42)}+`],
    ])('AC-R5 %s: 401 without any database call', async (_n, raw) => {
      const { prisma, tokens, service } = setup();
      await expect(service.rotate(raw)).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));
      expect(tokens.hashRefreshToken).not.toHaveBeenCalled();
      for (const model of [prisma.session, prisma.refreshToken]) {
        for (const fn of Object.values(model)) expect(fn).not.toHaveBeenCalled();
      }
    });

    it('AC-R5 an unknown token is 401 and nothing is written', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue(null);
      await expect(service.rotate(VALID_TOKEN)).rejects.toThrow('Invalid refresh token');
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(prisma.session.updateMany).not.toHaveBeenCalled();
    });

    it('AC-R1 claims the token, creates the successor in the same session, returns the remaining lifetime', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue(row());
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      prisma.refreshToken.create.mockResolvedValue({ id: 'rt-2' });

      const result = await service.rotate(VALID_TOKEN);

      expect(prisma.refreshToken.findUnique.mock.calls[0]![0].where).toEqual({ tokenHash: 'h'.repeat(64) });
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { id: 'rt-1', usedAt: null },
        data: { usedAt: NOW },
      });
      expect(prisma.refreshToken.create).toHaveBeenCalledWith({
        data: { sessionId: SESSION, tokenHash: 'n'.repeat(64) },
        select: { id: true },
      });
      expect(result).toEqual({ userId: USER, sessionId: SESSION, refreshToken: 'NEXT', refreshTtlSeconds: 3600 });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.session.updateMany).not.toHaveBeenCalled();
    });

    it('AC-R2 never writes to sessions.expires_at', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue(row());
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      prisma.refreshToken.create.mockResolvedValue({ id: 'rt-2' });
      await service.rotate(VALID_TOKEN);
      expect(prisma.session.updateMany).not.toHaveBeenCalled();
      expect(prisma.session.create).not.toHaveBeenCalled();
    });

    it('AC-R3 a used token is reuse: revokes the session, warns without token or hash, 401', async () => {
      const { prisma, service } = setup();
      const warn = vi.spyOn(service['logger'], 'warn').mockImplementation(() => {});
      prisma.refreshToken.findUnique.mockResolvedValue(row({ usedAt: new Date('2026-12-13T09:00:00Z') }));
      prisma.session.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.rotate(VALID_TOKEN)).rejects.toThrow('Invalid refresh token');

      expect(prisma.session.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [SESSION] }, revokedAt: null },
        data: { revokedAt: NOW },
      });
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = String(warn.mock.calls[0]![0]);
      expect(logged).toContain(SESSION);
      expect(logged).not.toContain(VALID_TOKEN);
      expect(logged).not.toContain('h'.repeat(64));
    });

    it('AC-R4 losing the claim race (count 0) is reuse: revokes the session and does not create a token', async () => {
      const { prisma, service } = setup();
      vi.spyOn(service['logger'], 'warn').mockImplementation(() => {});
      prisma.refreshToken.findUnique.mockResolvedValue(row());
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
      prisma.session.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.rotate(VALID_TOKEN)).rejects.toThrow('Invalid refresh token');

      expect(prisma.session.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [SESSION] }, revokedAt: null },
        data: { revokedAt: NOW },
      });
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it.each([
      ['AC-R6 expired', { expiresAt: new Date(NOW.getTime() - 1) }],
      ['AC-R6 expiring exactly now', { expiresAt: NOW }],
      ['AC-R7 revoked', { revokedAt: new Date('2026-12-13T09:00:00Z') }],
    ])('%s session: 401, nothing is written', async (_n, session) => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue(row({}, session));
      await expect(service.rotate(VALID_TOKEN)).rejects.toThrow('Invalid refresh token');
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
      expect(prisma.session.updateMany).not.toHaveBeenCalled();
    });

    it('AC-R7 a used token of a revoked session is 401 and does not write again', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue(
        row({ usedAt: new Date('2026-12-13T09:00:00Z') }, { revokedAt: new Date('2026-12-13T09:30:00Z') }),
      );
      await expect(service.rotate(VALID_TOKEN)).rejects.toThrow('Invalid refresh token');
      expect(prisma.session.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('AC-C1 creates the session with its first token and revokes the active sessions beyond the limit', async () => {
      const { prisma, service } = setup();
      prisma.session.create.mockResolvedValue({ id: SESSION });
      prisma.session.findMany.mockResolvedValue([{ id: 'old-1' }, { id: 'old-2' }]);
      prisma.session.updateMany.mockResolvedValue({ count: 2 });

      const created = await service.create(USER);

      expect(created).toEqual({ sessionId: SESSION, refreshToken: 'NEXT' });
      expect(prisma.session.create).toHaveBeenCalledWith({
        data: {
          userId: USER,
          expiresAt: new Date(NOW.getTime() + 2_592_000_000),
          refreshTokens: { create: { tokenHash: 'n'.repeat(64) } },
        },
        select: { id: true },
      });
      expect(prisma.session.findMany).toHaveBeenCalledWith({
        where: { userId: USER, revokedAt: null, expiresAt: { gt: NOW } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: MAX_ACTIVE_SESSIONS,
        select: { id: true },
      });
      expect(prisma.session.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['old-1', 'old-2'] }, revokedAt: null },
        data: { revokedAt: NOW },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('AC-C2 does not revoke anything when the limit is not exceeded', async () => {
      const { prisma, service } = setup();
      prisma.session.create.mockResolvedValue({ id: SESSION });
      prisma.session.findMany.mockResolvedValue([]);
      await service.create(USER);
      expect(prisma.session.updateMany).not.toHaveBeenCalled();
    });

    it('the limit is 10', () => {
      expect(MAX_ACTIVE_SESSIONS).toBe(10);
    });
  });

  describe('revoke', () => {
    it('AC-L1 revokes the given sessions that are not revoked yet', async () => {
      const { prisma, service } = setup();
      await service.revoke([SESSION, 'other']);
      expect(prisma.session.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [SESSION, 'other'] }, revokedAt: null },
        data: { revokedAt: NOW },
      });
    });

    it('AC-L2 does nothing for an empty list', async () => {
      const { prisma, service } = setup();
      await service.revoke([]);
      expect(prisma.session.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('sessionIdByRefreshToken', () => {
    it('AC-L5 finds the session even for a used token', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue({ sessionId: SESSION });
      await expect(service.sessionIdByRefreshToken(VALID_TOKEN)).resolves.toBe(SESSION);
      expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: 'h'.repeat(64) },
        select: { sessionId: true },
      });
    });

    it('AC-L3 returns null for garbage without touching the database', async () => {
      const { prisma, service } = setup();
      await expect(service.sessionIdByRefreshToken('abc')).resolves.toBeNull();
      await expect(service.sessionIdByRefreshToken(undefined)).resolves.toBeNull();
      expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();
    });

    it('AC-L3 returns null for an unknown token', async () => {
      const { prisma, service } = setup();
      prisma.refreshToken.findUnique.mockResolvedValue(null);
      await expect(service.sessionIdByRefreshToken(VALID_TOKEN)).resolves.toBeNull();
    });
  });

  describe('isActive', () => {
    const auth = { userId: USER, sessionId: SESSION };
    const found = (over: Record<string, unknown> = {}) => ({
      userId: USER,
      expiresAt: new Date(NOW.getTime() + 1000),
      revokedAt: null,
      ...over,
    });

    it('AC-S1..S3 is true only for an existing, unrevoked, unexpired session of that user', async () => {
      const { prisma, service } = setup();
      prisma.session.findUnique.mockResolvedValue(found());
      await expect(service.isActive(auth)).resolves.toBe(true);
      expect(prisma.session.findUnique).toHaveBeenCalledWith({
        where: { id: SESSION },
        select: { userId: true, expiresAt: true, revokedAt: true },
      });
    });

    it.each([
      ['AC-S3 unknown session', null],
      ['AC-S3 session of another user', found({ userId: 'someone-else' })],
      ['AC-S1 revoked', found({ revokedAt: NOW })],
      ['AC-S2 expired', found({ expiresAt: new Date(NOW.getTime() - 1) })],
      ['AC-S2 expiring exactly now', found({ expiresAt: NOW })],
    ])('%s is false', async (_n, value) => {
      const { prisma, service } = setup();
      prisma.session.findUnique.mockResolvedValue(value);
      await expect(service.isActive(auth)).resolves.toBe(false);
    });

    it('lets a database error through (fail closed: 500)', async () => {
      const { prisma, service } = setup();
      const boom = new Error('db down');
      prisma.session.findUnique.mockRejectedValue(boom);
      await expect(service.isActive(auth)).rejects.toBe(boom);
    });
  });
});
