import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Env } from '../../src/config/env.schema.js';
import { SessionService } from '../../src/auth/session.service.js';
import { TokenService } from '../../src/auth/token.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';

describe('SessionService against PostgreSQL (CRM-023)', () => {
  let prisma: PrismaService;
  let tokens: TokenService;
  let service: SessionService;

  beforeAll(() => {
    prisma = createTestPrisma();
    const config = new ConfigService<Env, true>({
      JWT_ACCESS_SECRET: 'a'.repeat(40),
      JWT_REFRESH_SECRET: 'r'.repeat(40),
      JWT_ACCESS_TTL: 900,
      JWT_REFRESH_TTL: 2_592_000,
    });
    const jwt = new JwtService({ secret: 'a'.repeat(40), signOptions: { algorithm: 'HS256', expiresIn: 900 } });
    tokens = new TokenService(jwt, config);
    service = new SessionService(prisma, tokens, config);
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  const newUser = (email = 'alice@acme.test') => prisma.user.create({ data: { email, passwordHash: 'x' }, select: { id: true } });

  it('AC-R4 N=10 parallel rotate(T1): exactly one success, nine reuse, used_at written once, session revoked', async () => {
    const user = await newUser();
    const { sessionId, refreshToken: t1 } = await service.create(user.id);

    const results = await Promise.allSettled(Array.from({ length: 10 }, () => service.rotate(t1)));

    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(9);
    for (const f of failed) expect(f.reason).toBeInstanceOf(UnauthorizedException);

    const rows = await prisma.refreshToken.findMany({ where: { sessionId } });
    expect(rows.filter((r) => r.usedAt !== null)).toHaveLength(1);
    expect(rows).toHaveLength(2); // T1 (used) + the winner's successor
    expect((await prisma.session.findUniqueOrThrow({ where: { id: sessionId } })).revokedAt).not.toBeNull();
    expect(await service.isActive({ userId: user.id, sessionId })).toBe(false);
  });

  it('AC-R1/R2 rotation chains inside one session and keeps expires_at', async () => {
    const user = await newUser();
    const { sessionId, refreshToken: t1 } = await service.create(user.id);
    const before = await prisma.session.findUniqueOrThrow({ where: { id: sessionId } });

    const r2 = await service.rotate(t1);
    const r3 = await service.rotate(r2.refreshToken);

    expect(r3.sessionId).toBe(sessionId);
    expect(r3.refreshToken).not.toBe(r2.refreshToken);
    const after = await prisma.session.findUniqueOrThrow({ where: { id: sessionId } });
    expect(after.expiresAt).toEqual(before.expiresAt);
    expect(after.revokedAt).toBeNull();
    const rows = await prisma.refreshToken.findMany({ where: { sessionId } });
    expect(rows.filter((r) => r.usedAt !== null)).toHaveLength(2);
    expect(rows.filter((r) => r.usedAt === null)).toHaveLength(1);
  });

  it('AC-C1 the 11th session revokes only the oldest active one', async () => {
    const user = await newUser();
    const ids: string[] = [];
    for (let i = 0; i < 11; i++) {
      const { sessionId } = await service.create(user.id);
      // Distinct, increasing creation times (create() can run several times within one millisecond).
      await prisma.session.update({ where: { id: sessionId }, data: { createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, i)) } });
      ids.push(sessionId);
    }

    const rows = await prisma.session.findMany({ where: { userId: user.id } });
    const revoked = rows.filter((r) => r.revokedAt !== null).map((r) => r.id);
    expect(revoked).toEqual([ids[0]]);
  });
});
