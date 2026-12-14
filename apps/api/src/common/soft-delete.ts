export type RecordState = 'active' | 'deleted';

/**
 * The `where` base of EVERY Prisma call on a soft-deletable model (ADR 0006): the workspace (tenant isolation) and the
 * state the operation starts from. `'active'` = `deleted_at IS NULL`; `'deleted'` (trash reads and restore only) =
 * `deleted_at IS NOT NULL`. Use it as `{ ...scoped(ctx.workspaceId), id }`; a bare `{ workspaceId }` is a review blocker.
 */
export const scoped = (workspaceId: string, state: RecordState = 'active') =>
  ({ workspaceId, deletedAt: state === 'active' ? null : { not: null } }) as const;
