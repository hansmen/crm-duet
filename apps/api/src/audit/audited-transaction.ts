import { Prisma } from '../generated/prisma/client.js';
import { idempotencyCommit, type IdempotencyCommit } from '../idempotency/idempotency-commit.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AUDIT_ACTOR_SETTING } from './audit.constants.js';

/**
 * `set_config('crm.actor_id', <user>, true)`: transaction-local, so it is gone at COMMIT/ROLLBACK and never leaks to the
 * next user of the pooled connection. It must be the FIRST statement of the batch: the row triggers of the following
 * statements read it (ADR 0014, spike: visible with the pg adapter in a batch `$transaction`).
 */
export function auditActor(prisma: PrismaService, actorId: string): Prisma.PrismaPromise<number> {
  return prisma.$executeRaw`SELECT set_config(${AUDIT_ACTOR_SETTING}::text, ${actorId}::text, true)`;
}

export interface AuditedOptions {
  /** Only for batches that hold an advisory lock: the statement snapshot must be taken after it. */
  readCommitted?: boolean;
  /** Create routes with an `Idempotency-Key`: appended after the writes. */
  idempotency?: IdempotencyCommit | undefined;
}

/**
 * The batch `$transaction([auditActor, ...statements, idempotencyCommit?])`. Resolves to the results of `statements`
 * only (the actor and commit slots are stripped), so callers read the same tuple as before auditing. No interactive
 * transaction (CRM-027).
 */
export async function auditedTransaction<R extends unknown[]>(
  prisma: PrismaService,
  actorId: string,
  statements: Prisma.PrismaPromise<unknown>[],
  options: AuditedOptions = {},
): Promise<R> {
  const batch = [
    auditActor(prisma, actorId),
    ...statements,
    ...(options.idempotency ? [idempotencyCommit(prisma, options.idempotency)] : []),
  ];
  const results = await prisma.$transaction(
    batch,
    options.readCommitted ? { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted } : undefined,
  );
  return results.slice(1, 1 + statements.length) as R;
}
