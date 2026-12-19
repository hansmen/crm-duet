# Known limitations

Collected from the handoffs and `PROJECT_STATUS.md` (state at CRM-049). Items marked **before production** should be resolved or
consciously accepted before real users are served.

## Security and abuse
- **CRM-031 — lock-out of a victim:** the per-email login and password-reset limits can be abused to keep a victim from signing in or
  requesting a reset. No per-email+IP/device keying, no CAPTCHA. **Before production.**
- Rate limits in memory (`RATE_LIMIT_STORAGE=memory`, the default) are per instance and reset on restart; production with several
  instances must use `redis`. During a Redis outage login, register and password reset return 503 (fail-closed) and workspace
  writes, refresh and logout are unthrottled (fail-open).
- `POST /v1/auth/register` returns 409 for an existing email (account enumeration) until email confirmation (CRM-025). No 2FA (CRM-026).
- Two parallel refreshes with the same token count as reuse and end the session by design (ADR 0003).
- One database role is used for the app, migrations and (in smoke/CI) administration; there is no least-privilege split yet.
- The audit log is guarded against edits by application code; a database superuser (or a role that can set the guard GUC) can bypass it.
- No malware scanning of uploads.

## Attachments and storage
- **S3 driver is verified only against a mocked client**; no test on a real or S3-compatible bucket. **Before production if S3 is used.**
- Upload slots (concurrent uploads per user and per instance) are in-process, not shared between instances.
- The trash purge policy (30 days, then bytes and row are gone) is **temporary** and to be revisited in CRM-044; the orphan sweep is
  dry-run unless explicitly enabled. With several workspace owners the owner quota follows only the oldest owner (CRM-043).
- The workspace storage prefix is not removed on workspace deletion, which does not exist yet (CRM-034).
- The backup scripts cover the local attachment directory only; S3 needs provider-side versioning/replication.

## Operations
- `/ready` checks the database only: Redis and S3 outages are not reflected there on this branch.
- The queue worker and periodic jobs run inside the API process; a job cut by shutdown is retried (jobs are idempotent).
- No APM/metrics/tracing; logs go to stdout.
- The Docker image and `deploy/docker-compose.prod.yml` are built and validated only in CI; they have not been run on a real host.
  TLS, DNS, the reverse proxy, a secret store and monitoring are not part of the repository.
- Backups are manual/cron-driven; there is no point-in-time recovery (WAL archiving) and no automatic off-host copy.
- Smoke/CI tests use PostgreSQL 17 only; restore across major versions is untested.
- `pnpm audit --prod --audit-level high` passes today; moderate/low advisories and dev dependencies are not gated.

## Product scope not implemented
- Workspace invitations, ownership transfer, workspace deletion (CRM-033, CRM-034); email confirmation and 2FA (CRM-025, CRM-026).
- Activity feed: a late-committed note with an older `created_at` is not shown on an already-read page; the trash view is not covered by the feed index.
- Interactive Prisma transactions are only guarded by a source-scan test (CRM-027).
