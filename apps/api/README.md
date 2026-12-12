# CRM API

NestJS API workspace package.

## Requirements

- Node.js 24 or newer
- pnpm 10
- Docker Compose services for PostgreSQL, Redis, and Mailpit when those integrations are added

## Run locally

From the repository root:

```powershell
pnpm.cmd install
pnpm.cmd dev
```

The API listens on port `3000` by default. Check `http://localhost:3000/health` for:

```json
{"status":"ok"}
```

## Checks

Run these from the repository root:

```powershell
pnpm.cmd build
pnpm.cmd test
pnpm.cmd test:e2e
pnpm.cmd typecheck
pnpm.cmd lint
```

The health endpoint currently checks that the HTTP application responds. Dependency readiness will be added when the API connects to those services.
