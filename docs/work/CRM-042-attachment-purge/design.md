# CRM-042 + CRM-043 + cleanup — design (one PR)

Decision of the user (`docs/work/M8-decisions.md` §4): the attachment trash is purged for good after 30 days. **Temporary policy**, revisit = CRM-044.

## Purge of the trash (CRM-042)
- `ATTACHMENT_TRASH_RETENTION_DAYS` (default 30). `cutoff = now − days`. A file is *restorable* while `deleted_at >= cutoff`, *purgeable* when `deleted_at < cutoff`. One helper (`attachment-retention.ts`) is used by restore, the trash list and the job.
- **Order (crash-safe):** read a batch of purgeable rows → delete the **object** (idempotent) → delete the **row** (`WHERE id AND deleted_at < cutoff`). A crash after step 2 leaves a row without bytes that is already unrestorable and is finished by the next run; a crash before loses nothing. The reverse order would leave unreferenced bytes. A storage error skips that row (kept, retried next run).
- Race with restore: impossible by construction, since restore only touches `deleted_at >= cutoff` and the cutoff only moves forward. **One clock:** `now` for the cutoff is the database's (`SELECT now()`, `common/database-now.ts`) in restore, the trash list and the purge job (simplest option: one extra round trip, no schema or SQL rewrite). With the instance clock, a skewed instance could restore a file the purge job already counted as expired and leave a row without bytes.
- **Restore past the window → 404** `Attachment not found` (same answer as after the purge; a client cannot and need not tell them apart; 410 would be wrong for rows the job has not reached yet). The trash list hides such rows and shows `purgeAt = deletedAt + days` (null for active files).
- **Orphan sweep (a separate deletion path; the user approved only purging the trash):** **off by default** (`ATTACHMENT_ORPHAN_SWEEP_ENABLED=false` = dry-run: counts and logs candidates, deletes nothing). **Circuit breaker:** a run collects its candidates first; if there are more than `ATTACHMENT_ORPHAN_SWEEP_MAX_PER_RUN` (100) or more than 10% of the old objects it scanned, it deletes nothing and logs an error (an old restored database makes every file look orphaned). `StorageDriver.list(prefix, {limit, cursor})` (new; Local and S3, only keys of the strict pattern). Objects under `ws/` older than `ATTACHMENT_ORPHAN_MIN_AGE_HOURS` (24) with no row matching **workspace and id** (deleted rows count as rows) are deleted. A run scans at most 10 batches and resumes from an in-memory cursor (a restart starts over: slower, not wrong).
- **Scheduling:** BullMQ job schedulers (`upsertJobScheduler`) on a new `maintenance` queue: `attachment-purge` every `ATTACHMENT_PURGE_INTERVAL_MINUTES` (60), `attachment-orphan-sweep` every `ATTACHMENT_SWEEP_INTERVAL_MINUTES` (360); batch `ATTACHMENT_PURGE_BATCH_SIZE` (100, `LIMIT`). Registration is idempotent (every instance may do it); BullMQ gives each tick to one worker. Off unless `QUEUE_WORKER_ENABLED` and `ATTACHMENT_PURGE_ENABLED`; **never** when `NODE_ENV=test`. Tests call `AttachmentPurgeService` directly.
- Migration: indexes on `attachments(deleted_at)` (purge scan) and `attachments(uploader_id)` (FK `ON DELETE SET NULL`).
- `LocalDriver` wraps file-system errors (put, get, delete, list) in `StorageError` carrying the error code only (no paths).

## Quota per account (CRM-043)
`QUOTA_OWNER_ATTACHMENT_BYTES` (default 5 GiB). The account of a workspace = its oldest owner (`memberships.role='owner'`, by `created_at`, then `user_id`). Usage = bytes of all attachments (deleted included until purged) in every workspace whose account is that user. **Known limitation:** with several owners the usage follows ONE user (the oldest owner); promoting or removing owners moves a workspace's usage between accounts, and a workspace's other owners are not charged. Accepted for now, logic unchanged. Checked in `upload` after the workspace quota → 409 `Account limit reached: …`. Check-then-insert without a lock (as CRM-035/D10): concurrent uploads can overshoot, bounded by the write rate limit.

## Cleanup
Remove `minio`, `minio-init`, `minio_data` from `docker-compose.yml` and `MINIO_*`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` (and the active MinIO values of `S3_*`) from `.env.example`; nothing in `src/` reads them (checked); S3 credentials come from the AWS SDK chain.

## AC (→ tests)
1. Purge removes bytes and row of files deleted before the cutoff; newer and active files stay (e2e).
2. Object first, row second; row delete guarded by the cutoff (unit).
3. Crash between the steps: next run finishes; second run is a no-op (e2e).
4. A storage error keeps the row and does not stop the batch (unit).
5. Batches continue after the last id; a run is bounded (unit, e2e).
6. Restore past the window → 404, row still present until the job runs; inside the window → 200 (e2e).
7. Trash list hides expired files and returns `purgeAt` (e2e, unit).
8. Sweep deletes old rowless objects only; keeps rows (deleted too), young objects; row of another workspace does not protect (e2e, unit).
9. Sweep is resumable by cursor (e2e, unit).
10. `list` of Local and S3: pattern-only keys, order, paging, errors reduced (unit).
11. `LocalDriver.put` error → `StorageError`, no path (unit).
12. Schedulers: two repeatable jobs on `maintenance`; off for test / flag / no worker; Redis failure does not break boot; dispatch by name (unit).
13. Owner quota: same account across workspaces, deleted counted, other account unaffected, purge frees bytes, 409 text (e2e, unit).
14. Env defaults and bounds (unit).
15. Indexes exist, `db:drift` clean.
16. Sweep: flag off = dry-run; breaker (absolute limit, 10%) deletes nothing and logs an error (unit).
17. Purge and restore use the database clock; shutdown waits up to 5 s for the running job; a skipped run is logged (unit).

## Risks
A wrongly restored (older) database would make files look orphaned: mitigated by the flag (off), the circuit breaker and backing up DB and storage together. Stale `*.tmp` of a crashed local `put` are not swept (deferred).
