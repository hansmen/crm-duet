# Project Status

**Last updated:** December 1, 2026

This file is the progress record for the step-by-step backend work. Update it after each completed milestone with the changes made and checks run.

## Current milestone

**Backend foundation: complete.** The NestJS application builds, its health endpoint responds, and automated checks pass. The API is not yet connected to a database or other infrastructure.

## Completed

- Inspected the starter repository and created an English backend-first roadmap.
- Left the two Ukrainian documents in `docs/plan` unchanged.
- Translated Ukrainian comments in `.env`, `.env.example`, and `docker-compose.yml`.
- Verified `.env` and `docs/plan` are ignored by Git; `.env.example` remains allowed.
- Started PostgreSQL, Redis, and Mailpit through Docker Compose.
- Generated the NestJS application in `apps/api` and added root scripts for development, build, tests, type-checking, and linting.
- Added `GET /health`, returning `{"status":"ok"}`.
- Added root project setup instructions in `README.md`.

## Verification

Last verified in this workspace:

- `pnpm.cmd install --frozen-lockfile` — passed.
- `pnpm.cmd build` — passed.
- `pnpm.cmd test` — passed (1 unit test).
- `pnpm.cmd test:e2e` — passed (1 e2e test).
- `pnpm.cmd typecheck` — passed.
- `pnpm.cmd lint` — passed.
- Started the compiled API and requested `/health` over HTTP — returned `{"status":"ok"}`; the temporary process was stopped afterward.
- `docker compose ps` — PostgreSQL, Redis, and Mailpit reported healthy.

## Current limitations

- No Prisma schema, database connection, migrations, or seed data yet.
- The API does not load or validate `.env`.
- Redis and Mailpit are running but are not used by the API.
- MinIO's current image references (`minio/minio` and `minio/mc`) cannot be pulled. Use `docker compose up -d postgres redis mailpit` for now; choose a supported object-storage option before implementing file uploads.
- No authentication, workspace isolation, CRM entities, CI pipeline, or deployment setup yet.
- There was no initial Git `HEAD` at the last check; project files appeared as untracked. Review files carefully before making the first commit. `.env` and `docs/plan` are ignored.

## Next steps

- [ ] Add validated environment configuration and startup error handling.
- [ ] Connect NestJS to PostgreSQL using Prisma; add the first migration and seed.
- [ ] Add database readiness checks and integration tests.
- [ ] Implement authentication and session handling.
- [ ] Add workspaces, roles, and cross-workspace isolation tests before CRM data endpoints.
- [ ] Build contacts and companies as the first CRM vertical slice.
- [ ] Decide on a supported local S3-compatible service before file-storage work.
- [ ] Add a minimal CI workflow after the local checks are stable.

See [README.md](./README.md) for setup and run commands and the [backend learning roadmap](./docs/backend-learning-roadmap.md) for the full sequence.
