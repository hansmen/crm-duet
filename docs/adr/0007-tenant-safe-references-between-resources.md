# ADR 0007: Tenant-safe references between workspace resources

- Status: accepted
- Date: 2026-12-14
- Decided by the solution architect (CRM-036, contacts → companies, the first reference between two soft-deletable
  resources). Not escalated to the project owner: the alternatives below are not equivalent (see their cons, backed by
  the spikes in `docs/work/CRM-036-contacts/design.md`). Template for deals, tasks and activities (CRM-037..039).
- Extends [ADR 0006](0006-soft-delete-pattern.md) (points 6 and 7).

## Context

A contact may belong to one company of the **same** workspace; deals, tasks and activities (CRM-037..039) will
reference contacts and companies the same way. Requirements (CRM-036 spec, BR3, BR8, BR13, T5):

- a reference to a company of another workspace must be impossible (tenant isolation), also for a user who is a member
  of both workspaces;
- a new reference to a deleted, unknown or foreign target is a 404 of the target, nothing is written;
- soft-deleting the target does not touch referencing rows; while the target is deleted the reference reads as `null`
  (the stored id is kept) and becomes visible again after restore;
- responses embed `{ id, name }` of the target without N+1 queries and without leaking a deleted target;
- some fields are unique among **active** rows only (contact email), and a violation is a 409 decided by the database,
  not by a read-then-write.

