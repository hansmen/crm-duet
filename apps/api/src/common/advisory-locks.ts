/**
 * Registry of key spaces for `pg_advisory_xact_lock(int4, int4)`: the first key is the namespace below,
 * the second one identifies the guarded entity (e.g. `hashtext(userId)`). Keep the numbers unique.
 */
export const ADVISORY_LOCK_NS = { ownedWorkspaces: 6006 } as const;
