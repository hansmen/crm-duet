# ADR 0002: Prisma 7 with the `prisma-client` generator, the `pg` driver adapter and a separate test database

- Status: accepted
- Date: 2026-12-12

## Context

ADR 0001 chose PostgreSQL and Prisma. CRM-004 is the first ticket that connects the API to the database, so the
Prisma version, the way the client is generated and loaded, and the way tests reach a database must be fixed once
for every later ticket. Constraints:

- `apps/api` is ESM only (`"type": "module"`), TypeScript `module`/`moduleResolution: nodenext`, NestJS 12, Vitest 4
  (Vite 8), Node >= 22.12 locally and Node 24 in CI, pnpm 10 (dependency build scripts are blocked by default).
- PostgreSQL 16 locally (no Docker in the agents' environment), `postgres:17-alpine` in docker compose and CI.
- A clean checkout must build and typecheck without a manual `prisma generate` step.
- Tests must never touch the developer database (`crm`); they use `TEST_DATABASE_URL` (`crm_test`).
- Emails must be unique case-insensitively at the database level, and `schema.prisma` must match the migrations
  exactly (no drift).

State of the registry on 2026-12-12 (`pnpm view`):

- `prisma` dist-tag `latest` = `8.0.0-rc.43` (a release candidate; there is no `@prisma/client@8`).
- `@prisma/client` / `@prisma/adapter-pg` `latest` = `7.10.1`; `prisma@7.10.1` is the matching stable CLI.

A spike (outside the repository) verified the decisions below with Prisma 7.10.1 against local PostgreSQL 16:
client generation, `tsc` with `nodenext` (typecheck and emit), running the emitted ESM with Node 22, NestJS DI
under Vitest, queries through `@prisma/adapter-pg`, `migrate deploy` / `migrate diff`, and a seed run through `tsx`.

## Decision

1. **Prisma 7.10.1, pinned exactly** for `prisma`, `@prisma/client` and `@prisma/adapter-pg`
   (`pnpm add -E ...@7.10.1`). Never install `prisma` without a version: the floating `latest` tag currently resolves
   to an 8.x release candidate that does not match the 7.x client. Moving to Prisma 8 is a separate ticket and ADR
   once 8 is GA.
2. **Generator `prisma-client`** (not the legacy `prisma-client-js`) with
   `output = "../src/generated/prisma"`, `moduleFormat = "esm"`, `importFileExtension = "js"`.
   The client is TypeScript source generated inside `src/`, so `nest build` compiles it into `dist/` and the
   `nodenext` `.js` import convention works unchanged. The folder is git-ignored and ignored by oxlint.
   Generation runs automatically: `postinstall: prisma generate` and `build: prisma generate && nest build` in
   `apps/api/package.json` (generation needs no database).
3. **Driver adapter `@prisma/adapter-pg` + `pg`** (Prisma 7 has no built-in Rust query engine for this setup).
   `PrismaService extends PrismaClient` and builds `new PrismaPg({ connectionString, connectionTimeoutMillis })`
   from the validated `DATABASE_URL`. The client connects lazily; the service does not call `$connect()` at startup,
   so the API starts without a database (`/health` 200, `/ready` 503) and closes the pool on shutdown.
4. **`prisma.config.ts`** in `apps/api` is the single CLI configuration (schema, migrations path, seed command,
   datasource URL). It loads `.env` files with `process.loadEnvFile` (same lookup order as `ConfigModule`,
   real environment variables win), so no `dotenv` dependency is needed. The datasource URL is optional in this file
   so that `prisma generate` works on a clean checkout without `.env`.
5. **Case-insensitive email uniqueness with `citext`** (`email String @unique @db.Citext`) and the
   `postgresqlExtensions` preview feature (`extensions = [citext]`), so the extension is part of the schema and
   `migrate dev` / `migrate diff` generate `CREATE EXTENSION IF NOT EXISTS "citext"` themselves.
   Prisma keeps modelling the column as unique (`findUnique` / `upsert` by email work), and lookups are
   case-insensitive in the database.
6. **Roles as a PostgreSQL enum** (`membership_role`: `owner`, `admin`, `member`) modelled by a Prisma `enum`.
7. **Separate test database with a guard.** Tests use only `TEST_DATABASE_URL`; its database name must end with
   `_test`, otherwise tests and the test CLI config refuse to start. There is no fallback to `DATABASE_URL`.
   A second CLI config, `prisma.test.config.ts`, reuses `prisma.config.ts` and swaps the datasource to the guarded
   test URL; it is passed with `--config` (cross-platform, no shell-specific environment syntax). Unit tests
   (`pnpm test`) never touch a database; integration and e2e tests (`pnpm test:e2e`) run against the test database,
   one file at a time, and each test prepares its own data.
8. **Migrations are applied with `prisma migrate deploy` only** on shared databases (CI, test, later production).
   CI checks schema drift with `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma
   --exit-code` right after `migrate deploy` (no shadow database needed).

## Alternatives

- **Prisma 8 release candidate.** Pros: newest major. Cons: not GA, no matching `@prisma/client`, stricter Node
  range (`^22.18`), packaging and guidance still moving. Rejected for now.
- **Legacy generator `prisma-client-js`** (client in `node_modules/.prisma`). Pros: zero-config import from
  `@prisma/client`, familiar from older tutorials. Cons: deprecated path in Prisma 7, CommonJS-first output,
  generation hidden in `node_modules` and easy to get stale under pnpm. Rejected.
- **Output outside `src/`** (for example `apps/api/generated`). Pros: keeps generated code out of the source tree.
  Cons: `nest build` uses `rootDir: ./src`, so the generated files would need a second build step or path mapping.
  Rejected.
- **`dotenv` in `prisma.config.ts`.** Pros: what `prisma init` writes. Cons: an extra dependency for what
  `process.loadEnvFile` (Node >= 21.7) already does. Rejected.
- **Unique index on `lower(email)` in hand-written SQL.** Pros: no extension; the spike showed Prisma 7 ignores the
  expression index, so there is no drift. Cons: Prisma no longer knows the email is unique (no `findUnique`/`upsert`
  by email, the seed and CRM-005 login need `findFirst` + manual `lower()`), and the constraint lives only in SQL
  that a later migration could silently drop. Rejected.
- **`citext` created by a hand-edited migration without the preview feature.** Pros: no preview flag; also
  drift-free in the spike. Cons: the schema does not show the dependency, `migrate dev` cannot apply the generated
  migration to its shadow database until someone edits it by hand. Rejected in favour of the declarative variant;
  it remains the fallback if the preview feature is ever removed.
- **Text column with a `CHECK` constraint for roles.** Pros: easy to extend without `ALTER TYPE`. Cons: Prisma does
  not model check constraints, so the client type would be `string`. Rejected.
- **`@nestjs/terminus` for `/ready`.** Pros: first-party health-check module with a Prisma indicator. Cons: one
  check does not justify it, its error body (`{ status, info, error, details }`) does not match the API's single error
  format and would need mapping. Revisit when Redis adds a second dependency check.
- **Integration tests in `pnpm test`, or a sixth `test:int` script.** Pros: clearer naming. Cons: `pnpm test` would
  need a database, or CI, `pnpm check` and `scripts/check.cmd` would need another step. Rejected: unit tests stay
  database-free, everything that needs PostgreSQL runs in `pnpm test:e2e`.

## Consequences

- Every new model goes through `schema.prisma` → `prisma migrate dev --name <slug>` → reviewed `migration.sql`;
  CI fails when the schema and the migrations disagree.
- Code imports the client from `src/generated/prisma/client.js` (relative path), never from `@prisma/client`.
- Raw SQL errors from the adapter arrive as Prisma `P2010` with the SQLSTATE in
  `meta.driverAdapterError.cause.originalCode`; tests that check database constraints with raw SQL read the SQLSTATE
  from there.
- `pnpm install` prints that build scripts of `@prisma/engines` were ignored unless they are allowed in
  `pnpm-workspace.yaml`; the Prisma CLI then downloads the schema engine on first use. CRM-004 allows them
  explicitly (`onlyBuiltDependencies`) so the engine is fetched at install time.
- Prisma 7 CLI refuses destructive commands (`migrate reset`) when it detects an AI agent unless the user gives
  explicit consent. Agent workflows therefore never depend on `migrate reset`: tests clean their own data, and the
  test database is migrated with `migrate deploy`.
- Do not run `prisma init` in this repository: besides scaffolding it installs Prisma agent skills into `.claude/`,
  `.agents/` and `.windsurf/`. Files are created by hand as described in the design.
