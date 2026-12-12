# Project Status

**Last updated:** December 12, 2026

This file is the progress record for the step-by-step backend work. Update it after each completed milestone with the changes made and checks run.

## Current milestone

**Milestone 3 — HTTP boundary and configuration: in place.** Environment validation and the global HTTP pipeline exist in code, and their runtime dependencies are now declared in `apps/api/package.json` (CRM-001), so a fresh clone builds and all checks pass. The API is not yet connected to a database or other infrastructure.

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

## Verification

Last verified on 2026-12-12 (CRM-001, Linux, Node.js 22.23.5, pnpm 10.28.0):

- `pnpm install --frozen-lockfile` — passed.
- `pnpm build` — passed.
- `pnpm typecheck` — passed.
- `pnpm lint` — passed.
- `pnpm test` — passed (4/4 unit tests).
- `pnpm test:e2e` — passed (3/3 e2e tests).
- `pnpm audit --prod` — no known vulnerabilities found.

## Current limitations

- No Prisma schema, database connection, migrations, or seed data yet.
- Redis and Mailpit are running but are not used by the API.
- MinIO's current image references (`minio/minio` and `minio/mc`) cannot be pulled. Use `docker compose up -d postgres redis mailpit` for now; choose a supported object-storage option before implementing file uploads.
- No authentication, workspace isolation, CRM entities, CI pipeline, or deployment setup yet.
- `scripts/setup.cmd` still runs `pnpm --filter @crm/api add ...`, including packages for future milestones; running it modifies `package.json` and the lockfile (tracked as CRM-010).
- No `engines.node` constraint yet, although `helmet@9` and `@nestjs/swagger@12` require Node.js 22.12+ (tracked as CRM-011).
- `pnpm test:e2e` needs `.env` (or equivalent environment variables) because `DATABASE_URL` and the JWT secrets are required by the schema.

## Next steps

Synced with `docs/team/BACKLOG.md`:

- [ ] CRM-002 — Cross-platform setup/check scripts (replace or complement the `.cmd` scripts).
- [ ] CRM-003 — Minimal CI (GitHub Actions): install → build → typecheck → lint → test → test:e2e.
- [ ] CRM-004 — Prisma: connection, first migration (users, workspaces, memberships), seed, `/ready`.
- [ ] CRM-005 — Authentication: register/login/refresh/logout, cookies, argon2, rate limiting.
- [ ] CRM-006 — Workspaces, roles, membership guard, isolation tests.
- [ ] CRM-007 — Contacts and companies: CRUD, filters, pagination, soft delete.
- [ ] CRM-008 — ADR: choose an S3-compatible storage instead of MinIO.
- [ ] CRM-010 — `scripts/setup.cmd`: replace `pnpm add` with `pnpm install --frozen-lockfile`.
- [ ] CRM-011 — Add `engines.node` (`>=22.12`) to `package.json`.

See [README.md](./README.md) for setup and run commands and the [backend learning roadmap](./docs/backend-learning-roadmap.md) for the full sequence.
