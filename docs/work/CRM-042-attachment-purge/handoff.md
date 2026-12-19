# Handoff CRM-042 / CRM-043 / cleanup → @qa-engineer ∥ @code-reviewer

Branch `feature/CRM-042-attachment-purge` (PR #21; fix round on top of the commit, not committed yet). Read `design.md` (15 AC) first.

**Decisions to check**
- Purge order: object first, then row (row delete guarded by `deleted_at < cutoff`); restore uses the same cutoff, so there is no restore/purge race.
- Restore past the window = **404** (same as after purge); expired rows are hidden from the trash list; `purgeAt` added to `AttachmentView`.
- Owner account = the oldest `owner` membership of the workspace (`created_at`, `user_id`). With several owners the quota follows that one user; ownership transfer moves usage with it. Test fixtures back-date memberships (the quota test accounts for it).
- Sweep cursor is in memory (restart = new walk). One run ≤ 10 batches.
- Scheduler is a separate `maintenance` queue + worker, not `WorkerHost` (which is bound to the `email` queue).

**Known limitation (CRM-043):** with several owners the quota follows only the oldest owner; owner changes move usage between accounts; the other owners are not charged. Logic unchanged.

**Fix round:** sweep is off by default (dry-run) with a circuit breaker; cutoff from the DB clock; shutdown waits ≤ 5 s for the running job; skipped run is logged.

**Not verifiable here**: real Redis scheduler tick (unit-tested with a mocked BullMQ; not run live), S3 `list` (mocked client only).

**Deferred**
- Stale `*.tmp` files of a crashed `LocalDriver.put` are not swept.
- Session cleanup (`setInterval`) could move to a job scheduler.
- `.env` (not tracked) still has the old MINIO keys; harmless.
