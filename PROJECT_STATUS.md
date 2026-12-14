# Project Status

**Last updated:** December 13, 2026

This file is the progress record for the step-by-step backend work. Update it after each completed milestone with the changes made and checks run.

## Current milestone

**Milestone 5 — Implement authentication: implementation done (CRM-005 and CRM-023), in review; only password reset (CRM-024, P1) is left and it is not part of the exit check.** Register, login, and `GET /v1/auth/me` are implemented with cookie-based sessions (ADR 0003, option A) and merged (CRM-005, PR #6). CRM-023 adds refresh-token rotation with reuse detection, logout, session revocation (checked by the guard on every request), a limit of 10 active sessions per user, and rate limiting on the auth routes; it closes the milestone's exit check. The Milestone 4 exit check (an HTTP operation that writes and reads data) is met by `POST /v1/auth/register` together with `GET /v1/auth/me`. Redis, email, and object storage are not used by the API yet.

**Milestone 6 — Workspace isolation and roles: implemented with CRM-006 (workspaces, membership guard, isolation tests) and CRM-032 (member management); CRM-032 is in QA and review.** CRM-032 adds `GET /v1/workspaces/:workspaceId/members` (paginated, [ADR 0005](./docs/adr/0005-list-pagination-offset-envelope.md)), `PATCH .../members/:userId` (owner changes a role) and `DELETE .../members/:userId` (`me` = leave). The invariant "a workspace always has at least one owner" and `MAX_OWNED_WORKSPACES` on promotion hold under races (advisory locks plus one CTE statement in a batch transaction, no migration).

## Completed

- Inspected the starter repository and created an English backend-first roadmap.
- Left the two Ukrainian documents in `docs/plan` unchanged.
- Translated Ukrainian comments in `.env`, `.env.example`, and `docker-compose.yml`.
- Verified `.env` and `docs/plan` are ignored by Git; `.env.example` remains allowed.
- Started PostgreSQL, Redis, and Mailpit through Docker Compose.
- Generated the NestJS application in `apps/api` and added root scripts for development, build, tests, type-checking, and linting.
- Added `GET /health`, returning `{"status":"ok"}`.
- Added root project setup instructions in `README.md`.
- Added environment validation: `ConfigModule` loads `.env` (from `apps/api` or the repository root) and validates it at startup with a Zod schema (`apps/api/src/config/env.schema.ts`); invalid or missing values stop the process with a readable message, and placeholder JWT secrets are rejected in production. Covered by 4 unit tests in `env.schema.spec.ts`.
- Added the global HTTP setup in `apps/api/src/setup-app.ts`, shared by `main.ts` and the e2e tests: `helmet`, `cookie-parser`, CORS allow-list from `CORS_ORIGIN` (comma-separated, credentials enabled), URI versioning (`/v1/...`; `/health` is version-neutral), global Zod validation via `StandardSchemaValidationPipe`, and `AllExceptionsFilter` with one error shape `{ statusCode, error, message, path, timestamp }`.
- Added Swagger UI at `/docs` (OpenAPI JSON at `/docs-json`).
- Fixed missing API dependencies (CRM-001, commit `97ca76b`): added `@nestjs/config`, `@nestjs/swagger`, `zod`, `helmet`, `cookie-parser` and `@types/cookie-parser` to `apps/api/package.json` with the matching `pnpm-lock.yaml` update. Previously only the Windows script `scripts/setup.cmd` installed them, so a fresh clone did not build.
- Added PostgreSQL access with Prisma (CRM-004, [ADR 0002](./docs/adr/0002-prisma-7-driver-adapter-and-test-database.md)): Prisma 7.10.1 with the `prisma-client` generator (output `apps/api/src/generated/`, git-ignored, generated on `pnpm install`/`pnpm build`), `@prisma/adapter-pg`, and a global `PrismaModule`/`PrismaService`.
- Added the initial migration `20261212223452_init` (`users` with case-insensitive `citext` email, `workspaces`, `memberships` with a role enum, unique `(workspace_id, user_id)`), and an idempotent, transactional seed (2 workspaces, 5 users, 6 memberships; refuses to run with `NODE_ENV=production`).
- Added `GET /ready` (version-neutral): `SELECT 1` with a 2-second timeout; `200 {"status":"ok"}` or `503` without leaking connection details. `GET /health` stays a pure liveness check.
- Added root scripts `db:setup`, `db:migrate`, `db:migrate:dev`, `db:seed`, `db:test:migrate`, `db:test:reset`, `db:drift`; integration and e2e tests use a separate `TEST_DATABASE_URL` database (name must end with `_test`) and never touch the dev database.
- Extended CI (`.github/workflows/ci.yml`): `postgres:17-alpine` service with a `pg_isready` healthcheck, `TEST_DATABASE_URL`, and the `db:test:migrate` and `db:drift` steps before the tests.
- Documented the Prisma workflow, database scripts, local setup with Docker Compose or an own PostgreSQL, and `/ready` in `README.md`; aligned `.env.example` with the env schema (quoted `MAIL_FROM`, so `source .env` works in bash).
- Added authentication, first slice (CRM-005, PR #6):
  - `POST /v1/auth/register`, `POST /v1/auth/login`, and `GET /v1/auth/me` in `apps/api/src/auth`. Register creates the user, a personal workspace named `Personal workspace` with an `owner` membership, a session, and a refresh token in one nested write, and signs the user in (201 with both cookies). Login and register share the response shape `{ user, workspaces }`.
  - ADR 0003 accepted with option A: a 15-minute HS256 JWT in the `access_token` cookie (`HttpOnly`, `SameSite=Lax`), and an opaque refresh token in the `refresh_token` cookie (`HttpOnly`, `SameSite=Strict`, path `/v1/auth`, only its HMAC stored in the database). Option B (server-side sessions) was rejected by the project owner.
  - Migration `20261213100629_add_auth_sessions`: `sessions` and `refresh_tokens` tables, both with foreign keys `ON DELETE CASCADE`. The `users` table is unchanged.
  - Passwords are hashed with Argon2id (`@node-rs/argon2`, 19 MiB, 2 iterations, 1 lane), normalized with NFKC, and must be 10 to 128 code points; they are not trimmed.
  - Non-enumerating login: an unknown email, a wrong password, and an account without a password all return the same 401 body, and each attempt performs one Argon2 verification (a dummy hash is used for unknown emails).
  - Seeded accounts have no password and cannot sign in; registering a seeded email returns 409 without changing anything.
  - Global deny-by-default `AccessTokenGuard`; `@Public()` is set on `/health`, `/ready`, register, and login only.
  - CSRF protection via `enableCsrfProtection`, with trusted origins taken from `CORS_ORIGIN`; cross-site state-changing requests get 403.
  - Environment validation: `JWT_ACCESS_TTL` and `JWT_REFRESH_TTL` are bounded durations (default `15m` and `30d`); the access TTL must be shorter than the refresh TTL, and the two secrets must differ.
  - Swagger documents the three endpoints and the `access_token` cookie security scheme; register and login also document 413, and register documents 500.
  - Prisma client uses `errorFormat: 'minimal'` and `idle_in_transaction_session_timeout` of 20 seconds.

- Added workspace member management (CRM-032, Milestone 6): list members (any member, `limit`/`offset`, envelope `{ items, total, limit, offset }`), change a role (owner only, incl. promotion to owner under the owned-workspaces lock and self-demotion), remove a member (owner: anyone; admin: members only) and leave (`DELETE .../members/me`). A malformed, unknown or foreign `:userId` answers one `404 Member not found` (`UuidOrNotFoundPipe`); the last owner cannot be demoted, removed or leave (`409`). Integration tests cover the full role matrix and the races; e2e tests cover AC1-AC5 and T1-T10.

## Verification

Last verified on 2026-12-13 on commit `4ff1955` (branch `feature/CRM-005-auth`, PR #6; results as recorded in `docs/work/CRM-005-auth/log.md` by @backend-developer and @code-reviewer; the CI run on this commit was still in progress):

- `pnpm build` — passed.
- `pnpm typecheck` — passed.
- `pnpm lint` — passed, 0 warnings.
- `pnpm test` — passed, 187/187 unit tests (12 files).
- `pnpm test:e2e` — passed, 142/142 e2e and integration tests (10 files).
- `pnpm db:drift` — "No difference detected" (recorded in the backend-developer log for the final fix round).

Earlier, on `81d1dec`, @qa-engineer ran the same set (186 unit, 141 e2e) and @security-reviewer ran `pnpm audit --prod` with 0 vulnerabilities. Evidence screenshots are in the `evidence` branch under `CRM-005/`.

CRM-004 verification (2026-12-12, PostgreSQL 16, CI simulation in a clean worktree) is superseded by the results above.

## Current limitations

- Rate limits (CRM-023) are in memory, per API instance, and reset on restart; a Redis store comes with the Redis milestone. Behind a reverse proxy set `TRUST_PROXY` to the number of proxy hops, otherwise all clients share one limit.
- Two parallel refreshes with the same token count as reuse and end the session by design (ADR 0003); clients must serialise refresh.
- Expired or revoked sessions and refresh tokens are not cleaned up (CRM-028).
- `POST /v1/auth/register` returns 409 for an existing email, which reveals whether an account exists until email confirmation is added (CRM-025).
- `NODE_ENV` defaults to `development`, which disables the `Secure` cookie flag and the placeholder-secret check. Set `NODE_ENV=production` before any deployment (CRM-029).
- Error logs for Prisma errors are not yet limited to name and code (CRM-030). This is not reachable with password data today.
- Minor test gaps: the concurrent-register race is tested at the service level, not over HTTP (QA G1); the AC4.4 check is a static regex (QA G2).
- Password reset, email confirmation, and 2FA are not implemented (CRM-024, CRM-025, CRM-026).
- No workspace isolation, roles, or CRM entities yet (CRM-006, CRM-007). The CI run for commit `4ff1955` is still in progress.
- Redis and Mailpit are running but are not used by the API.
- MinIO's current image references (`minio/minio` and `minio/mc`) cannot be pulled. Use `docker compose up -d postgres redis mailpit` for now; choose a supported object-storage option before implementing file uploads (CRM-008).
- The test database `crm_test` is not created automatically; create it once (see `README.md`).
- `pnpm test:e2e` needs `.env` (or equivalent environment variables): `DATABASE_URL`, `TEST_DATABASE_URL` (a database whose name ends with `_test`), and the JWT secrets.

## Next steps

Synced with `docs/team/BACKLOG.md`:

- [x] CRM-002 — Cross-platform setup/check scripts (replace or complement the `.cmd` scripts).
- [x] CRM-003 — Minimal CI (GitHub Actions): install → build → typecheck → lint → test → test:e2e.
- [x] CRM-004 — Prisma: connection, first migration (users, workspaces, memberships), seed, `/ready`.
- [x] CRM-005 — Authentication, first slice (register, login, `/me`): merged in PR #6.
- [ ] CRM-023 — Authentication, second slice: refresh with rotation and reuse detection, logout, session check in the guard, session limit, rate limiting. Implemented on `feature/CRM-023-refresh-logout`; QA and reviews pending. Closes the Milestone 5 exit check.
- [ ] CRM-006 — Workspaces, roles, membership guard, isolation tests.
- [ ] CRM-007 — Contacts and companies: CRUD, filters, pagination, soft delete.
- [ ] CRM-008 — ADR: choose an S3-compatible storage instead of MinIO.
- [x] CRM-010 — `scripts/setup.cmd`: replace `pnpm add` with `pnpm install --frozen-lockfile`.
- [x] CRM-011 — Add `engines.node` (`>=22.12`) to `package.json`.
- [ ] CRM-029 — Before the first deployment: require `NODE_ENV=production` for secure cookies and secret checks; check the entropy of `JWT_*` secrets.

See [README.md](./README.md) for setup and run commands and the [backend learning roadmap](./docs/backend-learning-roadmap.md) for the full sequence.
