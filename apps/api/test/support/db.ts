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
  // A killed run may have left a failure trigger behind; it would break unrelated tests.
  await dropFailureTriggers(prisma);
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS crm_test_attachment_fault ON attachments');
  await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS crm_test_attachment_fault()');
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS crm_test_stage_fault ON stages');
  await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS crm_test_stage_fault()');
  // audit_events refuses TRUNCATE unless crm.audit_purge is on (CRM-048 S0); a batch (not an interactive transaction)
  // keeps the setting and the statement in one transaction.
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('crm.audit_purge', 'on', true)`,
    prisma.$executeRaw`TRUNCATE TABLE idempotency_keys, audit_events, password_reset_tokens, refresh_tokens, sessions, attachments, activities, tasks, deals, stages, pipelines, contacts, companies, memberships, users, workspaces CASCADE`,
  ]);
}

/**
 * Deletes audit events the way the retention job does (CRM-048 S0: a plain DELETE is refused by the database).
 * Returns the number of deleted rows. `workspaceId` limits it to one workspace.
 */
export async function purgeAuditEvents(prisma: PrismaService, workspaceId?: string): Promise<number> {
  const [, deleted] = await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('crm.audit_purge', 'on', true)`,
    workspaceId === undefined
      ? prisma.$executeRaw`DELETE FROM audit_events`
      : prisma.$executeRaw`DELETE FROM audit_events WHERE workspace_id = ${workspaceId}::uuid`,
  ]);
  return deleted;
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

const FAILURE_TABLES = ['memberships', 'workspaces'] as const;
export type FailureTable = (typeof FAILURE_TABLES)[number];

/** Makes every INSERT into `table` fail inside PostgreSQL (atomicity tests, AC1.23). Test database only. */
export async function installFailureTrigger(prisma: PrismaService, table: FailureTable): Promise<void> {
  await prisma.$executeRawUnsafe(
    `CREATE OR REPLACE FUNCTION crm_test_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'forced failure'; END $$ LANGUAGE plpgsql`,
  );
  await prisma.$executeRawUnsafe(
    `CREATE OR REPLACE TRIGGER crm_test_fail_${table} BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION crm_test_fail()`,
  );
}

/** Idempotent: removes every trigger installed by installFailureTrigger() and their function. */
export async function dropFailureTriggers(prisma: PrismaService): Promise<void> {
  for (const table of FAILURE_TABLES) {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS crm_test_fail_${table} ON ${table}`);
  }
  await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS crm_test_fail()');
}
