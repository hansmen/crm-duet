import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Registry of key spaces for `pg_advisory_xact_lock(int4, int4)`: the first key is the namespace below,
 * the second one identifies the guarded entity (e.g. `hashtext(userId)`). Keep the numbers unique.
 *
 * LOCK ORDER (CRM-032 design 4.3). A transaction takes at most one key of each space, always in this order:
 *   1. `workspaceMembers`   (per workspace) - every mutation of the memberships of an existing workspace;
 *   2. `ownedWorkspaces`    (per user)      - creating a workspace, or granting `owner` to that user;
 *   3. `workspacePipelines` (per workspace) - create, rename and restore of a pipeline (ADR 0008);
 *   4. `pipelineStages`     (per pipeline)  - every write of the stages of one pipeline (ADR 0008).
 * With one global order and no more than one key per space a wait cycle (deadlock) is impossible. A future
 * operation that needs two users (CRM-034, ownership transfer) takes `ownedWorkspaces` only for the receiver.
 * Keys are hashed from the canonical `::uuid::text` form, so letter case of an id never yields a different key.
 */
export const ADVISORY_LOCK_NS = {
  ownedWorkspaces: 6006,
  workspaceMembers: 6032,
  workspacePipelines: 6037,
  pipelineStages: 6137,
} as const;

/** Serializes the membership mutations of one workspace (the "at least one owner" invariant). First lock of a batch. */
export function workspaceMembersLock(prisma: PrismaService, workspaceId: string): Prisma.PrismaPromise<number> {
  return prisma.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCK_NS.workspaceMembers}, hashtext(${workspaceId}::uuid::text))`;
}

/** Serializes everything that raises the number of workspaces a user owns (`MAX_OWNED_WORKSPACES`). */
export function ownedWorkspacesLock(prisma: PrismaService, userId: string): Prisma.PrismaPromise<number> {
  return prisma.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCK_NS.ownedWorkspaces}, hashtext(${userId}::uuid::text))`;
}

/**
 * Pipelines of one workspace: create, rename, restore (`MAX_ACTIVE_PIPELINES`, active-name uniqueness). First statement
 * of the batch `[lock, gated statement]` at READ COMMITTED (ADR 0008).
 */
export function workspacePipelinesLock(prisma: PrismaService, workspaceId: string): Prisma.PrismaPromise<number> {
  return prisma.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCK_NS.workspacePipelines}, hashtext(${workspaceId}::uuid::text))`;
}

/**
 * Stages of one pipeline: every stage write (positions, `MAX_ACTIVE_STAGES`, names). The key comes from the path id
 * BEFORE the pipeline is known to belong to the workspace: a foreign id only serializes with the same hash for
 * milliseconds and discloses nothing. CRM-040: deal writes take the same key SHARED.
 */
export function pipelineStagesLock(prisma: PrismaService, pipelineId: string): Prisma.PrismaPromise<number> {
  return prisma.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCK_NS.pipelineStages}, hashtext(${pipelineId}::uuid::text))`;
}
