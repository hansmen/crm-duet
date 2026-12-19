# Architecture overview

A single NestJS 12 API (`apps/api`, TypeScript, ESM) on PostgreSQL 17 (Prisma 7 with the `pg` driver adapter), Redis (BullMQ queues,
shared rate-limit counters) and an attachment store (local disk or S3). Decisions are recorded as ADRs in [`adr/`](./adr); the HTTP
contract is [`api/openapi.json`](./api/openapi.json) with the rules in [`api/external-api.md`](./api/external-api.md).

## Request path

`helmet` + CORS + CSRF origin check → cookie parsing → global Zod validation pipe → access-token guard (JWT cookie plus a session
lookup on every request) → rate limits (auth routes, per-user write limit, upload slots) → workspace membership/role check →
controller → service → Prisma. Resources live under `/v1/workspaces/:workspaceId/...` (ADR 0004); every query is tenant-scoped
(ADR 0007). `/health` and `/ready` are unversioned.

## Modules (`apps/api/src`)

| Module | Responsibility | ADR |
| --- | --- | --- |
| `auth` | register/login, rotating refresh tokens with reuse detection, sessions, password reset, auth rate limits | 0003, 0011 |
| `workspaces` | workspaces, memberships and roles (owner/admin/member), quotas | 0004, 0009 |
| `companies`, `contacts`, `pipelines`, `deals`, `tasks`, `activities` | CRM data; soft delete, ordered children, cursor/offset pagination | 0005, 0006, 0008, 0010 |
| `attachments`, `storage` | file metadata, upload/download, trash and purge; `StorageDriver` with local and S3 drivers | 0012 |
| `search` | PostgreSQL full-text search | 0013 |
| `idempotency`, `audit` | `Idempotency-Key` on create routes; append-only audit log with retention | 0014 |
| `queue`, `mail` | BullMQ producer and in-process worker; SMTP mailer (Mailpit in dev) | 0011 |
| `rate-limit` | throttler storage in memory or Redis, fail-open/fail-closed policy per route | — |
| `health`, `prisma`, `config`, `common`, `openapi` | probes, database client, Zod env schema, filters/helpers, OpenAPI export and compatibility check | 0002 |

## Runtime topology

```text
client ──TLS──> reverse proxy ──> api (node dist/main.js) ──> PostgreSQL
                                   ├──> Redis (queues, rate limits)
                                   ├──> SMTP relay
                                   └──> attachment volume | S3 bucket
migrate (one-shot job, prisma migrate deploy) runs before each rollout
```

The BullMQ worker and the periodic cleanups (sessions, idempotency keys, audit retention, attachment purge/sweep) run inside the API
process; `QUEUE_WORKER_ENABLED=false` turns the worker off for instances that should only enqueue.

Operations: [deployment.md](./deployment.md), [backup-restore.md](./backup-restore.md), [known-limitations.md](./known-limitations.md).
