# CRM-048 — Observability, readiness, production config checks (M10 slice 1)

Author: solution-architect. Roadmap §10. ADR: `docs/adr/0015-structured-logging-and-request-ids.md`.
Out of scope: CRM-047 (OpenAPI, Redis throttler — parallel worktree), container/deploy/backup (CRM-049, plan in §7).

## 1. Decisions

- **D1 Logger — built-in, no new dependency.** Nest 12 `ConsoleLogger({ json: true })` (one JSON object per line: `level`,
  `timestamp`, `context`, `message`, `pid`) is set in `main.ts` via `bufferLogs` + `app.useLogger`. `nestjs-pino` rejected:
  third-party, and the app already logs only short, self-written messages. `LOG_FORMAT=json|text` (default `json` in
  production, `text` otherwise), `LOG_LEVEL=error|warn|log|debug` (default `log`).
- **D2 Request ID.** Middleware (first in `setup-app.ts`): accept inbound `X-Request-Id` only if it matches
  `^[A-Za-z0-9._:-]{1,128}$`, otherwise generate `crypto.randomUUID()`; echo it in the `X-Request-Id` response header; keep it
  in `AsyncLocalStorage` (`node:async_hooks`, no `nestjs-cls`) so any log line can carry it. Workers (BullMQ) get a
  `requestId` = `job:<queue>:<jobId>`.
- **D3 Error body.** `AllExceptionsFilter` adds `requestId` to the error body — additive field, existing
  `{ statusCode, error, message, path, timestamp }` keys unchanged (stable format kept; clients ignore unknown keys). Swagger
  error schema updated. Lets a user quote one ID that matches the server log.
- **D4 Access log.** One line per request on `finish`: `requestId, method, route` (matched route pattern, not the raw URL —
  no IDs/query strings/tokens), `status, durationMs, userId?, workspaceId?`. Never headers, cookies, body or query. `/health`
  and `/ready` logged at `debug` only.
- **D5 Redaction.** `redact(value)` helper applied to every structured log context: keys matching
  `/pass(word)?|secret|token|authorization|cookie|api[-_]?key|set-cookie/i` → `"[REDACTED]"`; e-mail values masked
  (`a***@domain`); depth ≤ 5. The existing CRM-030 rule (Prisma errors: class name + codes only) stays.
- **D6 Actionable errors (no paid service).** 5xx: one `error` line with `requestId`, route, exception class, safe codes and
  stack (stack only for non-Prisma errors — CRM-030). `unhandledRejection`/`uncaughtException`: log JSON at `fatal`, then
  `app.close()` and exit 1 (orchestrator restarts). `app.enableShutdownHooks()` so SIGTERM drains Prisma/BullMQ/Redis.
  Failed BullMQ jobs (final attempt) log `error` with job name, id, attempts — no job payload (may contain e-mail/token).
- **D7 Readiness.** Keep the custom `ReadinessService` (shared in-flight probe, 2 s timeout); `@nestjs/terminus` evaluated
  and not adopted: it changes the `/ready` body and adds a dependency for two checks we already test. `/ready` = DB
  `SELECT 1` **and** Redis `PING` (shared ioredis connection from `queue/`), in parallel, same timeout/in-flight rules.
  503 body: `{ status: 'error', checks: { database: 'ok'|'down', redis: 'ok'|'down' } }` — no hosts, messages or errors.
  **S3 is not in `/ready`**: an object-store outage must not take the whole API out of rotation (CRUD still works); local
  storage dir is checked writable once at boot instead (fail fast). `/health` unchanged (no dependencies).
- **D8 Production config (CRM-029).** In `envSchema.superRefine` when `NODE_ENV=production`: JWT secrets ≥ 32 chars and
  ≥ 16 distinct characters (cheap entropy floor, rejects `aaaa…`/`abab…`); placeholder regex widened to
  `/replace_me|changeme|change_me|example|secret{2,}|password/i` and applied to all secrets (JWT, SMTP pass, S3 secret);
  `CORS_ORIGIN` entries must be https; `PASSWORD_RESET_URL` https (exists). `NODE_ENV` itself stays defaulted to
  `development` for local work — making production mandatory is done by the image (`ENV NODE_ENV=production`, CRM-049);
  at boot a non-production `NODE_ENV` logs one `warn` ("cookies are not Secure"). Messages never echo values (as today).
