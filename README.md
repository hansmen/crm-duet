# CRM Backend Learning Project

## Purpose

Build a practical CRM backend while learning backend engineering with **NestJS**, TypeScript, PostgreSQL, and a test-first workflow. The API is the main product. A generated or minimal web client may be used for testing, but frontend development is out of scope for now.

This is a learning project and is not production-ready.

## Current status

- NestJS API scaffold is in `apps/api`.
- `GET /health` responds with `{"status":"ok"}` (liveness); `GET /ready` checks the database and Redis and responds `200 {"status":"ok"}` or `503` (readiness); Swagger UI is served at `/docs`.
- PostgreSQL is accessed through Prisma 7 (`apps/api/prisma`): the first migration creates `users`, `workspaces`, and `memberships`; an idempotent seed provides demo data.
- The API loads `.env` and validates it with Zod at startup; invalid or missing values stop the process with a readable error.
- PostgreSQL, Redis, and Mailpit are available through Docker Compose.
- The API connects to PostgreSQL only; it does not yet use Redis, email, or object storage.
- Attachments are stored on the local disk or in S3 (no MinIO: it was removed from Compose, ADR 0012).
- See [PROJECT_STATUS.md](./PROJECT_STATUS.md) for completed work, checks, limitations, and next milestones.
- See the [backend learning roadmap](./docs/backend-learning-roadmap.md) for the longer implementation sequence.

## Requirements

- Node.js 22.12+ (required by `helmet` and `@nestjs/swagger`; enforced via `engines` in `package.json`; CI uses Node.js 24)
- pnpm — the exact version is pinned in `packageManager` in the root `package.json` (currently `pnpm@10.28.0`; `corepack enable` picks it up automatically)
- Docker Desktop with Docker Compose, **or** your own PostgreSQL 16+ server with the `citext` extension (included in the standard contrib package)

## Quick start

Run from the repository root. The same commands work in bash (macOS/Linux) and PowerShell (in Windows PowerShell use `pnpm.cmd` instead of `pnpm` if script execution is restricted):

```bash
pnpm run setup      # creates .env from .env.example if missing, then pnpm install --frozen-lockfile
pnpm infra:up       # docker compose up -d postgres redis mailpit
pnpm db:setup       # apply migrations and seed demo data to the dev database
pnpm dev            # start the API
pnpm check          # build -> typecheck -> lint -> test -> test:e2e, stops at the first failure
pnpm infra:down     # docker compose down (keeps volumes)
```

Use `pnpm run setup`, not `pnpm setup`: `pnpm setup` is a built-in pnpm command. On Windows, `scripts\setup.cmd` and `scripts\check.cmd` are thin wrappers around these scripts that also write logs to `.tmp\`.

The step-by-step instructions below do the same thing manually.

## Local setup

Run these commands from the repository root.

### 1. Create a local environment file if needed

Do not overwrite an existing `.env`.

PowerShell:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Command Prompt:

```cmd
if not exist .env copy .env.example .env
```

`.env` is ignored by Git. `.env.example` contains local-development defaults only; replace them with appropriate local values when needed.

### 2. Install dependencies

PowerShell:

```powershell
pnpm.cmd install
```

Command Prompt:

```cmd
pnpm install
```

### 3. Start local infrastructure

Start the services the API needs:

```powershell
docker compose up -d postgres redis mailpit
docker compose ps
```

Do not use `docker compose down -v` unless you intend to delete the local database and Redis volumes.

#### Redis and Mailpit without Docker

If Docker is not available, run Redis and Mailpit directly on the machine (Debian or Ubuntu shown for Redis):

```bash
sudo apt-get install -y redis-server
mkdir -p "$HOME/redis-data"
redis-server --daemonize yes --dir "$HOME/redis-data"   # keeps dump.rdb out of the repository
```

Mailpit has no apt package; download the release binary for your platform from <https://github.com/axllent/mailpit/releases>, put it on your `PATH`, and start it:

```bash
mailpit   # SMTP on localhost:1025, web UI on http://localhost:8025
```

Point the API at them with these variables in `.env` (names only; values are in `.env.example`): `REDIS_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `MAIL_FROM`, and `PASSWORD_RESET_URL` (the link base used in reset emails). Background work uses `QUEUE_PREFIX`, `QUEUE_WORKER_ENABLED`, `QUEUE_ENQUEUE_TIMEOUT_MS`, `EMAIL_JOB_ATTEMPTS`, and `EMAIL_JOB_BACKOFF_MS`. Set `PASSWORD_RESET_SECRET` to a dedicated value (it falls back to `JWT_REFRESH_SECRET` when unset). Attachments use `STORAGE_DRIVER` (`local` or `s3`), `STORAGE_LOCAL_DIR`, `ATTACHMENT_MAX_BYTES`, `ATTACHMENT_UPLOADS_PER_USER`, `ATTACHMENT_UPLOADS_PER_INSTANCE`, `QUOTA_ATTACHMENTS`, `QUOTA_ATTACHMENT_BYTES`, and `QUOTA_OWNER_ATTACHMENT_BYTES` (per workspace-owner account); the trash purge (a temporary policy, CRM-044) uses `ATTACHMENT_TRASH_RETENTION_DAYS`, `ATTACHMENT_PURGE_ENABLED`, `ATTACHMENT_PURGE_INTERVAL_MINUTES`, and `ATTACHMENT_PURGE_BATCH_SIZE`; the orphan sweep is off unless `ATTACHMENT_ORPHAN_SWEEP_ENABLED=true` (it only logs candidates otherwise) and also uses `ATTACHMENT_ORPHAN_SWEEP_MAX_PER_RUN`, `ATTACHMENT_ORPHAN_MIN_AGE_HOURS`, and `ATTACHMENT_SWEEP_INTERVAL_MINUTES`; the S3 driver reads `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, and `S3_FORCE_PATH_STYLE`, and its AWS credentials come from the SDK's default provider chain, not from `.env`.

### 4. Create the database schema and demo data

With the Compose PostgreSQL running (or your own server; see [Using your own PostgreSQL](#using-your-own-postgresql)):

```bash
pnpm db:setup       # = pnpm db:migrate && pnpm db:seed
```

`pnpm db:migrate` applies the committed migrations to the database from `DATABASE_URL`; `pnpm db:seed` is idempotent and can be re-run (see [Database and Prisma](#database-and-prisma)). The Prisma client is generated automatically by `pnpm install` and `pnpm build`.

### 5. Start the API

PowerShell:

```powershell
pnpm.cmd dev
```

Command Prompt:

```cmd
pnpm dev
```

The API listens on port `3000` by default. Verify it at <http://localhost:3000/health> (liveness) and <http://localhost:3000/ready> (readiness, includes a database check); the API documentation is at <http://localhost:3000/docs>.

## Local services

| Service | Local address | Current use |
| --- | --- | --- |
| NestJS API | <http://localhost:3000> | `GET /health`, `GET /ready`, and Swagger UI at `/docs` |
| PostgreSQL | `localhost:5432` | Used by the API through Prisma |
| Redis | `localhost:6379` | BullMQ queues (password reset email job); not part of `/ready` |
| Mailpit SMTP | `localhost:1025` | Password reset emails are sent here locally |
| Mailpit web UI | <http://localhost:8025> | View captured emails (for example, password reset links) |

The API loads `.env` (from the repository root) and validates it at startup; `DATABASE_URL` (a `postgresql://` or `postgres://` URL), `JWT_ACCESS_SECRET`, and `JWT_REFRESH_SECRET` are required, including for `test:e2e`, which also needs `TEST_DATABASE_URL` (see below). Compose also reads `.env` for its own service settings.

