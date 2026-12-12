# CRM Backend Learning Project

## Purpose

Build a practical CRM backend while learning backend engineering with **NestJS**, TypeScript, PostgreSQL, and a test-first workflow. The API is the main product. A generated or minimal web client may be used for testing, but frontend development is out of scope for now.

This is a learning project and is not production-ready.

## Current status

- NestJS API scaffold is in `apps/api`.
- `GET /health` responds with `{"status":"ok"}`; Swagger UI is served at `/docs`.
- The API loads `.env` and validates it with Zod at startup; invalid or missing values stop the process with a readable error.
- PostgreSQL, Redis, and Mailpit are available through Docker Compose.
- The API does not yet connect to PostgreSQL, Redis, email, or object storage.
- MinIO image references in Compose currently cannot be pulled; start only the available services listed below.
- See [PROJECT_STATUS.md](./PROJECT_STATUS.md) for completed work, checks, limitations, and next milestones.
- See the [backend learning roadmap](./docs/backend-learning-roadmap.md) for the longer implementation sequence.

## Requirements

- Node.js 22.12+ (required by `helmet` and `@nestjs/swagger`; enforced via `engines` in `package.json`; CI uses Node.js 24)
- pnpm — the exact version is pinned in `packageManager` in the root `package.json` (currently `pnpm@10.28.0`; `corepack enable` picks it up automatically)
- Docker Desktop with Docker Compose

## Quick start

Run from the repository root. The same commands work in bash (macOS/Linux) and PowerShell (in Windows PowerShell use `pnpm.cmd` instead of `pnpm` if script execution is restricted):

```bash
pnpm run setup      # creates .env from .env.example if missing, then pnpm install --frozen-lockfile
pnpm infra:up       # docker compose up -d postgres redis mailpit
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

The MinIO images currently referenced in Compose are unavailable. Start the services needed for the current stage explicitly:

```powershell
docker compose up -d postgres redis mailpit
docker compose ps
```

Do not use `docker compose down -v` unless you intend to delete the local database and Redis volumes.

### 4. Start the API

PowerShell:

```powershell
pnpm.cmd dev
```

Command Prompt:

```cmd
pnpm dev
```

The API listens on port `3000` by default. Verify it at <http://localhost:3000/health>; the API documentation is at <http://localhost:3000/docs>.

## Local services

| Service | Local address | Current use |
| --- | --- | --- |
| NestJS API | <http://localhost:3000> | `GET /health` and Swagger UI at `/docs` |
| PostgreSQL | `localhost:5432` | Running; not connected to the API yet |
| Redis | `localhost:6379` | Running; not connected to the API yet |
| Mailpit SMTP | `localhost:1025` | Running; not connected to the API yet |
| Mailpit web UI | <http://localhost:8025> | View captured email when email integration is added |
| MinIO | `localhost:9000` / `localhost:9001` | Not available until its container image is replaced or licensed AIStor is configured |

The API loads `.env` (from the repository root) and validates it at startup; `DATABASE_URL`, `JWT_ACCESS_SECRET`, and `JWT_REFRESH_SECRET` are required, including for `test:e2e`. Compose also reads `.env` for its own service settings.

## Development checks

Run all five checks at once with `pnpm check` (or `scripts\check.cmd` on Windows), or individually from the repository root.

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

GitHub Actions ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml)) runs on every pull request and on pushes to `main`: `pnpm install --frozen-lockfile`, then `build`, `typecheck`, `lint`, `test`, and `test:e2e` on Node.js 24. CI has no `.env` file; it provides test-only environment variables in the workflow (no real secrets).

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
