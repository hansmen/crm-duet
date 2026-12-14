# ADR 0006: Soft delete — `deleted_at` column, explicit scope helper, conditional single-statement writes

- Status: accepted
- Date: 2026-12-14
- Decided by the solution architect (CRM-007, the first soft-deletable resource). Not escalated to the project owner:
  the alternatives below are not equivalent (see their cons); the chosen one is the simplest that keeps every read
  and write path visible and testable. The product rules (who deletes, no purge, trash, restore) come from the CRM-007
  brief and spec, not from this ADR.

## Context

CRM-007 (companies) is the first business resource and the template for contacts, deals, tasks and activities
(CRM-036..039). The brief asks for soft delete: a deleted record disappears from every normal read path, stays in the
database, is listed in a trash (`?deleted=only`, admin+) and can be restored (`POST .../:id/restore`, admin+). No hard
delete or purge in M7.

The risk named by the brief: a single read path that forgets `deleted_at IS NULL` leaks deleted data, and the mistake is
copied into every later resource. The same applies to writes: a `PATCH` racing a `DELETE` must not edit or "resurrect"
a deleted row, two concurrent `DELETE`s must give one 204 and one 404, two concurrent restores one 200 and one 404.

Constraints: Prisma 7.10 with the `pg` driver adapter (ADR 0002), `PrismaService extends PrismaClient` injected
everywhere, `workspaceId` in every `where` (ADR 0001, 0004, skill `tenant-isolation`), no interactive transactions
(project practice since CRM-006/CRM-032: batch transactions or single statements only).

Spike (CRM-007 design, PostgreSQL 16.15, scratch database, Prisma 7.10.1 client generated with a `Company` model):

- `UPDATE ... WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL` issued while another transaction holds the
  row after setting `deleted_at` waits for it and then updates **0 rows** (READ COMMITTED re-checks the condition on
  the new row version). Two concurrent soft deletes: `UPDATE 1` and `UPDATE 0`.
- `updateManyAndReturn` exists in Prisma 7 for PostgreSQL and compiles to one `UPDATE ... RETURNING`.
- A b-tree index `(workspace_id, deleted_at, created_at, id)` is **not** used for `ORDER BY created_at` under
  `deleted_at IS NULL` (an `IS NULL` condition does not make the column constant for the planner; a full sort is
  planned); `(workspace_id, created_at, id)` gives an ordered (backward) index scan with `deleted_at` as a filter.
- Prisma 7.10 supports partial indexes behind the `partialIndexes` preview feature
  (`@@index([...], where: { deletedAt: null })`), and `prisma migrate diff` sees them.

## Decision

1. **Column.** A soft-deletable table has `deleted_at timestamptz(3) NULL` (`deletedAt DateTime? @db.Timestamptz(3)`).
   `NULL` = active. Nothing else marks deletion (no status enum, no archive table). Delete and restore also bump
   `updated_at`.
2. **One scope helper, no implicit filtering.** `src/common/soft-delete.ts` exports
   `scoped(workspaceId, state = 'active')`, returning `{ workspaceId, deletedAt: null }` or
   `{ workspaceId, deletedAt: { not: null } }`. **Every** Prisma call on a soft-deletable model builds its `where` from
   it (`{ ...scoped(ctx.workspaceId), id }`); a bare `{ workspaceId }` or `findUnique` on such a model is a review
   blocker. Trash reads and restore are the only callers with `'deleted'`.
3. **Writes are single conditional statements** whose `where` encodes the state the operation starts from; the number
   of affected rows is the answer:
   - update: `updateManyAndReturn({ where: { ...scoped(ws), id }, data })` → `[]` = 404;
   - soft delete: `updateMany({ where: { ...scoped(ws), id }, data: { deletedAt: now } })` → `count 0` = 404;
   - restore: `updateManyAndReturn({ where: { ...scoped(ws, 'deleted'), id }, data: { deletedAt: null } })` → `[]` = 404.
   No read-then-write, no interactive transaction, no advisory lock (a single row; PostgreSQL row locks plus the
   re-checked `WHERE` give the atomicity). `deletedAt` is never part of an update body (Zod strips it).
4. **One 404 for "not in the required state".** A deleted record is "not found" on get/update/delete; an active one is
   "not found" on restore; same body as an unknown, foreign or malformed id (no 409, nothing that tells states apart).
5. **Trash and restore are part of the resource:** `GET .../<res>?deleted=exclude|only` (default `exclude`, no `all`)
   and `POST .../<res>/:id/restore` (200 with the record). Role rules are per resource (spec); for CRM-007: admin+.
6. **Indexes** lead with `workspace_id`, then the sort key, then `id`: `(workspace_id, <sort>, id)` per whitelisted
   sort key. `deleted_at` is a filter, not an index column, while deleted rows are a minority (spike above).
   Uniqueness "among active records" (contact email, CRM-036) is a **partial unique index** `WHERE deleted_at IS NULL`,
   declared in the Prisma schema with the `partialIndexes` preview feature so that `db:drift` sees it; CRM-036
   verifies `@@unique(..., where:)` in its own spike before relying on it.
