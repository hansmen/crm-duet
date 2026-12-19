# Milestone 8 — user decisions (2026-12-17)

1. **Redis and Mailpit:** installed without Docker in the dev container (apt `redis-server`, Mailpit release binary); in CI as `services:` (redis, mailpit). No paid services.
2. **First BullMQ job:** password reset email (CRM-024): token email via queue + Mailpit. Touches auth, so it gets a separate security review.
3. **File storage (CRM-008):** `StorageDriver` interface with a local-filesystem driver for dev/tests and an S3 driver (AWS SDK) for production. No cloud bucket for now.

## Attachment trash purge (2026-12-19, CRM-042)

4. **Trash purge:** attachments that stay in the trash for 30 days are purged for good (bytes and row); restore is not possible after that. The user approved this **as a temporary policy, to be revisited later** (see CRM-044 in the backlog).
