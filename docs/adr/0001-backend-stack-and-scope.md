# ADR 0001: Backend stack and scope

- Status: accepted
- Date: 2026-12-07

## Context

The project is a learning CRM. The API is the product; frontend work is out of scope for now.
The data is highly relational (contacts belong to companies, deals to contacts, activities to everything),
and users need arbitrary filters and reports.

## Decision

- **NestJS + TypeScript (strict, ESM)** — modules, dependency injection, guards and pipes teach clear layering:
  controller (HTTP) → service (business rules) → Prisma (data access).
- **PostgreSQL** — relations, constraints (FK, unique), ACID transactions, full-text search.
- **Prisma** — schema-first migrations and a typed client.
- **Zod** — runtime validation of environment variables and request bodies (TypeScript types do not exist at runtime).
- **Multi-tenancy: shared tables with `workspace_id`** — simplest model; protected by a membership guard and by
  tests that prove workspace A cannot see workspace B.
- **First release scope:** accounts, workspaces, contacts, companies; deals next.

## Alternatives

- Fastify without Nest — closer to bare Node, but more wiring by hand.
- Drizzle / TypeORM — Drizzle is a good choice too; Prisma was chosen for its migration workflow.
- Firestore — no JOINs or DB-level integrity; data would have to be duplicated by hand.

## Consequences

Every business table carries `workspace_id`, and every query must filter by it.