- **D9 S0 (CRM-046 deferred).**
  a) `audit_events` gets `BEFORE DELETE` (row) and `BEFORE TRUNCATE` (statement) guards: allowed only if
  `current_setting('crm.audit_purge', true) = 'on'` (set with `SET LOCAL` by the retention job and test reset) **or**
  `pg_trigger_depth() > 1` (cascade from a deleted workspace). Guards against code bugs, not against a DB superuser —
  role separation is a documented limitation (CRM-049). Test `db.ts` reset wraps its TRUNCATE accordingly.
  b) `crm_audit_stages` split into `…_insert` and `…_update WHEN (OLD.name, OLD.type, OLD.deleted_at, OLD.pipeline_id)
  IS DISTINCT FROM (NEW.…)` — a position-only reorder writes no audit row and skips `to_jsonb`. Measure p95 of reorder on
  the perf seed before/after (record in log.md, not a gate).
  c) Idempotency snapshot stores the real `res.statusCode` (column `response_status` exists) and replay uses it; 201
  fallback only for old rows with `NULL`.

## 2. Config (new env)

`LOG_FORMAT` (`json|text`), `LOG_LEVEL` (`error|warn|log|debug`, default `log`). `.env.example` + README updated.

## 3. Acceptance criteria → tests

| AC | Criterion | Test |
|---|---|---|
| 1 | `LOG_FORMAT=json`: each log line is valid JSON with `level,timestamp,context,message` | unit (logger factory) |
| 2 | Default format is `json` in production, `text` otherwise; `LOG_LEVEL` filters lower levels | unit env |
| 3 | No `X-Request-Id` → response has a UUID `X-Request-Id` | e2e |
| 4 | Valid inbound `X-Request-Id` is echoed unchanged | e2e |
| 5 | Invalid inbound ID (too long, spaces, CRLF) → replaced by a generated UUID | e2e + unit |
| 6 | Error body includes `requestId` equal to the header; other keys unchanged | e2e (400, 404, 500) |
| 7 | Access log line: requestId, method, route pattern, status, durationMs; no query string, cookie, auth header, body | e2e with captured logger |
| 8 | Concurrent requests keep their own request ID in logs (ALS isolation) | unit/integration |
| 9 | `redact()` masks sensitive keys at any depth ≤ 5 and e-mail values; leaves others intact | unit |
| 10 | Login/register/password-reset failure paths log no password, token or full e-mail | e2e with captured logger |
| 11 | 5xx logs one `error` line with requestId and class; Prisma errors keep CRM-030 shape (no message/meta) | unit filter |
| 12 | `unhandledRejection` → fatal JSON line, graceful close, exit code 1 | unit (handler with injected exit) |
| 13 | Final-attempt job failure logs job name/id/attempts, not the payload | unit processor/worker host |
| 14 | `/ready` 200 `{status:'ok'}` when DB and Redis are up | e2e |
| 15 | Redis down (or timeout) → `/ready` 503 with `checks.redis='down'`, within 3 s; body has no host/error text | unit (fake) + e2e (bad REDIS_URL app) |
| 16 | DB down → 503 `checks.database='down'` (existing AC4.x kept) | existing unit |
| 17 | `/health` stays 200 with DB and Redis down | e2e |
| 18 | Production: low-variety JWT secret (<16 distinct chars) rejected, value not echoed | unit env |
| 19 | Production: placeholder patterns rejected in all secrets; http CORS origin rejected | unit env |
| 20 | Non-production NODE_ENV logs one boot warning | unit |
| 21 | Direct `DELETE FROM audit_events` / `TRUNCATE` fail with `restrict_violation`; retention job still deletes old rows | integration |
| 22 | Deleting a workspace still cascades its audit events | integration |
| 23 | Stage reorder (position only) writes no audit row; rename still does | integration |
| 24 | Idempotent create replay returns the stored status (e.g. 200 route) and body | e2e idempotency |
| 25 | `pnpm build/typecheck/lint/test/test:e2e/db:drift` green in CI | CI |

