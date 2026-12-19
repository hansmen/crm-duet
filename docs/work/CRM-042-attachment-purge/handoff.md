# Handoff CRM-042 / CRM-043 / cleanup → @qa-engineer ∥ @code-reviewer

Branch `feature/CRM-042-attachment-purge`, **not committed**. Read `design.md` (15 AC) first.

**Decisions to check**
- Purge order: object first, then row (row delete guarded by `deleted_at < cutoff`); restore uses the same cutoff, so there is no restore/purge race.
- Restore past the window = **404** (same as after purge); expired rows are hidden from the trash list; `purgeAt` added to `AttachmentView`.
- Owner account = the oldest `owner` membership of the workspace (`created_at`, `user_id`). With several owners the quota follows that one user; ownership transfer moves usage with it. Test fixtures back-date memberships (the quota test accounts for it).
- Sweep cursor is in memory (restart = new walk). One run ≤ 10 batches.
- Scheduler is a separate `maintenance` queue + worker, not `WorkerHost` (which is bound to the `email` queue).

**Not verifiable here**: real Redis scheduler tick (unit-tested with a mocked BullMQ; not run live), S3 `list` (mocked client only).

**Deferred**
- Stale `*.tmp` files of a crashed `LocalDriver.put` are not swept.
- The sweep has no "too many orphans" brake besides the per-run scan limit (design, Risks).
- Session cleanup (`setInterval`) could move to a job scheduler.
- `.env` (not tracked) still has the old MINIO keys; harmless.
