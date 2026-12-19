## [CRM-042] [@backend-developer] [DONE] — 2026-12-19

Bundle: CRM-042 (trash purge + orphan sweep), CRM-043 (owner quota), cleanup of MINIO/S3 keys. Design: `design.md` (15 AC).

**Done**
- Migration `20261219120000_add_attachment_purge_indexes`: indexes `attachments(deleted_at)`, `attachments(uploader_id)`.
- `StorageDriver.list(prefix, {limit, cursor})` for Local and S3; `LocalDriver` errors (put/get/delete/list) → `StorageError` with the error code only.
- `AttachmentPurgeService` (`purgeExpired`, `sweepOrphans`), `AttachmentPurgeScheduler` (two BullMQ job schedulers on the `maintenance` queue, own worker; off in tests / without worker flag / `ATTACHMENT_PURGE_ENABLED=false`).
- Restore past retention → 404; trash list hides expired files; `purgeAt` in the view.
- CRM-043: `QUOTA_OWNER_ATTACHMENT_BYTES` (5 GiB), 409 `Account limit reached: …`.
- Cleanup: `minio`, `minio-init`, `minio_data` removed from compose; `MINIO_*`, `S3_ACCESS_KEY/SECRET_KEY` removed from `.env.example` (+ README/CLAUDE.md mentions). No code read them.
- ADR 0012 point 7 (temporary policy → CRM-044) and ADR 0011 (repeatable jobs) updated.

**Checks (once, at the end)**: build ok; typecheck 0 errors; lint clean; test 68 files / 1659 passed (was 1636); test:e2e 60 files / 1277 passed + 1 todo (was 1267); db:drift: no difference.
New tests: 10 e2e (`test/attachments-purge.e2e-spec.ts`), unit: purge service, scheduler, Local/S3 list, put error, owner quota, retention, env.