## 4. Tasks

1. Migration (D9a, D9b) + `db.ts` reset + retention `SET LOCAL` — database-engineer. 2. Logger, request-ID middleware,
ALS, redact, access log, filter `requestId` — backend. 3. Readiness Redis + boot storage check + process handlers +
shutdown hooks. 4. Env checks (D8). 5. Idempotency status (D9c). 6. Docs: README (logging, request IDs, `/ready`), external-api
error format (`requestId`), known limitation for `audit_purge`.

## 5. Risks

- JSON `ConsoleLogger` field names are Nest's; if a field we need is missing we wrap it (≤ 1 small class), still no deps.
- ALS context lost across BullMQ boundaries — explicit `requestId` on jobs only where we enqueue (password reset).
- `pg_trigger_depth() > 1` also allows deletes from inside other triggers; none exist on `audit_events` paths — test 21/22.
- Capturing logs in e2e: inject a test `LoggerService` sink rather than parsing stdout.

## 6. Security notes

Request ID is client-influenced → strict charset/length (log-injection safe). `/ready` reveals only up/down. Logs never
include secrets, cookies, bodies; e-mails masked.

## 7. Plan CRM-049 (M10 slice 2)

- **Image:** `apps/api/Dockerfile` multi-stage (`node:24-alpine` deps → build with `pnpm deploy --prod` → runtime), `USER node`,
  `ENV NODE_ENV=production`, `HEALTHCHECK` on `/health`, no `.env` in context (`.dockerignore`). Migrations are a separate
  command in the same image (`pnpm prisma migrate deploy`) run as a one-off job/init step before rollout — never at app start.
- **Deploy config:** `deploy/docker-compose.prod.yml` (api, migrate job with `depends_on: condition: service_completed_successfully`,
  postgres, redis, volume for attachments) + `deploy/.env.prod.example`; real secrets via env file/secret store outside Git.
- **CI (free tier only):** `pnpm audit --prod --audit-level=high`, `actions/dependency-review-action` on PRs, CodeQL
  (free for public repos; for a private repo it needs GitHub Advanced Security → make the job conditional or skip — see question),
  `docker build` of the image (build only, no push).
- **Backup/restore:** `scripts/backup.sh` (`pg_dump -Fc` + tar of `STORAGE_LOCAL_DIR`; S3 → bucket versioning/sync,
  documented) and `scripts/restore.sh` (`pg_restore --clean --if-exists --no-owner` into an empty DB, then untar).
  CI job `restore-test` with `services: postgres`: migrate deploy → seed → backup → create new DB → restore → row counts +
  `prisma migrate status` clean + API smoke on the restored DB.
- **Exit-check verification without hosting (honest):** the "clean environment" is the CI runner / a fresh local DB, not a
  real host. Script `scripts/smoke-deploy.sh`: new DB → `migrate deploy` → start built API (`NODE_ENV=production`, test secrets)
  → poll `/ready` → create data → backup → restore into a second new DB → start API against it → `/ready` + data check.
  Run in CI on every PR; the Docker image itself is built in CI but not run (Docker unavailable locally; CI runner has it —
  optional `docker run` + `/ready` step there). Real TLS/hosting/secret store stay documented, not demonstrated.
- **Docs (English):** `docs/architecture.md`, `docs/operations/migrations.md` (expand/contract, never at boot),
  `docs/operations/backup-restore.md`, `docs/known-limitations.md` (single DB role, audit guard bypass by GUC, no APM,
  S3 not in readiness, no rate-limit store HA).
