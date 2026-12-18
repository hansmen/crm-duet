# DEBT-batch-1 handoff

Merged: PR #17 → main `27c4fb9`.

Done: CRM-030, CRM-027 (guard test, no wrapper), CRM-028 (service + timer), CRM-035 (write rate limit, quotas, `q` split limit). See `log.md`, `design.md`.

Deferred:
- Deals quota has no dedicated e2e (same wiring as companies/contacts/tasks, which are covered); no unit test of `WorkspaceQuotaService` itself.
- Activities (notes) have no quota; pipelines rely on `MAX_ACTIVE_PIPELINES`.
- Purge of old soft-deleted records (they are not counted in the quota).
- Redis throttler storage and a BullMQ repeatable job for session cleanup: M8.
- Quota check lives in controllers (services' constructors are used in ~10 specs); can move into services later.
- `unref()` of the cleanup timer is not asserted by a test.

## Deferred from code review (PR #17, APPROVED) — S0 of the next ticket
- minor: restore in companies/contacts/deals/tasks controllers calls `assertRoom` before the lookup → at the cap, restoring a missing id returns 409 instead of 404.
- minor (perf): quota COUNT has no partial index `(workspace_id) WHERE deleted_at IS NULL` per table.
- minor (perf): no index on `sessions.expires_at` / `revoked_at` for cleanup batches (M8).
- nit: `WriteRateLimitGuard` `Retry-After` should use `timeToBlockExpire` when blocked.
- nit: `SessionCleanupService.onModuleDestroy` does not await a running sweep.
- Fixed by the orchestrator: source-scan regex now catches `$transaction<T>(…)`; duplicate blank line in `env.schema.spec.ts`.