## Database and Prisma

The schema lives in `apps/api/prisma/schema.prisma`; migrations are in `apps/api/prisma/migrations` and are committed. Prisma 7 uses the `pg` driver adapter and generates the client into `apps/api/src/generated/` (git-ignored; created by `pnpm install` via `postinstall` and by `pnpm build`). Emails are stored as `citext`, so they are unique case-insensitively. See [ADR 0002](./docs/adr/0002-prisma-7-driver-adapter-and-test-database.md).

Commands (run from the repository root):

| Command | What it does |
| --- | --- |
| `pnpm db:setup` | `db:migrate` + `db:seed` on the dev database (`DATABASE_URL`) |
| `pnpm db:migrate` | `prisma migrate deploy`: apply committed migrations to the dev database |
| `pnpm db:migrate:dev` | `prisma migrate dev`: create a new migration after changing `schema.prisma` (dev database only; needs the `CREATEDB` privilege for the shadow database) |
| `pnpm db:seed` | Idempotent demo data (2 workspaces, 5 users, 6 memberships); runs only with `NODE_ENV=development` or `test` and a local `DATABASE_URL` host (`localhost`, `127.0.0.1`, `::1`), or with an explicit `ALLOW_SEED=1`; refuses otherwise, including when `NODE_ENV` is unset |
| `pnpm db:test:migrate` | Apply migrations to the test database (`TEST_DATABASE_URL`) |
| `pnpm db:test:reset` | Drop and recreate the test database contents (`migrate reset --force`); for humans only |
| `pnpm db:drift` | Fail if `schema.prisma` differs from what the migrations produce on the test database (run `db:test:migrate` first) |

Notes:

- Integration and e2e tests (`pnpm test:e2e`) use only `TEST_DATABASE_URL`; its database name must end with `_test`, otherwise the tests refuse to start. Create the database once: `docker compose exec postgres createdb -U crm crm_test` (Compose) or `createdb -U crm crm_test` (own PostgreSQL). Migrations are applied to it automatically when `test:e2e` starts.
- Never run `prisma init` and never install `prisma` without an exact version: the floating `latest` tag currently points to a release candidate (8.0.0-rc). Add Prisma packages with exact pins, for example `pnpm --filter @crm/api add -E -D prisma@7.10.1` (see ADR 0002).
- If the seed fails on an email conflict, remove the conflicting user row and run it again.

### Using your own PostgreSQL

Docker is optional. Install PostgreSQL 16 or newer (the `citext` extension ships with the contrib package), create the role and databases, then point `.env` at them:

```bash
createdb -U <admin-user> crm
createdb -U <admin-user> crm_test
```

Set `DATABASE_URL` and `TEST_DATABASE_URL` in `.env` to your connection strings (the `crm_test` one must end with `_test`), then run `pnpm db:setup`.

### Health and readiness

