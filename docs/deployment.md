# Deployment

This document describes how to build and run the CRM API in a production-like setup (CRM-049). What is verified, and how:

| Step | Verified by |
| --- | --- |
| `pnpm build`, `node dist/main.js` with `NODE_ENV=production`, `migrate deploy`, `/ready`, backup/restore | `scripts/smoke-deploy.sh` (run locally and in CI job `backup-restore`) |
| `docker build` of both image targets, image properties (non-root, `NODE_ENV`, `HEALTHCHECK`), compose file validity | CI job `docker-build` only (Docker is not available in the development container) |
| Running the containers, TLS, a real host, a real secret store, a real S3 bucket | **not verified**; described below as guidance |

## Build

Build context is the repository root; the `Dockerfile` has two targets:

```bash
docker build --target runtime -t crm-api:local .    # default target: production dependencies + compiled code, user `node`
docker build --target migrate -t crm-migrate:local . # one-shot job: Prisma CLI + migrations, runs `prisma migrate deploy`
```

The runtime image sets `NODE_ENV=production`, runs as the non-root user `node`, declares a `HEALTHCHECK` on `GET /health`
(liveness only) and starts `node dist/main.js`. It does **not** run migrations. The base image is pinned to the Node major
(`node:24-alpine`); pin a digest in your registry pipeline if you need bit-for-bit reproducibility.

Without Docker: `pnpm install --frozen-lockfile && pnpm build`, then `node apps/api/dist/main.js` from an empty working directory
(the API also reads `.env` files relative to its working directory).

## Configuration

All variables are validated at startup by `apps/api/src/config/env.schema.ts` (the process exits with a readable message when
something is wrong). Templates: `.env.example` (development) and `deploy/.env.prod.example` (production, placeholders only).
Production-specific rules enforced by the schema:

- `NODE_ENV=production`; JWT secrets are at least 32 characters, differ from each other and must not contain `replace_me`.
- `PASSWORD_RESET_URL` must be `https://`; `STORAGE_LOCAL_DIR` must be an absolute path; `S3_ENDPOINT` (if set) must be `https://`.
- `CORS_ORIGIN` lists the exact frontend origins; `TRUST_PROXY` is the number of reverse-proxy hops in front of the API
  (it controls `req.ip` and therefore the rate limits).
- `RATE_LIMIT_STORAGE=redis` is required as soon as more than one API instance runs (the compose file sets it).
- SMTP: use a real relay with TLS (`SMTP_SECURE=true`, or STARTTLS on port 587; the mailer requires TLS in production).
  `SMTP_USER` and `SMTP_PASS` are set together or not at all.

Keep the real env file **outside the repository** (it is git-ignored only for `.env*` in the repo root; do not rely on that).
Generate secrets with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. Passwords placed into the
compose-built connection URLs must use URL-safe characters.

## Migrations

Migrations are a separate, one-shot step that finishes before the new API version receives traffic. The API never migrates at start.

- Docker/compose: the `migrate` service runs `prisma migrate deploy`; the `api` service has
  `depends_on: migrate: condition: service_completed_successfully`, so a failed migration stops the rollout.
- Without Docker: `DATABASE_URL=... pnpm --filter @crm/api exec prisma migrate deploy` (also `pnpm db:migrate`).
- `migrate deploy` applies only committed migrations and never resets data. Never run `migrate dev` / `migrate reset` in production.
- Rolling updates with several instances need expand/contract migrations: ship an additive migration first, deploy code that works
  with both schemas, remove the old schema in a later release. Take a backup before any destructive migration
  (see [backup-restore.md](./backup-restore.md)).

## Run

```bash
cp deploy/.env.prod.example /secure/place/crm.env      # edit every CHANGE_ME
export CRM_ENV_FILE=/secure/place/crm.env
docker compose --env-file "$CRM_ENV_FILE" -f deploy/docker-compose.prod.yml build
docker compose --env-file "$CRM_ENV_FILE" -f deploy/docker-compose.prod.yml up -d
```

Services: `postgres` (17, volume `postgres_data`), `redis` (7.4, password, AOF), `migrate` (one-shot), `api` (port bound to
`127.0.0.1:${API_PORT}`, volume `attachments` at `/var/lib/crm/attachments`). TLS termination, a public domain and a reverse proxy
(which must forward `Content-Length`; chunked uploads get 411) are outside this repository. Set `TRUST_PROXY` to the hop count.

Attachments: `STORAGE_DRIVER=local` stores files in the `attachments` volume (single host). For `STORAGE_DRIVER=s3` also set
`S3_BUCKET`, `S3_REGION` (and `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE` for S3-compatible services) in the env file; AWS credentials
come from the AWS SDK default provider chain (for example the instance role or `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`),
never from the API's own settings. The S3 driver has only been tested against a mocked client (see
[known-limitations.md](./known-limitations.md)).

## Health and readiness

- `GET /health`: liveness (no dependencies), used by the image `HEALTHCHECK`.
- `GET /ready`: `200` when the database answers, `503` otherwise; use it as the readiness probe of your orchestrator or load
  balancer. Redis and S3 are not part of `/ready` on this branch (see known limitations).

After a rollout: `curl -fsS http://127.0.0.1:3000/ready`.

## CI gates added by CRM-049

`docker build` (both targets, no push), `pnpm audit --prod --audit-level high` (passes today, no exceptions), dependency review on
PRs (enable the repository's Dependency graph and set the variable `DEPENDENCY_REVIEW_ENABLED=true`; skipped otherwise), CodeQL (separate workflow; free for public repositories; set the repository variable `CODEQL_ENABLED=false` for a private
repository without GitHub Code Security) and the `backup-restore` smoke job.
