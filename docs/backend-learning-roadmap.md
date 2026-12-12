# Backend Learning Roadmap

## Goal and current state

Build a production-minded CRM API as a way to learn backend engineering, with **NestJS and TypeScript** as the primary focus. The API is the product; a generated or minimal web client is only a disposable tool for exercising endpoints.

The repository has pnpm workspace declarations, environment templates, and local Docker Compose services. `apps/api` now contains a NestJS application with a passing health endpoint; the root package exposes its build, test, type-check, lint, and development scripts. PostgreSQL, Redis, and Mailpit are available locally. The MinIO image references currently cannot be pulled, so use only the available services until a supported object-storage option is selected. `apps/web`, `packages/shared`, and `docs/adr` do not yet contain project files.

Keep the two existing Ukrainian learning plans in `docs/plan` unchanged. This roadmap is an English implementation sequence that narrows their full-stack scope to the backend.

## Recommended learning stack

- **Runtime and framework:** Node.js, TypeScript (strict), NestJS
- **Database:** PostgreSQL with Prisma migrations and client
- **Validation and API contract:** NestJS validation at HTTP boundaries, Swagger/OpenAPI
- **Authentication:** short-lived access credentials and revocable refresh sessions in secure cookies; decide and document exact token/session design before implementation
- **Background work:** Redis and BullMQ, introduced only when the API has a real asynchronous use case
- **Object storage and email:** Mailpit locally; select a pullable S3-compatible service before implementing attachment storage
- **Verification:** unit tests, PostgreSQL integration tests, and API-level end-to-end tests

Use the existing Compose services rather than adding infrastructure early. Add dependencies only when their milestone begins. Record significant choices and alternatives in short Architecture Decision Records (ADRs).

## Step-by-step plan

### 1. Establish the baseline

- Confirm pnpm and Docker Compose work locally; copy `.env.example` to `.env`.
- Keep `.env` and all files under `docs/plan` ignored by Git; commit only safe templates such as `.env.example`.
- Add an initial ADR describing NestJS, PostgreSQL, Prisma, and the backend-first scope.
- Agree on a small first release: accounts, workspaces, contacts, companies, and deals.

**Exit check:** local configuration works, secrets and Ukrainian plan files remain untracked, and the initial decisions are documented.

### 2. Create the NestJS application and developer workflow

- Create the NestJS app in `apps/api` and make pnpm workspace scripts usable from the repository root.
- Enable strict TypeScript, formatting, linting, and scripts for build, test, and type-check.
- Add a minimal CI workflow that runs those checks.
- Keep `apps/web` optional; use Swagger UI, curl, or generated test tooling to exercise the API.

**Exit check:** a clean checkout can install dependencies, build the API, run its tests, and start a health-check endpoint.

### 3. Define the HTTP boundary and configuration

- Validate environment variables at startup and fail clearly when required values are missing.
- Add global request validation, consistent error responses, CORS allow-listing, and API versioning.
- Publish a Swagger/OpenAPI contract for implemented endpoints.
- Add `/health` and `/ready` checks that distinguish process health from dependency readiness.

**Exit check:** invalid input and invalid configuration fail predictably; endpoint behavior is discoverable without a custom frontend.

### 4. Connect PostgreSQL and establish persistence practices

- Add Prisma and create the initial schema, migration, and deterministic development seed.
- Start with users, workspaces, memberships, and the smallest useful CRM entities.
- Learn relational constraints, indexes, transactions, and migrations through real queries.
- Add repository/service tests and integration tests against PostgreSQL.

**Exit check:** a fresh local database can be migrated and seeded, and a tested API operation persists and retrieves data.

### 5. Implement authentication

- Add registration, login, password hashing, logout, refresh, and password reset.
- Store only hashes of reset/refresh secrets when applicable; apply secure cookie settings and rate limits.
- Return non-enumerating responses for account recovery and test both success and failure cases.
- Defer email confirmation and 2FA until the basic authentication lifecycle is reliable.

**Exit check:** automated tests cover valid and invalid authentication, expired/reused credentials, and session revocation.

### 6. Enforce workspace isolation and roles before CRM expansion

- Add workspace membership and owner/admin/member authorization.
- Resolve the active workspace from authenticated context, not from an untrusted client claim alone.
- Make workspace scope explicit in data access and write tests proving one workspace cannot read or change another's records.
- Add authorization guards and negative tests before introducing more business endpoints.

**Exit check:** cross-workspace access is denied by default and covered by tests for every implemented resource.

### 7. Build the core CRM API

- Implement contacts and companies with CRUD, relationships, filtering, sorting, and bounded pagination.
- Add DTO validation, consistent not-found/conflict behavior, and soft deletion where appropriate.
- Add deals, pipelines, stages, tasks, and activity history in small vertical increments.
- Use database transactions where a business operation changes related records; add optimistic concurrency only when concurrent edits become relevant.

**Exit check:** documented endpoints support core CRM workflows, tenant isolation is tested, and critical service logic has unit and integration coverage.

### 8. Add asynchronous and file capabilities

- Introduce BullMQ for a concrete task such as email delivery, reminders, or CSV import.
- Make workers idempotent and define retry/backoff behavior; test failure and retry paths.
- Add Mailpit email delivery and S3-compatible attachments with server-side validation and access checks.
- Add an outbox only when reliable publication of database changes to queues or webhooks is needed.

**Exit check:** a background job can be retried safely, and file/email operations cannot cross workspace boundaries.

### 9. Improve search, reliability, and external API support

- Add PostgreSQL full-text search and inspect query plans before adding caching.
- Add audit history, idempotency keys, and transactional outbox incrementally as real use cases require them.
- Publish stable OpenAPI documentation; later add scoped API keys and signed, retryable webhooks.
- Measure slow queries and document before/after results for optimizations.

**Exit check:** external API behavior, retries, authorization, and operational failure modes are documented and tested.

### 10. Prepare for deployment and demonstrate the work

- Add structured logs, request IDs, dependency readiness, and actionable error reporting.
- Run unit, integration, and API end-to-end suites in CI; include security checks and dependency review.
- Create a production container and deployment configuration with secrets supplied outside Git.
- Document local setup, architecture, migrations, backup/restore, and known limitations in English.
- Use generated UI or API tooling only as a test harness; spend project time on API behavior and backend quality.

**Exit check:** a clean environment can deploy the API, run migrations safely, verify readiness, and restore a documented backup.

## Keep scope under control

Complete the foundational API, authentication, workspace isolation, contacts/companies, and deals before starting optional infrastructure-heavy features. Treat 2FA, real-time updates, analytics dashboards, CSV import/export, public API keys, and advanced webhooks as later milestones. Do not trade away tenant-isolation tests, input validation, or database migration discipline to add more features.

For each milestone, capture:

1. The user or system problem being solved.
2. The API contract and data model.
3. The implementation and tests.
4. The failure cases and security boundaries.
5. A short ADR when a meaningful architectural choice is made.