- `GET /health`: liveness only; always `200 {"status":"ok"}` while the process runs, even if the database is down.
- `GET /ready`: runs the database check (`SELECT 1`) and the Redis check (`PING` on the queue connection) in parallel, each with a 2-second timeout, on every request. `200 {"status":"ok"}` when both answer; otherwise `503 {"status":"error","checks":{"database":"ok","redis":"down"}}`: only which check is down, never hosts or error text (those are logged). Object storage is deliberately not part of `/ready`: an S3 outage must not take the whole API out of rotation. With the local driver the storage directory is checked as writable once at boot. Use `/ready` as the readiness probe in deployments.

### Logging and request IDs

- Logs are written to stdout by Nest's built-in logger. `LOG_FORMAT=json|text` (default `json` when `NODE_ENV=production`, otherwise `text`) and `LOG_LEVEL=error|warn|log|debug` (default `log`). In `json` mode each line is one JSON object: `level`, `timestamp`, `context`, `message`, `pid` and, inside a request, `requestId`.
- Every response carries `X-Request-Id`. A client may send its own (`A-Z a-z 0-9 . _ : -`, 1-128 characters); anything else is replaced by a generated UUID. Background jobs log as `job:<queue>:<jobId>`.
- Error bodies keep `{ statusCode, error, message, path, timestamp }` and add `requestId`: the same value as the response header and as `requestId` in the server log, so a user can quote one ID.
- One access line per request: `requestId`, `method`, `route` (the matched pattern such as `/v1/workspaces/:workspaceId/companies`, never the raw URL), `status`, `durationMs`, and `userId`/`workspaceId` when known. Never headers, cookies, bodies or query strings. `/health` and `/ready` are logged at `debug` only.
- Structured log fields are redacted: keys matching `pass(word)`, `secret`, `token`, `authorization`, `cookie`, `api-key` become `[REDACTED]` and e-mail addresses are masked (`a***@acme.test`). Prisma errors are logged as class name and codes only.
- An unhandled rejection or uncaught exception is logged at `fatal`, the app is closed gracefully and the process exits with code 1 (the orchestrator restarts it). A failed final attempt of a background job logs the job name, id and attempts, never its payload.
- Starting with a `NODE_ENV` other than `production` logs one warning (cookies are not `Secure`). In production the config check also rejects secrets that look like placeholders (`replace_me`, `changeme`, `example`, `secret`, `password`), JWT secrets with fewer than 16 distinct characters, and non-`https` `CORS_ORIGIN` entries.

### Known limitation: audit log guard

`audit_events` refuses `UPDATE`, and since CRM-048 also `DELETE` and `TRUNCATE`, except in a transaction that sets `crm.audit_purge = 'on'` (the retention job and the test reset) and for the cascade of a deleted workspace. This protects against bugs in application code only: the application uses one database role, so anyone who can run arbitrary SQL with it can set the setting too. Separating roles is planned with CRM-049.

## Authentication

Sign-in uses two `HttpOnly` cookies (ADR 0003), set by `POST /v1/auth/register`, `POST /v1/auth/login` and `POST /v1/auth/refresh`:

| Cookie | Content | Path | SameSite | Lifetime |
| --- | --- | --- | --- | --- |
| `access_token` | HS256 JWT (`sub`, `sid`) | `/` | `Lax` | `JWT_ACCESS_TTL` (15 min) |
| `refresh_token` | random token (only its HMAC is stored) | `/v1/auth` | `Strict` | `JWT_REFRESH_TTL` (30 days) |

- `GET /v1/auth/me` returns the signed-in user and their workspaces. Every route except `/health`, `/ready`,
  `/docs`, `/docs-json`, `/v1/auth/register`, `/v1/auth/login`, `/v1/auth/refresh` and `/v1/auth/logout` requires
  the `access_token` cookie. The guard also looks the session (`sid`) up on every protected request: a revoked,
  expired or foreign session is a 401 even for a correctly signed, unexpired token.
- `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL` accept `s`, `m`, `h`, `d` durations (`15m`, `30d`); the two secrets must differ.
- `Secure` is added to both cookies when `NODE_ENV=production`, so production must be served over HTTPS.
- State-changing requests from an untrusted browser origin are rejected with 403 (`CORS_ORIGIN` is the allow-list).
- Swagger UI (`/docs`): call `POST /v1/auth/login` there; the browser stores the cookie for the same origin, so
  "Try it out" on `GET /v1/auth/me` is then authenticated. Seeded accounts have no password and cannot sign in:
  register a new one.
- `POST /v1/auth/refresh` (no body, `204`): exchanges the `refresh_token` cookie for a new `access_token` and a new
  `refresh_token`. The old refresh token is single-use. Rotation never extends the session: it ends at login +
  `JWT_REFRESH_TTL`. Every failure is the same `401 Invalid refresh token` and clears both cookies. Using a refresh
  token a second time (reuse) revokes the whole session.
  **Clients must serialise refresh (single-flight):** two parallel refreshes with the same token count as reuse and
  end the session (the user has to sign in again). Refresh once, on a 401 from a protected route, and let other
  requests wait for it. If the response to a refresh is lost, sign in again.
- `POST /v1/auth/logout` (no body, `204`): revokes the session named by the `refresh_token` and/or `access_token`
  cookie and clears both cookies. Idempotent; it works without cookies. Only the current session ends.
