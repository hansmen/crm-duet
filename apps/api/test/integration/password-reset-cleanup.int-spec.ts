import { ConfigService } from '@nestjs/config';
import type { Env } from '../../src/config/env.schema.js';
import { SessionCleanupService } from '../../src/auth/session-cleanup.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { caught, createTestPrisma, resetDatabase } from '../support/db.js';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

describe('password_reset_tokens against PostgreSQL (CRM-024)', () => {
  let prisma: PrismaService;
  const cleanup = () =>
    new SessionCleanupService(
      prisma,
      new ConfigService<Env, true>({ SESSION_RETENTION_DAYS: 30, SESSION_CLEANUP_ENABLED: true, SESSION_CLEANUP_INTERVAL_MINUTES: 60, NODE_ENV: 'development' }),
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
  const token = (userId: string, expiresAt: Date) => {
    n += 1;
    return prisma.passwordResetToken.create({
      data: {
        userId,
        requestId: crypto.randomUUID(),
        tokenHash: String(n).padStart(64, 'h'),
        requestedAt: new Date(expiresAt.getTime() - 1_800_000),
        expiresAt,
      },
      select: { id: true },
    });
  };

  it('AC-S3 deleting a user removes their tokens', async () => {
    const user = await prisma.user.create({ data: { email: 'a@acme.test', passwordHash: 'x' }, select: { id: true } });
    const other = await prisma.user.create({ data: { email: 'b@acme.test', passwordHash: 'x' }, select: { id: true } });
    await token(user.id, daysAgo(-1));
    await token(other.id, daysAgo(-1));
    await prisma.user.delete({ where: { id: user.id } });
    expect(await prisma.passwordResetToken.count()).toBe(1);
  });

  it('AC-S3 cleanup() deletes tokens that expired before now - SESSION_RETENTION_DAYS in batches, keeps the rest', async () => {
    const user = await prisma.user.create({ data: { email: 'a@acme.test', passwordHash: 'x' }, select: { id: true } });
    const old = [await token(user.id, daysAgo(31)), await token(user.id, daysAgo(40)), await token(user.id, daysAgo(60)), await token(user.id, daysAgo(90)), await token(user.id, daysAgo(31.5))];
    const keep = [await token(user.id, daysAgo(29)), await token(user.id, daysAgo(-1)), await token(user.id, daysAgo(0.1))];

    const deleted = await cleanup().cleanup(NOW, 2); // 5 old rows in batches of 2: 2 + 2 + 1

    expect(deleted).toBe(5);
    const left = await prisma.passwordResetToken.findMany({ select: { id: true } });
    expect(left.map((r) => r.id).sort()).toEqual(keep.map((r) => r.id).sort());
    expect(left.some((r) => old.some((o) => o.id === r.id))).toBe(false);
  });

  it('request_id and token_hash are unique', async () => {
    const user = await prisma.user.create({ data: { email: 'a@acme.test', passwordHash: 'x' }, select: { id: true } });
    const first = await prisma.passwordResetToken.create({
      data: { userId: user.id, requestId: crypto.randomUUID(), tokenHash: 'a'.repeat(64), requestedAt: NOW, expiresAt: NOW },
    });
    const dupRequest = await caught(() =>
      prisma.passwordResetToken.create({ data: { userId: user.id, requestId: first.requestId, tokenHash: 'b'.repeat(64), requestedAt: NOW, expiresAt: NOW } }),
    );
    const dupHash = await caught(() =>
      prisma.passwordResetToken.create({ data: { userId: user.id, requestId: crypto.randomUUID(), tokenHash: 'a'.repeat(64), requestedAt: NOW, expiresAt: NOW } }),
    );
    expect([(dupRequest as { code?: string }).code, (dupHash as { code?: string }).code]).toEqual(['P2002', 'P2002']);
  });
});
