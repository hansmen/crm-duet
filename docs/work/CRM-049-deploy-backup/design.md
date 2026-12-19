# CRM-049 — Deploy and backup (design)

Source: `docs/work/CRM-048-observability-readiness/design.md` §7. Economy mode: design + AC in one file.

## Decisions
1. One root `Dockerfile`, multi-stage, targets: `migrate` (full deps + Prisma CLI, runs `prisma migrate deploy`) and
   `runtime` (default, last stage; `pnpm deploy --legacy --prod`, `USER node`, `NODE_ENV=production`, `HEALTHCHECK /health`).
   Migrations never run at API start.
2. `deploy/docker-compose.prod.yml` (api, migrate one-shot, postgres, redis, named volume for attachments); secrets only via
   `--env-file` outside Git; `deploy/.env.prod.example` holds placeholders.
3. CI: `docker build` (both targets, no push), `pnpm audit --prod --audit-level high`, dependency-review on PRs, CodeQL in its
   own workflow, `backup-restore` job that runs `scripts/smoke-deploy.sh` against `services: postgres/redis`.
4. Scripts (bash, `set -euo pipefail`): `backup.sh`, `restore.sh`, `smoke-deploy.sh`. Passwords only via `PGPASSWORD`
   (derived from the URL inside the script, never on a command line).
5. S3 attachments: not backed up by the scripts; use provider versioning/replication (documented).

## Acceptance criteria
- AC1 `docker build --target runtime` and `--target migrate` succeed (CI only; Docker is unavailable locally).
- AC2 Runtime image: non-root user, `NODE_ENV=production`, no `.env`/tests/dev deps, `HEALTHCHECK` calls `/health`.
- AC3 `.dockerignore` excludes `.env*` (except examples), `node_modules`, `dist`, `.git`, `docs/plan`, storage.
- AC4 The API start command (`node dist/main`) does not run migrations; `migrate` is a separate compose service and the API
  `depends_on` it with `service_completed_successfully`.
- AC5 `deploy/.env.prod.example` has placeholders only; every variable required by the env schema in production is present.
- AC6 `docker compose -f deploy/docker-compose.prod.yml config` is valid in CI with the example env file.
- AC7 `backup.sh` writes `<dir>/db.dump` (`pg_dump -Fc`), `<dir>/attachments.tar.gz` (if the local dir exists) and
  `<dir>/MANIFEST.txt` with sha256 sums.
- AC8 `restore.sh` verifies checksums, refuses to restore into a non-empty database, and refuses without an explicit target URL.
- AC9 `restore.sh` restores attachments only into an empty/missing target directory.
- AC10 No script puts a password on a command line or prints a connection URL with a password.
- AC11 `smoke-deploy.sh`: new DB → `migrate deploy` → API from `dist` → `/ready` 200 → data created → backup → restore into a
  second new DB → `/ready` 200 → row counts, a control row, login and the attachment file checksum match; temp DBs dropped.
- AC12 CI `backup-restore` job runs the smoke script on every PR/push.
- AC13 CI `pnpm audit --prod --audit-level high` passes, or an exception is documented with a reason.
- AC14 `dependency-review` runs on PRs; CodeQL (javascript-typescript) runs on PR, push to main and weekly.
- AC15 Docs (English): deployment, backup-restore, architecture, known-limitations; linked from README.
