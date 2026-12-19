# Project Status

**Last updated:** December 19, 2026

This file is the progress record for the step-by-step backend work. Update it after each completed milestone with the changes made and checks run.

## Current milestone

**All ten roadmap milestones are complete.** M9 (search, reliability, external API support: PR #21–#24) and M10 (production readiness: PR #25, PR #26) are merged to `main`. What remains is optional or needs a user decision (see "Next steps").

**M9 exit check** ([roadmap §9](./docs/backend-learning-roadmap.md)): retried writes are safe (idempotency keys, ADR 0014), important changes are auditable (`audit_events` written by database triggers), search uses PostgreSQL full-text indexes (ADR 0013), and the public contract is a committed `docs/api/openapi.json` with a CI compatibility check.

**M10 exit check** ([roadmap §10](./docs/backend-learning-roadmap.md)): structured JSON logs with request IDs (ADR 0015), `/ready` checks the database and Redis, production configuration is validated at startup (CRM-029), the API ships as a non-root container image with a one-shot migration target, and backup/restore is documented and exercised by the CI `backup / restore smoke` job (restore into a fresh database, row counts and checksums compared, login works on the restored data).

## Completed

- **M10 (deployment and backup), CRM-049 (PR #26):** multi-stage `Dockerfile` (`runtime` non-root with healthcheck, `migrate` one-shot), `deploy/docker-compose.prod.yml` with a placeholder-only `deploy/.env.prod.example`, `scripts/backup.sh` / `restore.sh` / `smoke-deploy.sh` (passwords never in argv; restore verifies checksums and refuses non-empty targets). CI adds `docker build`, `pnpm audit --prod`, CodeQL, the backup/restore smoke job, and dependency review (skipped until the repository's Dependency graph is enabled). Docs: [deployment](./docs/deployment.md), [backup and restore](./docs/backup-restore.md), [architecture](./docs/architecture.md), [known limitations](./docs/known-limitations.md).
- **M10 (observability), CRM-048 with CRM-029 (PR #25):** JSON logs with a per-request ID (`X-Request-Id`, also in error bodies), redaction of e-mails and sensitive fields, an access log, `/ready` with database and Redis checks, production config checks (https CORS, no placeholder or low-variety secrets), an append-only guard on `audit_events`. See [ADR 0015](./docs/adr/0015-structured-logging-and-request-ids.md).
- **M9 (API contract), CRM-047 (PR #24):** committed `docs/api/openapi.json` with a compatibility checker in CI, Redis-backed throttler storage (fail-closed on Redis outages), and [external API notes](./docs/api/external-api.md).
- **M9 (idempotency and audit), CRM-046 (PR #23):** `Idempotency-Key` on create endpoints (PostgreSQL table with a lease, replay of the stored response) and an audit log written by triggers. See [ADR 0014](./docs/adr/0014-idempotency-keys-and-audit-log.md).
- **M9 (search), CRM-045 (PR #22):** `GET /v1/workspaces/:workspaceId/search` over companies, contacts, and deals using trigger-maintained `tsvector` columns and GIN indexes. See [ADR 0013](./docs/adr/0013-full-text-search.md).
- **M9 (attachment lifecycle), CRM-042 and CRM-043 (PR #21):** trash purge after 30 days (a temporary policy; revisit in CRM-044), an orphan-object sweep that is off by default and has a circuit breaker, and a per-owner attachment byte quota.
- **M5 (authentication), CRM-023:** refresh-token rotation with reuse detection, logout, per-request session check in the guard, a limit of 10 active sessions per user, and in-memory rate limits on auth routes. Closes the M5 exit check. See [ADR 0003](./docs/adr/0003-authentication-sessions.md).
- **M6 (workspaces), CRM-006:** `/v1/workspaces/:workspaceId/...` path, membership guard, roles, and a reusable isolation test template. See [ADR 0004](./docs/adr/0004-workspace-selector-in-path.md).
- **M6 (members), CRM-032:** list, role change, removal, and leave, with the "at least one owner" invariant under races. Offset pagination envelope per [ADR 0005](./docs/adr/0005-list-pagination-offset-envelope.md).
- **M7 (companies), CRM-007:** CRUD, search and sorting, soft delete and restore. See [ADR 0006](./docs/adr/0006-soft-delete-pattern.md).
- **M7 (contacts), CRM-036:** CRUD, contact-to-company link, email uniqueness among active contacts. See [ADR 0007](./docs/adr/0007-tenant-safe-references-between-resources.md).
- **M7 (pipelines and stages), CRM-037:** default "Sales" pipeline, ordered stages with dense positions, and stage types. See [ADR 0008](./docs/adr/0008-ordered-child-collections.md) and [ADR 0009](./docs/adr/0009-default-workspace-data.md).
- **M7 (deals), CRM-040:** deals with stage, contact, and company links; amount in minor units with ISO 4217 currency; move within a pipeline; delete of a stage or pipeline with active deals returns 409.
- **M7 (tasks), CRM-038:** CRUD, links to contact, company, or deal, assignee who is a workspace member, due dates, and filters.
- **M7 (activity), CRM-039:** timeline of notes and deal events (created, stage changed) for contacts, companies, and deals; cursor pagination per [ADR 0010](./docs/adr/0010-cursor-pagination.md).
- **M8 (tech-debt batch), CRM-027, CRM-028, CRM-030, CRM-035 (PR #17):** a source-scan guard test that forbids interactive `$transaction` calls (no client wrapper; see the limitations below); batched cleanup of expired and revoked sessions and refresh tokens on a timer; Prisma error logs limited to name and code; a per-user write rate limit and per-workspace record quotas for companies, contacts, deals, and tasks; a cap on the `q` search parameter for contacts.
- **M8 (password reset), CRM-024 (PR #18):** `POST /v1/auth/password-reset/request` and `/confirm`, non-enumerating. The request enqueues a `password-reset-email` job on BullMQ (Redis) and the in-process worker sends the link over SMTP (Mailpit locally). Tokens are HMAC-derived and stored only as hashes; the link carries no secret in Redis or the database. Migration `password_reset_tokens`; the newest link wins. See [ADR 0011](./docs/adr/0011-background-jobs-bullmq.md). Security review: 0 blocker and 0 major findings.
- **M8 (attachments), CRM-008 with CRM-041 (PR #19):** upload, list, get, download, soft delete, and restore for attachments on companies, contacts, and deals at `/v1/workspaces/:workspaceId/attachments`. Storage goes through a `StorageDriver` interface: a local-filesystem driver for dev and tests, and an S3 driver (AWS SDK v3) for production. File type comes from magic bytes against an allowlist; downloads stream through the API with `Content-Disposition: attachment`, `nosniff`, a sandboxing CSP, and `no-store`. Per-workspace quotas for count and bytes include soft-deleted rows. Upload slots (per user and per instance) bound memory. See [ADR 0012](./docs/adr/0012-attachment-storage.md).
- **M8 (flaky test), CRM-041:** the flaky `activities-concurrency.int-spec` R1 test assumed an event order for events with equal `created_at` (millisecond ties). The probe confirmed the cause was in the test, not a race in `moveDealSql`; the test now follows the links instead.
- Earlier (M1–M5): the entries below are kept as they were.
- Inspected the starter repository and created an English backend-first roadmap.
- Left the two Ukrainian documents in `docs/plan` unchanged.
- Translated Ukrainian comments in `.env`, `.env.example`, and `docker-compose.yml`.
- Verified `.env` and `docs/plan` are ignored by Git; `.env.example` remains allowed.
- Started PostgreSQL, Redis, and Mailpit through Docker Compose.
- Generated the NestJS application in `apps/api` and added root scripts for development, build, tests, type-checking, and linting.
- Added `GET /health`, returning `{"status":"ok"}`.
- Added root project setup instructions in `README.md`.
- Added environment validation with a Zod schema (`apps/api/src/config/env.schema.ts`); invalid or missing values stop the process, and placeholder JWT secrets are rejected in production.
- Added the global HTTP setup in `apps/api/src/setup-app.ts`: `helmet`, `cookie-parser`, CORS allow-list, URI versioning (`/v1/...`; `/health` is version-neutral), global Zod validation, `AllExceptionsFilter` with one error shape `{ statusCode, error, message, path, timestamp }`, and Swagger UI at `/docs`.
- Fixed missing API dependencies (CRM-001, commit `97ca76b`).
- Added PostgreSQL access with Prisma (CRM-004, [ADR 0002](./docs/adr/0002-prisma-7-driver-adapter-and-test-database.md)): initial migration, idempotent seed, and `GET /ready`.
- Added root database scripts (`db:setup`, `db:migrate`, `db:seed`, `db:test:migrate`, `db:drift`, and others); integration and e2e tests use a separate `TEST_DATABASE_URL` database whose name ends with `_test`.
- Extended CI with a `postgres:17-alpine` service and the migration and drift steps.
- Added authentication, first slice (CRM-005, PR #6): register, login, and `GET /v1/auth/me` with cookie-based sessions ([ADR 0003](./docs/adr/0003-authentication-sessions.md), option A), Argon2id passwords, and non-enumerating login.
- Added CSRF protection, a deny-by-default access guard, and Swagger documentation for the auth endpoints.

## Verification

Last verified on 2026-12-19 on branch `docs/M10-status` (contains PR #21–#26), from the repository root:

- `pnpm build`, `pnpm typecheck`, `pnpm lint` — passed (lint: 0 errors, 6 warnings in one spec file, deferred).
- `pnpm db:drift` — no difference detected.
- `pnpm test` — passed, 1792 unit tests (81 files).
- `pnpm test:e2e` — passed, 1543 e2e and integration tests + 1 todo (73 files).
- CI for PR #25 and PR #26 was green on the final heads, including `docker build`, `pnpm audit`, CodeQL, and the backup/restore smoke job.

## Current limitations

- Rate limits on auth routes (CRM-023), the write rate limit (CRM-035), and the attachment upload slots are in memory, per API instance, and reset on restart. Behind a reverse proxy set `TRUST_PROXY` to the number of proxy hops. The attachment upload path requires the proxy to buffer the request or forward `Content-Length`; a chunked upload gets 411. The throttler storage moved to Redis in CRM-047; per-email lockout remains (CRM-031).
- Two parallel refreshes with the same token count as reuse and end the session by design (ADR 0003); clients must serialise refresh.
- Interactive transactions are not guarded by a client wrapper: the CRM-027 test only fails the build if one is added (a source-scan guard). A client whose `query_timeout` fires mid-transaction is not discarded yet.
- Activity feed (ADR 0010 §8): a note or event committed late with an older `created_at` is not shown on an already-read page. The trash view (`deleted=only`) is not covered by the feed index (review minor, CRM-039).
- `POST /v1/auth/register` returns 409 for an existing email, which reveals whether an account exists until email confirmation is added (CRM-025).
- Per-email login lockout is not implemented; the per-email limit can be abused to lock out a victim (CRM-031). The same applies to password reset: the per-email limit can keep a victim from requesting a reset (ADR 0011).
- Production SMTP must use TLS; the mailer enforces `requireTLS` when `SMTP_SECURE=false` in production. The full list of deployment limitations is in [docs/known-limitations.md](./docs/known-limitations.md).
- Password reset: no "password changed" notification yet; the worker runs inside the API process; shutdown order of the worker against the database is not guaranteed (a job cut by shutdown is retried, and jobs are idempotent).
- Attachments: the S3 driver is verified only against a mocked client. A smoke test on a real or S3-compatible bucket is required before production (M10). There is no malware scanning. Deleted attachments are purged after 30 days; this policy is temporary and will be revisited (CRM-044). The workspace prefix is not removed on workspace deletion (CRM-034).
- Workspace invitations, ownership transfer, and workspace deletion are not implemented (CRM-033, CRM-034).
- Email confirmation and 2FA are not implemented (CRM-025, CRM-026).
- The test database `crm_test` is not created automatically; create it once (see `README.md`).
- `pnpm test:e2e` needs `.env` (or equivalent environment variables), with Redis and Mailpit reachable: `DATABASE_URL`, `TEST_DATABASE_URL` (a database whose name ends with `_test`), the JWT secrets, and `REDIS_URL`.

## Next steps

Synced with `docs/team/BACKLOG.md` (as of 2026-12-19):

- [x] M5–M8 tickets (see "Completed").
- [x] M9 tickets: CRM-042, CRM-043, CRM-045, CRM-046, CRM-047 done.
- [x] M10 tickets: CRM-029, CRM-048, CRM-049 done.
- [ ] CRM-044 — Revisit the 30-day attachment purge policy (the user's marker; it deletes data).
- [ ] CRM-034 — Ownership transfer and workspace deletion; data deletion needs the user's decision. Must also remove the `ws/<id>/` storage prefix.
- [ ] CRM-031 — Per-email login lockout keyed on email and IP, or a device cookie or CAPTCHA.
- [ ] CRM-025, CRM-026, CRM-033 — Email confirmation, 2FA, workspace invitations (optional).
- [ ] Real S3 smoke test against a real or S3-compatible bucket; enable the repository's Dependency graph and set `DEPENDENCY_REVIEW_ENABLED=true`.
- [ ] Deferred review minors from CRM-048 are listed in `docs/work/CRM-048-observability-readiness/handoff.md`.

See [README.md](./README.md) for setup and run commands.
