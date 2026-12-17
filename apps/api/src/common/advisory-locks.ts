import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Registry of key spaces for `pg_advisory_xact_lock(int4, int4)`: the first key is the namespace below,
 * the second one identifies the guarded entity (e.g. `hashtext(userId)`). Keep the numbers unique.
 *
 * LOCK ORDER (CRM-032 design 4.3). A transaction takes at most one key of each space, always in this order:
 *   1. `workspaceMembers`   (per workspace) - every mutation of the memberships of an existing workspace;
 *   2. `ownedWorkspaces`    (per user)      - creating a workspace, or granting `owner` to that user;
 *   3. `workspacePipelines` (per workspace) - create, rename and restore of a pipeline (ADR 0008);
 *   4. `pipelineStages`     (per workspace + pipeline) - every write of the stages of one pipeline (ADR 0008).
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

/** What the pipeline key is derived from: the id of a pipeline, of one of its stages, or of one of its deals. */
export type PipelineLockTarget = { pipelineId: string } | { stageId: string } | { dealId: string };

// Constant fragments, never built from input (the only `Prisma.raw` of this file).
const LOCK_FUNCTION = {
  exclusive: Prisma.raw('pg_advisory_xact_lock'),
  shared: Prisma.raw('pg_advisory_xact_lock_shared'),
} as const;

/**
 * Stages of one pipeline: every stage write (positions, `MAX_ACTIVE_STAGES`, names, delete), and the deal writes that put
 * an active deal into a stage (create, move, restore: SHARED, so deal writers of one pipeline never wait for each other).
 *
 * The key is `hashtext(workspaceId || ':' || <pipeline id READ FROM A ROW OF THIS WORKSPACE>)`, computed in SQL
 * (CRM-040 S0, closes security minor 2a of CRM-037): the id from the path/body is only used to find a row with
 * `workspace_id = ws`; an unknown or foreign id gives NULL, `hashtext(NULL)` is NULL and the (strict) lock function
 * takes NO lock, so a caller can neither queue behind nor hold up the writers of a pipeline it does not own. The
 * statement that follows answers 404 for such an id on its own. No `deleted_at` condition on purpose: restore reads
 * deleted rows, and the statement after the lock checks the state. All three sources give the same text key
 * (`uuid::text`), so a pipeline, its stages and its deals map to ONE key per pipeline.
 */
export function pipelineStagesLock(
  prisma: PrismaService,
  workspaceId: string,
  target: PipelineLockTarget,
  mode: 'exclusive' | 'shared' = 'exclusive',
): Prisma.PrismaPromise<number> {
  const source =
    'pipelineId' in target
      ? Prisma.sql`SELECT id FROM pipelines WHERE workspace_id = ${workspaceId}::uuid AND id = ${target.pipelineId}::uuid`
      : 'stageId' in target
        ? Prisma.sql`SELECT pipeline_id FROM stages WHERE workspace_id = ${workspaceId}::uuid AND id = ${target.stageId}::uuid`
        : Prisma.sql`SELECT pipeline_id FROM deals WHERE workspace_id = ${workspaceId}::uuid AND id = ${target.dealId}::uuid`;
  return prisma.$executeRaw(
    Prisma.sql`SELECT ${LOCK_FUNCTION[mode]}(${ADVISORY_LOCK_NS.pipelineStages}, hashtext(${workspaceId}::uuid::text || ':' || (${source})::text))`,
  );
}