- A user has at most 10 active sessions; a new login revokes the oldest ones beyond that.
- Rate limits (`@nestjs/throttler`, only on the auth routes, per client IP and per route): login 10 per minute, plus
  10 per 15 minutes per email (normalized, across all IPs); register 10 per hour; refresh and logout 30 per minute.
  The over-limit answer is `429` with the standard `Retry-After` (seconds), for the IP and for the email limit alike; the counters themselves (`X-RateLimit-*`) are exposed only for the IP limit. The email limit can be kept tripped by anyone who keeps sending requests for that address (about 1 per minute), so it can lock a victim out of new sign-ins; this is a known trade-off, see CRM-031. The counters live in memory, per API instance, and
  reset on restart; a Redis store comes with the Redis milestone.
- `TRUST_PROXY` (0 to 5, default `0`) is the number of trusted reverse-proxy hops used to find the client IP. With
  `0` the `X-Forwarded-For` header is ignored (direct access). Behind one reverse proxy set `1`; with `0` behind a
  proxy all clients share one limit, with too large a value clients can spoof their IP. `true` is not supported.

## Workspaces

- `GET|POST /v1/workspaces` (my workspaces, create; at most `MAX_OWNED_WORKSPACES` owned, default 20, then `409`) and
  `GET|PATCH /v1/workspaces/:workspaceId` (view, rename by admin or owner). Every workspace-scoped resource lives under
  `/v1/workspaces/:workspaceId/...` (ADR 0004); a non-member, an unknown or a malformed workspace id all answer `404`.
- Members (CRM-032): `GET /v1/workspaces/:workspaceId/members` (any member; `?limit=1..100` default 20, `?offset=0..1000000`,
  response `{ items: [{ userId, email, role, joinedAt }], total, limit, offset }`, ADR 0005; a bad `limit`/`offset` is `400`),
  `PATCH .../members/:userId` with `{ "role": "owner|admin|member" }` (owner only; `200` with the member) and
  `DELETE .../members/:userId` (`204`; an owner removes anyone, an admin only a `member`). `:userId` is a user uuid or `me`:
  `DELETE .../members/me` leaves the workspace (any role); `PATCH .../members/me` demotes oneself. An unknown, foreign or
  malformed `:userId` is `404 Member not found`; insufficient role is `403`. `409 A workspace must have at least one owner`
  when the last owner would be demoted, removed or leave; `409 The user already owns the maximum number of workspaces (N)`
  when promoting to owner past `MAX_OWNED_WORKSPACES`. A removed member's sessions stay valid (they are per user); their
  next request to that workspace is `404 Workspace not found`. Adding members arrives with invitations (CRM-033).
- **Text fields are plain text.** The API stores and returns names verbatim (it only rejects control and invisible/format
  characters such as bidi marks and zero-width space; ZWJ/ZWNJ stay allowed for emoji and Persian), so a client must escape them on output (no `innerHTML` / `v-html` /
  `dangerouslySetInnerHTML`), and any CSV export must escape cells that start with `=`, `+`, `-` or `@` (formula injection).

## Companies

Companies (CRM-007) live under `/v1/workspaces/:workspaceId/companies` (ADR 0004); every route needs workspace membership.