7. **Relations to a soft-deleted parent** are kept (no cascade of soft delete); a to-one relation whose target is
   deleted is shown as `null` by the reading service (Prisma cannot filter a to-one `include`), and a new link to a
   deleted target is a 404 of the target (T5).
8. **Workspace deletion** removes rows physically through the `workspace_id` FK `ON DELETE CASCADE`, deleted rows
   included. Hard delete/purge/retention of single records is out of scope until the user decides it (brief).
9. **Guard tests, per resource:**
   - unit: the service runs against a recording fake of its Prisma delegate; for every public method every recorded
     call has `where.workspaceId === ctx.workspaceId` and a `where.deletedAt` key (`null` or `{ not: null }`);
   - e2e: the shared helper `test/support/soft-delete.ts` (`expectDeletedInvisible`) checks a deleted record on every
     read and write path of the resource (get/update/delete → 404, list with default and each sort, with a `q` that
     matches it, `total` excludes it), and that the trash shows it;
   - integration: the three races of point 3 (update vs delete, N deletes, N restores).

## Alternatives

### A. Explicit scope helper + conditional single statements (accepted)

- Pros: every query shows its visibility rule; works the same for `findMany`, `count`, `updateMany`,
  `updateManyAndReturn` and raw SQL; plain `PrismaService` and plain mocks in unit tests; no new dependency or preview
  feature for CRM-007; atomic writes without transactions (spike).
- Cons: relies on discipline — a new call can forget the helper. Mitigated by the review rule, the recording-fake unit
  test and the shared e2e helper; the skill's grep audit adds `scoped(`.

### B. Prisma client extension (`$extends({ query: { $allModels: ... } })`) that injects `deletedAt: null`

- Pros: a forgotten filter is impossible for the operations the extension wraps.
- Cons: `$extends` returns a new client type, so `PrismaService extends PrismaClient` and its DI/mocks change for all
  modules; trash and restore need an escape hatch (detect an explicit `deletedAt` in `where`), i.e. implicit rules with
  exceptions; it does not cover `$queryRaw`/CTEs (used in CRM-032 and likely in deals), nested `include`/`select` of
  relations, or a to-one relation; behaviour is invisible at the call site, so reviews and tests still have to check
  it. More machinery than the problem for five resources.

### C. Database-level hiding: a view per table (`active_companies`) or row-level security

- Pros: hiding enforced by PostgreSQL.
- Cons: Prisma views are a preview feature and read-only (writes still go to the table); RLS needs a per-request
  setting inside a transaction for every query (interactive transactions or `SET LOCAL` batches), a large change to
  the data layer and the tests for a learning project. Rejected for M7; RLS may come back as defence in depth for
  tenancy in its own ADR.

### D. Move deleted rows to an archive table

- Pros: normal tables contain only active rows; no filter to forget.
- Cons: two tables per resource with the same schema; restore is a move (two statements, id and FK preservation);
  foreign keys from children (contacts → company) would point to a row that moved. Rejected.

### E. Hard delete (no trash)

- Contradicts the brief (trash and restore are product requirements). Rejected.

### Index variant: `(workspace_id, deleted_at, <sort>, id)` or a partial index per sort key

- Composite with `deleted_at`: not used for ordering under `IS NULL` (spike), so every list page would sort the whole
  workspace. Rejected.
- Partial `(workspace_id, <sort>, id) WHERE deleted_at IS NULL`: smaller and exact for active lists, but the trash then
  needs a sort, and it needs a preview feature. Not needed while deleted rows are few; revisit with measurements.

## Consequences

- CRM-007 introduces `src/common/soft-delete.ts`, `test/support/soft-delete.ts` and the recording-fake test pattern;
  CRM-036..039 copy them. The `tenant-isolation` skill gets a "soft delete" section (scope helper, audit grep, guard
  tests) after CRM-007 is merged.
- Every list query filters `deleted_at` on top of the `workspace_id` index; with many deleted rows in one workspace the
  filter scans them (acceptable; partial indexes are the known fix).
- A `DELETE` of an already deleted record is a 404, not an idempotent 204; clients that retry must treat 404 after a
  timeout as "probably done".
- Soft-deleted rows keep their data indefinitely until a retention/purge decision (user), which will need its own ADR
  (GDPR erasure must reach the trash too).
- Changing to an extension or RLS later is a new ADR that supersedes this one; the scope helper keeps the change local
  (one function) for the Prisma part.

## Amendments

- 2026-12-14 (CRM-036): point 6 verified by spike — `@@unique([workspaceId, email], where: { deletedAt: null }, map: ...)`
  with the `partialIndexes` preview feature generates the partial unique index and `db:drift` sees it (and a lost
  predicate); violations are `P2002` mapped to 409 by index name. Point 7 refined by
  [ADR 0007](0007-tenant-safe-references-between-resources.md): references use a composite `(workspace_id, <ref>_id)`
  foreign key, and a to-one target is read with a batched `scoped()` lookup instead of a relation `include`.