Constraints: Prisma 7.10 with `@prisma/adapter-pg` (ADR 0002); no interactive transactions, and as few transactional
code paths as possible (CRM-027: adapter-pg returns a transaction's client to the pool after `query_timeout`); every
query on a soft-deletable model is built from `scoped()` (ADR 0006).

Spike (PostgreSQL 16.15, Prisma 7.10.1, scratch database):

- A composite relation `fields: [workspaceId, companyId], references: [workspaceId, id]` is valid in Prisma when the
  target has `@@unique([workspaceId, id])`; the shared `workspaceId` also backs the `workspace` relation. Inserting or
  updating a contact with a company of another workspace fails with `P2003`. `companyId: null` is accepted (MATCH
  SIMPLE). With `ON DELETE NO ACTION` deleting the workspace still cascades through both tables in one statement;
  Prisma's default for an optional relation (`SetNull`) would null `workspace_id` as well.
- A relation `select` on `findMany` costs one extra batched query (`WHERE id IN (...)`), no transaction. The same
  relation `select` on `create` or `updateManyAndReturn` makes Prisma run an implicit transaction
  (`INSERT/UPDATE` + `SELECT` + `COMMIT`), i.e. the adapter's transactional path. A to-one relation cannot be filtered,
  so a deleted target comes back with its data.
- A relation filter in `where` (`company: { is: { workspaceId, deletedAt: null } }`) compiles to one statement with a
  join.
- With the `partialIndexes` preview feature, `@@unique([workspaceId, email], where: { deletedAt: null }, map: ...)`
  produces `CREATE UNIQUE INDEX ... WHERE ("deleted_at" IS NULL)`, `prisma migrate diff` sees it and also sees the loss
  of the predicate. A violation through adapter-pg is `P2002` with
  `meta.driverAdapterError.cause.constraint.index = <index name>` (no `meta.target`), for `create` and
  `updateManyAndReturn` alike. Prisma also generates a `workspaceId_email` unique input **without** the predicate.

## Decision

1. **Composite foreign key.** A reference from a workspace resource to another one is
   `(workspace_id, <target>_id) REFERENCES <targets>(workspace_id, id) ON DELETE NO ACTION ON UPDATE NO ACTION`; the
   target declares `@@unique([workspaceId, id])`. Cross-workspace references are impossible at the database level.
   `NO ACTION`: targets are never hard-deleted individually (soft delete, ADR 0006); a future hard delete of a
   referenced row is refused until a purge ADR says otherwise; workspace deletion cascades through both tables.
2. **Active-target check before the write, no lock and no transaction.** The service reads
   `findFirst({ where: { ...scoped(ws), id }, select: { id: true } })` on the target; `null` → 404 of the target; then
   it performs its single write statement. A concurrent soft delete or restore of the target between the two
   statements is harmless: the row still exists, so the foreign key holds, and the outcome equals "written just before
   the target was deleted" (the read shows `null` afterwards). When the request also addresses the referencing record
   by id (PATCH), its own 404 must win: on the target-404 path only, the service checks whether the record exists and
   answers with the record's 404 if it does not.
3. **Reading a to-one reference: a batched, scoped lookup.** Writes and reads select the referencing rows flat (no
   relation `select`/`include`); the service then loads the targets of the whole page with one
   `findMany({ where: { ...scoped(ws), id: { in: distinctIds } }, select: { id, name } })` (no query when there are no
   ids) and maps them in. Deleted targets are never loaded, every call goes through `scoped()` and is visible to the
   unit guard (`guardedPrisma`/`expectScopedCalls`). A filter "references an active target" uses the relation filter in
   `where` (`<target>: { is: scoped(ws) }`).
4. **Uniqueness among active rows** is a partial unique index declared in the Prisma schema with the `partialIndexes`
   preview feature and an explicit `map` name. The service maps `P2002` to 409 **only** when the violated index is that
   name (`isUniqueViolation(err, index)` in `src/common/prisma-errors.ts`); any other database error propagates (500).
   No `SELECT` before the write. The generated unique input of a partial index (e.g. `workspaceId_email`) must not be
   used (`findUnique`, `upsert`, `connect`): it ignores the predicate. This is already a review blocker by ADR 0006
   point 2 and is enforced by `expectScopedCalls`.

## Alternatives

### A. Composite FK + pre-check + batched scoped lookup (accepted)

- Pros: tenant invariant enforced by PostgreSQL; plain Prisma calls, no raw SQL, no transactional path; deleted targets
  never leave the database; every query visible to the guard test.
- Cons: one extra unique index per target table; one extra query per response (and on writes with a reference); the
  pre-check is not in the same statement as the write (harmless, point 2).

### B. Simple FK `<target>_id → targets(id)` and the service check only

- Pros: no extra unique index, simpler Prisma relation.
- Cons: "same workspace" rests on every service remembering `scoped()` in the check; one forgotten scope links tenants
  silently. Rejected: tenant invariants belong in the database when it is this cheap.

### C. One conditional statement (`INSERT ... SELECT ... WHERE EXISTS (active target)`, `$queryRaw`)

- Pros: the activity check and the write share one snapshot.
- Cons: the outcome set is the same as A (a delete committed after the snapshot still yields a reference to a deleted
  target); loses Prisma typing, needs a hand-built dynamic `SET` for partial updates, bypasses the delegate guard.

### D. Lock the target (`FOR KEY SHARE` / advisory lock) in a batch transaction

- Cons: same outcome set as A, adds the adapter's transactional path (CRM-027) and lock ordering to maintain.

### E. Relation `select`/`include` of the target, nulling deleted ones in the mapper

- Pros: no hand-written lookup.
- Cons: implicit transaction on writes (CRM-027); loads deleted targets' data into the application; the nested read is
  invisible to the guard test. Rejected.

### F. Partial unique index as hand-written SQL in the migration

- Cons: `db:drift` would report it as an unknown index (or miss a lost predicate); the preview feature works (spike).

## Consequences

- CRM-036 enables the `partialIndexes` preview feature and adds `src/common/prisma-errors.ts`; CRM-037..039 reuse the
  composite FK, the pre-check and the batched lookup for their references.
- The meta shape of `P2002` under adapter-pg is a Prisma internal: a Prisma upgrade must re-run the 409 tests.
- A record may reference a deleted target indefinitely (shown as `null`); clients unlink with `<ref>Id: null`.
- Hard delete/purge of targets (future ADR) must decide what happens to referencing rows; `NO ACTION` makes that
  decision explicit instead of silent.