| Route | Role | Notes |
| --- | --- | --- |
| `GET /companies` | member (`?deleted=only` admin+) | `?q=` case-insensitive substring of the name (`%`, `_`, `\` are literal), `?industry=` exact and case-insensitive, `?sort=name\|createdAt\|updatedAt` (default `createdAt`), `?order=asc\|desc` (default `desc`), `?limit=1..100` (20), `?offset=0..1000000`; response `{ items, total, limit, offset }` (ADR 0005) |
| `POST /companies` | member | body `{ name, website?, industry?, phone?, notes? }`; `201` with the company |
| `GET /companies/:companyId` | member | `200`; a deleted company is `404` |
| `PATCH /companies/:companyId` | member | partial update; an absent key keeps the value, `null` clears an optional field, at least one field is required |
| `DELETE /companies/:companyId` | admin+ | soft delete, `204` |
| `POST /companies/:companyId/restore` | admin+ | `200` with the company; the request body is ignored |

- A company has `id`, `name` (1..200 code points, not unique), `website` (http/https URL, at most 2048), `industry`
  (free text, at most 100), `phone` (at most 50, any format), `notes` (at most 5000, line breaks allowed), `createdAt`,
  `updatedAt` and `deletedAt` (`null` for an active company). All text is plain text (see Workspaces).
- **Soft delete (ADR 0006):** `DELETE` sets `deletedAt`; the row is never removed. A deleted company is invisible on every
  normal route (`404 Company not found` for get/update/delete, absent from lists and totals). The trash is
  `GET /companies?deleted=only` (admin or owner; a member gets `403`), and `restore` brings a company back with all its
  fields. Deleting a deleted company and restoring an active one are `404`, the same as an unknown, foreign or malformed id.
- An invalid UUID in `:companyId` is `404 Company not found` (never `400`). For a UUID-shaped id an invalid PATCH body is
  `400` before the existence check (design CRM-007, R7).

## Contacts

Contacts (CRM-036) live under `/v1/workspaces/:workspaceId/contacts` (ADR 0004); every route needs workspace membership.

| Route | Role | Notes |
| --- | --- | --- |
| `GET /contacts` | member (`?deleted=only` admin+) | `?q=` case-insensitive substring of first name, last name, `first last` or email (`%`, `_`, `\` are literal), `?companyId=` contacts of that active company, `?email=` exact (trimmed, lower-cased), `?sort=firstName\|lastName\|email\|createdAt\|updatedAt` (default `createdAt`; empty `lastName`/`email` always last), `?order=asc\|desc` (default `desc`), `?limit=1..100` (20), `?offset=0..1000000`; response `{ items, total, limit, offset }` (ADR 0005) |
| `POST /contacts` | member | body `{ firstName, lastName?, email?, phone?, jobTitle?, notes?, companyId? }`; `201` with the contact; `409` for a taken email |
| `GET /contacts/:contactId` | member | `200`; a deleted contact is `404` |
| `PATCH /contacts/:contactId` | member | partial update; an absent key keeps the value, `null` clears an optional field (`companyId: null` unlinks), at least one field is required; `409` for a taken email |
| `DELETE /contacts/:contactId` | admin+ | soft delete, `204` |
| `POST /contacts/:contactId/restore` | admin+ | `200` with the contact; the request body is ignored; `409` if its email is now taken |

- A contact has `id`, `firstName` (1..100 code points), `lastName`, `jobTitle` (at most 100), `phone` (at most 50, any
  format), `notes` (at most 5000, line breaks allowed), `email`, `companyId`, `company` (`{ id, name }`), `createdAt`,
  `updatedAt` and `deletedAt`. All text is plain text; optional fields are `null` when empty.
- **Email** is trimmed, lower-cased and validated like the registration email (the same `Email` schema). It is unique among
  the **active** contacts of a workspace (case-insensitive; a deleted contact frees it, another workspace may reuse it,
  any number of contacts may have none). The rule is a partial unique index, so a race gives exactly one winner and
  `409 Contact with this email already exists` for the rest (create, PATCH and restore).
- **Company link (ADR 0007):** `companyId` must be an **active** company of the same workspace, otherwise
  `404 Company not found` (an unknown, foreign and deleted company look the same). A malformed `companyId` in a body or
  query is `400`. A composite foreign key keeps `contact.workspace_id = company.workspace_id` in the database too.
  `company` in a response is the active company; when the company is deleted the contact stays active, `companyId` is kept
  and `company` is `null`; restoring the company shows it again. The `companyId` filter returns nothing for a deleted company.
- **Soft delete (ADR 0006):** as for companies. `DELETE` sets `deletedAt`, a deleted contact is `404` on every normal route
  and absent from lists, `?deleted=only` is the trash for admin or owner, restoring an active contact is `404`.
- An invalid UUID in `:contactId` is `404 Contact not found` (never `400`).

## Pipelines and stages

Pipelines and their stages (CRM-037) live under `/v1/workspaces/:workspaceId/pipelines` (ADR 0004); every route needs workspace membership. They are the configuration the deals (CRM-040, next section) refer to.

| Route | Role | Notes |
| --- | --- | --- |
| `GET /pipelines` | member (`?deleted=only` admin+) | `200 { items, total, limit, offset }` (ADR 0005: `limit` 1-100, default 20; `offset`), each pipeline with its **active** stages by position; ordered by creation (`createdAt, id`); at most 10 active, so the default page holds all. `?deleted=only` is the trash, paginated the same way, newest deletion first (`deletedAt desc, id desc`) |
| `POST /pipelines` | admin+ | body `{ name, stages?: [{ name, type? }] }` (1..20 stages with distinct names); without `stages` the default six are created; `201`; `409` for the limit or a taken name |
| `GET /pipelines/:pipelineId` | member | `200`; a deleted pipeline is `404` |
| `PATCH /pipelines/:pipelineId` | admin+ | body `{ name }` (stages are changed on their own routes); `409` for a taken name |
| `DELETE /pipelines/:pipelineId` | admin+ | soft delete, `204`; the stages are kept untouched; `409 Pipeline has deals` while an active deal sits in any of its stages |
| `POST /pipelines/:pipelineId/restore` | admin+ | `200` with the pipeline and its stages; the body is ignored; `409` if the limit is reached or the name is taken |
| `GET /pipelines/:pipelineId/stages` | member (`?deleted=only` admin+) | `200 { items, total, limit, offset }` (ADR 0005) by position; at most 20 active, so the default page holds all. `?deleted=only` is the paginated trash (`deletedAt desc, id desc`) |
| `POST /pipelines/:pipelineId/stages` | admin+ | body `{ name, type?, position? }`; inserts at `position` (the following stages shift by one; at or past the end, or absent, appends); `201` with the stage |
| `PUT /pipelines/:pipelineId/stages/order` | admin+ | body `{ stageIds }`; `200 { items }` in the new order |
| `PATCH /pipelines/:pipelineId/stages/:stageId` | admin+ | body `{ name?, type? }`, at least one; the position is never changed here |
| `DELETE /pipelines/:pipelineId/stages/:stageId` | admin+ | soft delete, `204`; the following stages move up; `409 Stage has deals` while an active deal sits in the stage; `409` for the last active stage |
| `POST /pipelines/:pipelineId/stages/:stageId/restore` | admin+ | `200`; the stage returns at the END of the pipeline; `409` if the limit is reached or the name is taken |

- **Default pipeline (ADR 0009):** every workspace starts with one pipeline, **Sales**, with the stages `Lead`, `Qualified`,
  `Proposal`, `Negotiation` (type `open`), `Won` (`won`) and `Lost` (`lost`). It is created in the same atomic write as the
  workspace (`POST /workspaces` and registration), existing workspaces got it from the migration, and the seed gives it to the
  demo workspaces. It is an ordinary pipeline: it can be renamed, edited or deleted, and nothing recreates it. The template is
  `apps/api/src/pipelines/default-pipeline.ts` (the migration carries a literal copy; a unit test proves they are equal).
- **Names** are plain text, 1..100 code points, case-insensitive (also for Cyrillic) and unique among the **active** pipelines of
  a workspace and among the **active** stages of a pipeline; a deleted one frees its name. A stage `type` is `open`, `won`
  or `lost` (default `open`) and can be changed freely.
- **Limits:** at most **10 active pipelines** per workspace and **20 active stages** per pipeline; deleted ones are not counted.
  When a limit and a name both fail, the limit message wins.
- **Positions (ADR 0008):** the active stages of a pipeline always have the positions `0..n-1` without gaps or duplicates.
  Create with `position`, delete and restore keep that in one database statement; a deleted stage has `position: null`.
  `PUT .../order` takes **exactly** the ids of the active stages, each once, and answers `400` otherwise (`stageIds: must list every
  active stage of the pipeline exactly once; reload the stages and retry`): a missing, extra, deleted, foreign or unknown id all give
  the same `400` (it is also the answer to a stale list after another admin added or removed a stage - reload and retry).
- **Concurrency:** every write of the stages of one pipeline (and create, rename and restore of pipelines of one workspace) runs
  under a PostgreSQL advisory lock as `[lock, one gated statement]` in a batch transaction at READ COMMITTED, so parallel
  requests give consistent positions, limits and names; a unique constraint is only the safety net.
- **Soft delete (ADR 0006):** deleting a pipeline hides it and its stages (`404` on every route below it); restoring it brings
  back the same stages at the same positions. `?deleted=only` is the trash for admin or owner. An invalid UUID in a path is
  `404 Pipeline not found` / `404 Stage not found` (never `400`); a stage of another pipeline or workspace is a `404` too.

## Deals

Deals (CRM-040) live under `/v1/workspaces/:workspaceId/deals` (ADR 0004); every route needs workspace membership. A deal sits in a
**stage** of a pipeline; its pipeline is the pipeline of that stage, and its `status` is the **type of the stage** (`open`, `won`,
`lost`; not stored, so changing a stage's type changes the status of its deals). Soft delete as in ADR 0006.

| Route | Role | Notes |
| --- | --- | --- |
| `GET /deals` | member (`?deleted=only` admin+) | `200 { items, total, limit, offset }` (ADR 0005). Filters (AND): `q` (substring of the title, case-insensitive, `% _ \` literal), `pipelineId`, `stageId`, `status`, `contactId`, `companyId` (deals of an **active** contact/company of the workspace; a deleted, foreign or unknown one is an empty page). `sort` = `title`, `amountMinor`, `expectedCloseDate`, `createdAt` (default), `updatedAt`; `order` = `asc`/`desc` (default `desc`); NULLs always last; `id` ends the order. `?deleted=only` is the trash |
| `POST /deals` | member | body `{ title, stageId, amountMinor?, currency?, contactId?, companyId?, expectedCloseDate?, notes? }`; `201`; `404 Stage / Contact / Company not found` (in that order) for an unknown, foreign or deleted target |
| `GET /deals/:dealId` | member | `200`; a deleted deal is `404` |
| `PATCH /deals/:dealId` | member | at least one of `title`, `amountMinor`, `currency`, `contactId`, `companyId`, `expectedCloseDate`, `notes`; `null` clears (not `title`); `stageId` is `400` (use `move`) |
| `POST /deals/:dealId/move` | member | body `{ stageId }`: an active stage of the **same pipeline**; `200`; the same stage is a no-op `200`; `404 Deal / Stage not found`, `409 Stage belongs to another pipeline` |
| `DELETE /deals/:dealId` | admin+ | soft delete, `204`; contact, company and stage are untouched |
| `POST /deals/:dealId/restore` | admin+ | optional body `{ stageId }` (an active stage of the same pipeline); without it the deal returns to the stage it was deleted from. `200`; `404 Deal / Stage not found`, `409 Stage belongs to another pipeline`, `409 Pipeline is deleted`, `409 Stage is deleted` |

- **Money:** `amountMinor` is an integer number of **minor units** of `currency` (USD/EUR: cents, 2 decimals; JPY: none; scaling is the
  client's job), `0 .. 999999999999999` (10^15 - 1, so it is a safe JSON number), and `currency` is an upper-case ISO 4217 code (`USD`,
  `EUR`, `UAH`; `usd` is `400`, the list comes from Node's ICU). They are set **together or not at all** (`{ amountMinor: null,
  currency: null }` clears both). There is no conversion and no sums (milestone 9).
- **View:** `{ id, title, pipelineId, pipeline { id, name }, stageId, stage { id, name, type }, status, amountMinor, currency, contactId,
  contact { id, firstName, lastName }, companyId, company { id, name }, expectedCloseDate (YYYY-MM-DD), notes, createdAt, updatedAt,
  deletedAt }`. A deleted contact or company is `null` (its id stays); in the trash `stage`/`pipeline` are objects even when deleted.
- **Integrity (ADR 0007, ADR 0008):** a deal can only reference a stage (with its pipeline), contact and company of its own workspace
  (composite foreign keys). A stage or a pipeline with an **active deal** cannot be deleted (`409 Stage has deals` / `409 Pipeline has
  deals`; deleted deals do not count). Creating, moving and restoring a deal take the pipeline's advisory lock **shared**, deleting a
  stage or pipeline takes it **exclusive**, so a deal can never end up in a deleted stage; deal writes of one pipeline do not wait for
  each other. The lock key is read in SQL from a row of the caller's workspace, so a foreign id takes no lock.
- **Not in this slice:** history of moves, owner, products, probability, sums per stage, currency conversion, moving between
  pipelines, bulk operations.
- An invalid UUID in `:dealId` is `404 Deal not found` (never `400`).

## Tasks

Tasks (CRM-038) live under `/v1/workspaces/:workspaceId/tasks` (ADR 0004); every route needs workspace membership. A task is a next
action ("call back by Friday") with an optional **due date**, an optional **assignee** (a member of the workspace) and optional links to a
**contact, company and deal** (any combination of the three, or none). Its `status` is `open` or `done` and is **not stored**: `done` is
`completedAt` being set. Soft delete as in ADR 0006.

| Route | Role | Notes |
| --- | --- | --- |
| `GET /tasks` | member (`?deleted=only` admin+) | `200 { items, total, limit, offset }` (ADR 0005). Filters (AND): `q` (substring of the title, case-insensitive, `% _ \` literal), `assigneeId` (a user id, `me` = the caller, `none` = unassigned; an unknown or foreign user is an empty page), `status` (`open`/`done`), `overdue=true` (open tasks with `dueAt` in the past), `dueAfter` (`dueAt >=`) / `dueBefore` (`dueAt <`; ISO date-time **with an offset**; tasks without a due date never match), `contactId`, `companyId`, `dealId` (tasks of an **active** target of the workspace; a deleted, foreign or unknown one is an empty page). `sort` = `dueAt` (default), `createdAt`, `updatedAt`, `title`; `order` = `asc` (default)/`desc`; tasks without `dueAt` are always last; `id` ends the order. `?deleted=only` is the trash |
| `POST /tasks` | member | body `{ title, description?, dueAt?, assigneeId?, contactId?, companyId?, dealId? }`; `201`; `404 Contact / Company / Deal / Assignee not found` (in that order) for an unknown, foreign or deleted target or a user who is not a member |
| `GET /tasks/:taskId` | member | `200`; a deleted task is `404` |
| `PATCH /tasks/:taskId` | member | at least one of `title`, `description`, `dueAt`, `status`, `assigneeId`, `contactId`, `companyId`, `dealId`; an absent key is unchanged, `null` clears (not `title`/`status`); `status: "done"` sets `completedAt` to now (again `done` moves it), `"open"` clears it; `completedAt` in the body is ignored |
| `DELETE /tasks/:taskId` | admin+ | soft delete, `204`; targets and the assignee are untouched |
| `POST /tasks/:taskId/restore` | admin+ | `200`; deleted targets do not block (they stay `null` in the view) |

- **View:** `{ id, title, description, status, completedAt, dueAt, assigneeId, assignee { userId, email }, contactId, contact { id,
  firstName, lastName }, companyId, company { id, name }, dealId, deal { id, title }, createdAt, updatedAt, deletedAt }`. Dates are ISO
  8601 UTC with milliseconds. A deleted or foreign contact, company or deal is `null` (its id stays and the object comes back when the target is
  restored).
- **Assignee:** `assigneeId` is the `userId` of a **member** of the workspace; the caller may assign themselves (`me` is only a list
  filter). When a member leaves or is removed, their tasks **stay** (active and deleted) and lose only the assignment (`assigneeId: null`);
  joining again does not bring it back. The database does this (`ON DELETE SET NULL ("assignee_id")` on the composite foreign key to
  `memberships`; the column list is written by hand in the migration because Prisma cannot express it, `schema.int-spec` checks it). A
  member who leaves while a task is being created or assigned makes that request `404 Assignee not found`, never a `500`.
- **Integrity (ADR 0007):** a task can only reference a contact, company, deal and assignee of its own workspace (composite foreign
  keys). The roles of members do not matter for the assignment (a role change keeps it).
- **Not in this slice:** priority, reminders, recurring tasks, subtasks, comments, the author of a task, activity events of tasks (CRM-039 only
  covers deals), bulk operations.
- An invalid UUID in `:taskId` is `404 Task not found` (never `400`).

## Activity

The activity timeline (CRM-039) lives under `/v1/workspaces/:workspaceId/activities` (ADR 0004); every route needs workspace membership.
An **activity** is a **note** written by a member, or a **system event of a deal** written by the API itself: `deal_created` (the stage the
deal started in) and `deal_stage_changed` (from stage, to stage). The event is written by the **same SQL statement** as the change, so a
deal change always has exactly one event and a rejected change has none (a move into the stage the deal is already in is a no-op without an
event). Events of tasks, contacts and companies, field edits, and delete/restore of deals are **not** recorded (that is the audit log, M9).

| Route | Role | Notes |
| --- | --- | --- |
| `GET /activities` | member (`?deleted=only` admin+) | the feed of **exactly one** of `contactId`, `companyId`, `dealId` (an **active** target of the workspace; a deleted, foreign or unknown one is an empty page). Newest first (`createdAt desc, id desc`), **cursor pagination** (ADR 0010): `limit` 1-100 (default 20), `cursor`; `200 { items, nextCursor, limit }` — no `total`, no `offset`. A deal event is in the feed of the deal **and** of the contact and company the deal had at that moment |
| `POST /activities` | member | note `{ body, contactId?, companyId?, dealId? }` — `body` 1-5000 characters, **at least one** target (any combination); `201`; `404 Contact / Company / Deal not found` (in that order); `type`, `authorId` etc. in the body are ignored (the author is the caller) |
| `PATCH /activities/:activityId` | author only | `{ body }`; targets never change; another member, an admin and even the owner get `403`; a system event is `409 System activities cannot be changed` |
| `DELETE /activities/:activityId` | author, or admin+ | soft delete of a note, `204`; another member `403`; a system event `409` |
| `POST /activities/:activityId/restore` | admin+ | `200`; the note comes back with its old fields |

- **Cursor:** pass the `nextCursor` of a page back as `cursor`, **unchanged** (it is opaque; an invalid one is `400 cursor: Invalid cursor`).
  `nextCursor: null` is the last page. A note added while you page shows at the head on a reload and is never a duplicate in a later page; a
  deleted row disappears; a row is never returned twice in one walk. The page is one index range scan, so a deep page costs the same as the
  first (the keyset is written as a SQL row comparison, which PostgreSQL turns into an index condition; see ADR 0010).
- **View:** `{ id, type, body, payload, authorId, author { userId, email }, contactId, contact { id, firstName, lastName }, companyId,
  company { id, name }, dealId, deal { id, title }, createdAt, updatedAt, deletedAt }`. A note has `body` and `payload: null`; an event has
  `body: null` and `payload` = `{ stage: { id, name } }` or `{ fromStage, toStage }` — a **snapshot**, a later rename of a stage does not change it.
  `author` is `null` when the author is no longer a member (`authorId` stays, the email is not shown). A deleted target is `null` with its id kept.
- **Integrity (ADR 0007):** an activity can only point at a contact, company and deal of its own workspace (composite foreign keys); three
  hand-written `CHECK`s keep the shape (at least one target; a note has a body and no payload, an event the reverse; the payload is an object of at
  most 2 KB). `db:drift` cannot see them; `schema.int-spec` checks them.
- **Not in this slice:** events for deals created before this release (no backfill), mentions, attachments, a workspace-wide feed, search.
- An invalid UUID in `:activityId` is `404 Activity not found` (never `400`).

## Development checks

Run all five checks at once with `pnpm check` (the database must be reachable and `TEST_DATABASE_URL` set) (or `scripts\check.cmd` on Windows), or individually from the repository root.

PowerShell:

```powershell
pnpm.cmd build
pnpm.cmd test
pnpm.cmd test:e2e
pnpm.cmd typecheck
pnpm.cmd lint
```

Command Prompt:

```cmd
pnpm build
pnpm test
pnpm test:e2e
pnpm typecheck
pnpm lint
```

## Continuous integration

GitHub Actions ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml)) runs on every pull request and on pushes to `main`: `pnpm install --frozen-lockfile`, then `build`, `typecheck`, `lint`, `db:test:migrate`, `db:drift`, `test`, and `test:e2e` on Node.js 24. Further jobs: production `docker build`, `pnpm audit --prod`, dependency review (PRs; needs the repository's Dependency graph and the variable `DEPENDENCY_REVIEW_ENABLED=true`), the backup/restore smoke test, and CodeQL in [`codeql.yml`](./.github/workflows/codeql.yml). The job runs a `postgres:17-alpine` service container (waits for `pg_isready`); the migration step fails the job before any test starts, and the drift step fails if `schema.prisma` and the migrations disagree. CI has no `.env` file; it provides test-only environment variables in the workflow (no real secrets).

## Deployment and operations

- [docs/deployment.md](./docs/deployment.md): production image (`Dockerfile`), `deploy/docker-compose.prod.yml`, configuration, migrations, readiness.
- [docs/backup-restore.md](./docs/backup-restore.md): `scripts/backup.sh`, `scripts/restore.sh`, `scripts/smoke-deploy.sh` (also run in CI).
- [docs/architecture.md](./docs/architecture.md) and [docs/known-limitations.md](./docs/known-limitations.md).

## Adding dependencies

Add packages only through pnpm so that both `apps/api/package.json` and `pnpm-lock.yaml` are updated, and commit both files together:

```bash
pnpm --filter @crm/api add <package>
pnpm --filter @crm/api add -D <package>   # dev-only, e.g. @types/*
```

Do not rely on setup scripts or manual installs to provide packages; a fresh clone must work with `pnpm install --frozen-lockfile`.

## Repository layout

```text
apps/
  api/          NestJS backend
  web/          Optional test client; not implemented
packages/
  shared/       Shared types/utilities; not implemented
docs/
  adr/          Architecture decisions; not implemented
  plan/         Existing Ukrainian learning plans; leave unchanged
  backend-learning-roadmap.md
PROJECT_STATUS.md
```

## Security and Git

- Never commit `.env`, passwords, tokens, or other secrets.
- `.env.example` is safe to commit only while it contains development placeholders.
- `docs/plan` is ignored by `.gitignore`; those Ukrainian plan files should remain unchanged.
- Review `git status` before staging files. Ignore rules prevent accidental adds but do not protect against explicitly force-adding a file.
