import { ConfigService } from '@nestjs/config';
import type { Env } from '../../src/config/env.schema.js';
import { SessionCleanupService } from '../../src/auth/session-cleanup.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const daysAhead = (d: number) => daysAgo(-d);

describe('SessionCleanupService against PostgreSQL (CRM-028)', () => {
  let prisma: PrismaService;
  const make = (env: Partial<Env> = {}) =>
    new SessionCleanupService(
      prisma,
      new ConfigService<Env, true>({ SESSION_RETENTION_DAYS: 30, SESSION_CLEANUP_ENABLED: true, SESSION_CLEANUP_INTERVAL_MINUTES: 60, NODE_ENV: 'development', ...env }),
    );

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  let n = 0;
  const session = async (userId: string, opts: { expiresAt: Date; revokedAt?: Date }) =>
    prisma.session.create({
      data: { userId, expiresAt: opts.expiresAt, revokedAt: opts.revokedAt ?? null, refreshTokens: { create: { tokenHash: String(++n).padStart(64, 'h') } } },
      select: { id: true },
    });

  it('AC6 deletes old revoked and old expired sessions with their tokens, keeps the rest', async () => {
    const user = await prisma.user.create({ data: { email: 'a@acme.test', passwordHash: 'x' }, select: { id: true } });
    const oldRevoked = await session(user.id, { expiresAt: daysAhead(5), revokedAt: daysAgo(31) });
    const oldExpired = await session(user.id, { expiresAt: daysAgo(31) });
    const recentRevoked = await session(user.id, { expiresAt: daysAhead(5), revokedAt: daysAgo(29) });
    const recentExpired = await session(user.id, { expiresAt: daysAgo(1) });
    const active = await session(user.id, { expiresAt: daysAhead(5) });

    expect(await make().cleanup(NOW)).toBe(2);

    const left = (await prisma.session.findMany({ select: { id: true } })).map((s) => s.id).sort();
    expect(left).toEqual([recentRevoked.id, recentExpired.id, active.id].sort());
    expect(await prisma.refreshToken.count()).toBe(3);
    expect(left).not.toContain(oldRevoked.id);
    expect(left).not.toContain(oldExpired.id);
    expect(await make().cleanup(NOW)).toBe(0); // idempotent
  });

  it('AC7 works in several batches', async () => {
    const user = await prisma.user.create({ data: { email: 'a@acme.test', passwordHash: 'x' }, select: { id: true } });
    for (let i = 0; i < 5; i++) await session(user.id, { expiresAt: daysAgo(40) });
    await session(user.id, { expiresAt: daysAhead(1) });
    expect(await make().cleanup(NOW, 2)).toBe(5);
    expect(await prisma.session.count()).toBe(1);
    expect(await prisma.refreshToken.count()).toBe(1);
  });

  it('AC8 timer is armed only when enabled, and outside tests', () => {
    const armed = make();
    armed.onApplicationBootstrap();
    expect(armed.scheduled).toBe(true);
    armed.onModuleDestroy();
    expect(armed.scheduled).toBe(false);
    for (const env of [{ NODE_ENV: 'test' as const }, { SESSION_CLEANUP_ENABLED: false }]) {
      const off = make(env);
      off.onApplicationBootstrap();
      expect(off.scheduled).toBe(false);
    }
  });
});
