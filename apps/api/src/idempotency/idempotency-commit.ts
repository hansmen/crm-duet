import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { IdempotencyClaim, IdempotentEntity } from './idempotency.constants.js';

/** What the service appends to its batch so that the key completes in the same transaction as the resource (ADR 0014). */
export interface IdempotencyCommit {
  claim: IdempotencyClaim;
  entity: IdempotentEntity;
  resourceId: string;
}

/**
 * `crm_idempotency_commit`: raises SQLSTATE CR409 (the whole batch rolls back) when the lease was lost, marks the key
 * `completed` when the resource row exists, does nothing when it does not (a gated create that inserted nothing).
 */
export function idempotencyCommit(prisma: PrismaService, c: IdempotencyCommit): Prisma.PrismaPromise<number> {
  return prisma.$executeRaw`SELECT crm_idempotency_commit(${c.claim.id}::uuid, ${c.claim.token}::uuid, ${c.entity}::text, ${c.resourceId}::uuid)`;
}
