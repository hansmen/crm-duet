# Project Status

**Last updated:** December 17, 2026

This file is the progress record for the step-by-step backend work. Update it after each completed milestone with the changes made and checks run.

## Current milestone

**Milestone 7 — Core CRM API: complete with CRM-039 (PR #16, in final merge).** Milestones 5 and 6 are complete. M7 delivers companies, contacts, pipelines and stages, deals, tasks, and the activity timeline, each with workspace isolation tests. Decisions are recorded in ADRs [0004](./docs/adr/0004-workspace-selector-in-path.md) to [0010](./docs/adr/0010-cursor-pagination.md). The next milestone is M8 (asynchronous and file capabilities) per the [backend learning roadmap](./docs/backend-learning-roadmap.md).

## Completed

- **M5 (authentication), CRM-023:** refresh-token rotation with reuse detection, logout, per-request session check in the guard, a limit of 10 active sessions per user, and in-memory rate limits on auth routes. Closes the M5 exit check. See [ADR 0003](./docs/adr/0003-authentication-sessions.md).
- **M6 (workspaces), CRM-006:** `/v1/workspaces/:workspaceId/...` path, membership guard, roles, and a reusable isolation test template. See [ADR 0004](./docs/adr/0004-workspace-selector-in-path.md).
- **M6 (members), CRM-032:** list, role change, removal, and leave, with the "at least one owner" invariant under races. Offset pagination envelope per [ADR 0005](./docs/adr/0005-list-pagination-offset-envelope.md).
- **M7 (companies), CRM-007:** CRUD, search and sorting, soft delete and restore. See [ADR 0006](./docs/adr/0006-soft-delete-pattern.md).
- **M7 (contacts), CRM-036:** CRUD, contact-to-company link, email uniqueness among active contacts. See [ADR 0007](./docs/adr/0007-tenant-safe-references-between-resources.md).
- **M7 (pipelines and stages), CRM-037:** default "Sales" pipeline, ordered stages with dense positions, and stage types. See [ADR 0008](./docs/adr/0008-ordered-child-collections.md) and [ADR 0009](./docs/adr/0009-default-workspace-data.md).
- **M7 (deals), CRM-040:** deals with stage, contact, and company links; amount in minor units with ISO 4217 currency; move within a pipeline; delete of a stage or pipeline with active deals returns 409.
- **M7 (tasks), CRM-038:** CRUD, links to contact, company, or deal, assignee who is a workspace member, due dates, and filters.
- **M7 (activity), CRM-039:** timeline of notes and deal events (created, stage changed) for contacts, companies, and deals; cursor pagination per [ADR 0010](./docs/adr/0010-cursor-pagination.md).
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

Last verified on 2026-12-17 on the feature branch `feature/CRM-039-activity` (head `bba099a`), by the executor (@backend-developer) and QA (@qa-engineer), as recorded in `docs/work/CRM-039-activity/log.md` and `qa-report.md`:

- `pnpm build`, `pnpm typecheck`, `pnpm lint` — passed.
- `pnpm test` — passed, 1428 unit tests (50 files).
- `pnpm test:e2e` — passed, 1059 e2e and integration tests + 1 todo (47 files), plus 5 new QA e2e tests (`activities-qa.e2e-spec.ts`, run with the concurrency integration spec: 14/14).
- `pnpm db:drift` — no drift.
- CI on PR #16: green on the final head (the first run failed on `source-hygiene.spec.ts`: a literal ZWJ in the QA test, fixed by escaping it).
- Evidence for M7: branch `evidence`, folder `CRM-039-M7/` (9 screenshots and Swagger).

## Current limitations

- Rate limits on auth routes (CRM-023) are in memory, per API instance, and reset on restart. Behind a reverse proxy set `TRUST_PROXY` to the number of proxy hops. The rate limit and quota on writes for workspaces and resources are not implemented (CRM-035).
- Two parallel refreshes with the same token count as reuse and end the session by design (ADR 0003); clients must serialise refresh.
- Writes use batch transactions instead of interactive ones. Discarding a client after `query_timeout` is deferred (CRM-027).
- Expired or revoked sessions and refresh tokens are not cleaned up (CRM-028).
- Outbox and audit log are not implemented; they belong to M9.
- Activity feed (ADR 0010 §8): a note or event committed late with an older `created_at` is not shown on an already-read page. The trash view (`deleted=only`) is not covered by the feed index (review minor, CRM-039).
- `POST /v1/auth/register` returns 409 for an existing email, which reveals whether an account exists until email confirmation is added (CRM-025).
- Per-email login lockout is not implemented; the per-email limit can be abused to lock out a victim (CRM-031).
- `NODE_ENV` defaults to `development`, which disables the `Secure` cookie flag and the placeholder-secret check. Set `NODE_ENV=production` before any deployment (CRM-029).
- Error logs for Prisma errors are not yet limited to name and code (CRM-030).
- Password reset, email confirmation, and 2FA are not implemented (CRM-024, CRM-025, CRM-026).
- Workspace invitations and ownership transfer or workspace deletion are not implemented (CRM-033, CRM-034).
- Redis and Mailpit are running but are not used by the API.
- MinIO's current image references cannot be pulled. Use `docker compose up -d postgres redis mailpit`; choose a supported object-storage option before implementing file uploads (CRM-008).
- The test database `crm_test` is not created automatically; create it once (see `README.md`).
- `pnpm test:e2e` needs `.env` (or equivalent environment variables): `DATABASE_URL`, `TEST_DATABASE_URL` (a database whose name ends with `_test`), and the JWT secrets.

## Next steps

Synced with `docs/team/BACKLOG.md` (as of 2026-12-17):

- [x] M5–M6 tickets: CRM-005, CRM-006, CRM-007, CRM-023, CRM-032 (plus CRM-001 to CRM-004, CRM-010, CRM-011 and the hardening tickets).
- [x] M7 tickets: CRM-036, CRM-037, CRM-038, CRM-040 done. CRM-039 is in final merge (PR #16); its backlog status is set by @orchestrator after merge.
- [ ] Decision needed from the user: CRM-034 (ownership transfer and workspace deletion; data deletion), CRM-033 (invitations), CRM-008 (S3-compatible storage choice), CRM-024–026 (password reset, email confirmation, 2FA), and CRM-035 (write rate limit and quota).
- [ ] CRM-027 — Wrapper over `@prisma/adapter-pg` that discards the client of an interactive transaction after `query_timeout`.
- [ ] CRM-028 — Clean up expired or revoked sessions and refresh tokens.
- [ ] CRM-029 — Before the first deployment: require `NODE_ENV=production` for secure cookies and secret checks; check the entropy of `JWT_*` secrets.
- [ ] CRM-030 — Limit Prisma error logs to name and code.
- [ ] CRM-031 — Per-email login lockout: key on email and IP, or a device cookie or CAPTCHA; shared rate-limit store (Redis).
- [ ] CRM-009 — Sync documentation with the code.

Next milestone: M8 (asynchronous and file capabilities), per the [backend learning roadmap](./docs/backend-learning-roadmap.md).

See [README.md](./README.md) for setup and run commands.
