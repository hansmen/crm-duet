import { ConfigService } from '@nestjs/config';
import type { Env } from '../../src/config/env.schema.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { resolveTestDatabaseUrl } from './test-database.js';

/** A PrismaService bound to the guarded TEST_DATABASE_URL, never to DATABASE_URL. */
export function createTestPrisma(): PrismaService {
  return new PrismaService(
    new ConfigService<Env, true>({ DATABASE_URL: resolveTestDatabaseUrl(process.env) }),
  );
}

/** Empties the application tables of the test database (migration history stays). */
export async function resetDatabase(prisma: PrismaService): Promise<void> {
  const [{ name }] = await prisma.$queryRaw<[{ name: string }]>`SELECT current_database() AS name`;
  if (!name.endsWith('_test')) {
    throw new Error('Refusing to truncate: connected database is not a *_test database');
  }
  await prisma.$executeRaw`TRUNCATE TABLE refresh_tokens, sessions, memberships, users, workspaces CASCADE`;
}

/** SQLSTATE of a failed raw query (Prisma P2010 through the pg driver adapter), e.g. '23505'. */
export function sqlState(err: unknown): string | undefined {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return undefined;
  const meta = err.meta as { driverAdapterError?: { cause?: { originalCode?: string } } } | undefined;
  return meta?.driverAdapterError?.cause?.originalCode;
}

/** Runs fn and returns what it threw (fails if it did not throw). */
export async function caught(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected the operation to fail');
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
