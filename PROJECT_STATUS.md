# Project Status

**Last updated:** December 12, 2026

This file is the progress record for the step-by-step backend work. Update it after each completed milestone with the changes made and checks run.

## Current milestone

**Milestone 4 — PostgreSQL and Prisma: in place (CRM-004).** The API connects to PostgreSQL through Prisma 7 (`pg` driver adapter), the first migration creates `users`, `workspaces`, and `memberships`, an idempotent seed provides demo data, and `GET /ready` reports database readiness. CI runs a Postgres service, applies migrations, and checks schema drift before the tests. Milestone 3 (HTTP boundary and configuration) remains in place. Redis, email, and object storage are not used by the API yet.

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

## Verification

Last verified on 2026-12-12 (CRM-004, Linux, Node.js 22.23.5, pnpm 10.28.0, local PostgreSQL 16; CI itself uses PostgreSQL 17 and has not run yet for this branch):

- CI simulation in a clean `git worktree` of `HEAD` without `.env`, with the environment variables from `ci.yml` and a fresh empty test database on `localhost:5432`, steps in CI order:
  - `pnpm install --frozen-lockfile` — passed.
  - `pnpm build` — passed.
  - `pnpm typecheck` — passed.
  - `pnpm lint` — passed.
  - `pnpm db:test:migrate` — passed (migration `20261212223452_init` applied).
  - `pnpm db:drift` — passed ("No difference detected").
  - `pnpm test` — passed (40/40 unit tests).
  - `pnpm test:e2e` — passed (50/50 e2e and integration tests).
- `pnpm check` in the main working copy — passed (40/40 unit, 50/50 e2e and integration tests).
- `.github/workflows/ci.yml` parses as valid YAML; the Postgres service container itself (PostgreSQL 17, healthcheck) was not exercised locally because Docker is unavailable here.

## Current limitations

- The database has only `users`, `workspaces`, and `memberships`; there are no password hashes or CRM entities yet, and the seed users cannot log in.
- The test database `crm_test` is not created automatically; create it once (see `README.md`).
- Redis and Mailpit are running but are not used by the API.
- MinIO's current image references (`minio/minio` and `minio/mc`) cannot be pulled. Use `docker compose up -d postgres redis mailpit` for now; choose a supported object-storage option before implementing file uploads.
- No authentication, workspace isolation, CRM entities, or deployment setup yet. The CI pipeline exists but its first run on GitHub for CRM-004 is pending.
- `scripts/setup.cmd` still runs `pnpm --filter @crm/api add ...`, including packages for future milestones; running it modifies `package.json` and the lockfile (tracked as CRM-010).
- No `engines.node` constraint yet, although `helmet@9` and `@nestjs/swagger@12` require Node.js 22.12+ (tracked as CRM-011).
- `pnpm test:e2e` needs `.env` (or equivalent environment variables): `DATABASE_URL`, `TEST_DATABASE_URL` (a database whose name ends with `_test`), and the JWT secrets.

## Next steps

Synced with `docs/team/BACKLOG.md`:

- [ ] CRM-002 — Cross-platform setup/check scripts (replace or complement the `.cmd` scripts).
- [ ] CRM-003 — Minimal CI (GitHub Actions): install → build → typecheck → lint → test → test:e2e.
- [x] CRM-004 — Prisma: connection, first migration (users, workspaces, memberships), seed, `/ready`.
- [ ] CRM-005 — Authentication: register/login/refresh/logout, cookies, argon2, rate limiting.
- [ ] CRM-006 — Workspaces, roles, membership guard, isolation tests.
- [ ] CRM-007 — Contacts and companies: CRUD, filters, pagination, soft delete.
- [ ] CRM-008 — ADR: choose an S3-compatible storage instead of MinIO.
- [ ] CRM-010 — `scripts/setup.cmd`: replace `pnpm add` with `pnpm install --frozen-lockfile`.
- [ ] CRM-011 — Add `engines.node` (`>=22.12`) to `package.json`.

See [README.md](./README.md) for setup and run commands and the [backend learning roadmap](./docs/backend-learning-roadmap.md) for the full sequence.
