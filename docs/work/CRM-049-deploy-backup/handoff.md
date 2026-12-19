# CRM-049 handoff — deploy image, prod compose, CI gates, backup/restore

## Done
- `Dockerfile` (targets `migrate`, `runtime`; pnpm 10.28, `pnpm deploy --legacy --prod`, `USER node`, `NODE_ENV=production`, `HEALTHCHECK /health`), `.dockerignore`.
- `deploy/docker-compose.prod.yml` (postgres, redis with password+AOF, one-shot `migrate`, `api` after `service_completed_successfully`), `deploy/.env.prod.example` (placeholders; env file kept outside Git, passed with `--env-file` and `env_file`).
- CI: `ci.yml` jobs `docker-build` (both targets + image inspection + `compose config`), `audit` (`pnpm audit --prod --audit-level high` — passes now, no exception needed), `dependency-review` (PR only), `backup-restore` (services postgres 17 + redis, PG17 client tools, runs `scripts/smoke-deploy.sh`); new `codeql.yml` (PR, main, weekly; skip with repo variable `CODEQL_ENABLED=false`).
- `scripts/backup.sh`, `scripts/restore.sh`, `scripts/smoke-deploy.sh`, `scripts/lib/pg-url.sh` (URL → `PG*` env, no password in argv).
- Docs (EN): `docs/deployment.md`, `docs/backup-restore.md`, `docs/architecture.md`, `docs/known-limitations.md`; README links + CI paragraph. `design.md` with 15 AC.

## Smoke result (local, PostgreSQL 16 server + 16 client, Redis 7 on a private port)
13 migrations applied → API (`NODE_ENV=production`) `/ready` 200, `/health` 200 → 2 users, 3 companies, 1 attachment file →
backup (db.dump 81 KB, attachments.tar.gz, checksums OK) → restore into new DB → second restore refused → 17 tables with identical counts,
identical control checksum (users incl. password hashes, companies, memberships), attachment `cmp` identical, `migrate status`: up to date →
API on restored DB `/ready` 200, login 200, 3 companies listed. Temp DBs `crm_smoke_*` dropped (0 left). Result: SMOKE OK.

## Checks
build ✔, typecheck ✔, lint ✔, test 1749 ✔ (75 files). e2e not run: no application code changed. `pnpm audit --prod --audit-level high`: no known vulnerabilities.
YAML of the workflows and compose file parsed with PyYAML; `actionlint` and `shellcheck` are not installed here (`bash -n` ok).

## Not verified here (CI only / never)
- `docker build` of both targets, image properties, `docker compose config`, container run — CI job `docker-build`. Risk points: `pnpm install` inside alpine, the `migrate` target running Prisma CLI as `node`, `.dockerignore` excluding something the build needs.
- CI `backup-restore`: PGDG client install step (`apt.postgresql.org.sh`) and PG17 `pg_dump` against the PG17 service; locally PG16 only.
- dependency-review and CodeQL need a GitHub run (action versions `@v4` assumed; not SHA-pinned, consistent with the existing workflow).

## Deviations
- Dockerfile at the repo root (not `apps/api/Dockerfile` as CRM-048 §7 sketched): the build needs the workspace root context.
- Docs `backup-restore.md` lives in `docs/` (task wording), not `docs/operations/`. `docs/operations/migrations.md` from §7 is folded into `deployment.md` ("Migrations").
- Node 24 base image is pinned by major only (`node:24-alpine`); local runs used Node 22.

## Deferred / for the reviewer
- Compose passes the whole env file to `api` via `env_file` (includes POSTGRES_* values; harmless but broader than needed).
- Smoke seeds data through the API, not `prisma db seed` (the seed has no passwords and refuses non-local hosts).
- Redis is not backed up by design; documented.
