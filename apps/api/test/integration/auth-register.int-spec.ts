import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Env } from '../../src/config/env.schema.js';
import { AuthService } from '../../src/auth/auth.service.js';
import { PasswordHasher } from '../../src/auth/password-hasher.js';
import { TokenService } from '../../src/auth/token.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createTestPrisma, resetDatabase } from '../support/db.js';

describe('AuthService.register against PostgreSQL (CRM-005)', () => {
  let prisma: PrismaService;
  let service: AuthService;

  beforeAll(() => {
    prisma = createTestPrisma();
    const config = new ConfigService<Env, true>({
      JWT_ACCESS_SECRET: 'a'.repeat(40),
      JWT_REFRESH_SECRET: 'r'.repeat(40),
      JWT_ACCESS_TTL: 900,
      JWT_REFRESH_TTL: 2_592_000,
    });
    const jwt = new JwtService({ secret: 'a'.repeat(40), signOptions: { algorithm: 'HS256', expiresIn: 900 } });
    // Cheap Argon2 parameters: this test is about the database, not the hash cost.
    service = new AuthService(
      prisma,
      new PasswordHasher({ memoryCost: 8, timeCost: 1, parallelism: 1 }),
      new TokenService(jwt, config),
      config,
    );
  });
  afterAll(async () => {
    await prisma.onModuleDestroy();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
  });
  afterEach(async () => {
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS crm_int_fail ON memberships');
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS crm_int_fail_ws ON workspaces');
    await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS crm_int_fail()');
  });

  const counts = async () => [
    await prisma.user.count(),
    await prisma.workspace.count(),
    await prisma.membership.count(),
    await prisma.session.count(),
    await prisma.refreshToken.count(),
  ];

  it('AC1.11 two concurrent registrations of the same email (same normalized email): one wins, one gets 409', async () => {
    const results = await Promise.allSettled([
      service.register({ email: 'race@acme.test', password: 'correct horse battery' }),
      service.register({ email: 'race@acme.test', password: 'correct horse battery' }),
    ]);
    // Same normalized email (the schema lowercases); citext also covers case differences that bypass it.
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0]!.reason).toBeInstanceOf(ConflictException);
    expect(await counts()).toEqual([1, 1, 1, 1, 1]);
  });

  it('AC1.11 citext: a race between differently-cased emails that skipped normalization is still one account', async () => {
    const results = await Promise.allSettled([
      service.register({ email: 'race@acme.test', password: 'correct horse battery' }),
      service.register({ email: 'RACE@acme.test', password: 'correct horse battery' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(failed?.reason).toBeInstanceOf(ConflictException);
    expect(await counts()).toEqual([1, 1, 1, 1, 1]);
  });

  it.each([
    ['memberships', 'crm_int_fail'],
    ['workspaces', 'crm_int_fail_ws'],
  ])('AC1.23 a failing insert into %s leaves no rows, a retry succeeds', async (table, name) => {
    await prisma.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION crm_int_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'forced failure'; END $$ LANGUAGE plpgsql`,
    );
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION crm_int_fail()`);

    await expect(service.register({ email: 'a@acme.test', password: 'correct horse battery' })).rejects.toThrow();
    expect(await counts()).toEqual([0, 0, 0, 0, 0]);

    await prisma.$executeRawUnsafe(`DROP TRIGGER ${name} ON ${table}`);
    await service.register({ email: 'a@acme.test', password: 'correct horse battery' });
    expect(await counts()).toEqual([1, 1, 1, 1, 1]);
  });
});
