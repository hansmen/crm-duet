# DEBT-batch-1 handoff

Done: CRM-030, CRM-027 (guard test, no wrapper), CRM-028 (service + timer), CRM-035 (write rate limit, quotas, `q` split limit). See `log.md`, `design.md`.

Deferred:
- Deals quota has no dedicated e2e (same wiring as companies/contacts/tasks, which are covered); no unit test of `WorkspaceQuotaService` itself.
- Activities (notes) have no quota; pipelines rely on `MAX_ACTIVE_PIPELINES`.
- Purge of old soft-deleted records (they are not counted in the quota).
- Redis throttler storage and a BullMQ repeatable job for session cleanup: M8.
- Quota check lives in controllers (services' constructors are used in ~10 specs); can move into services later.
- `unref()` of the cleanup timer is not asserted by a test.
