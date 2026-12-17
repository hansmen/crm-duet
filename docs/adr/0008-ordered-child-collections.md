# ADR 0008: Ordered child collections — dense positions, a deferrable unique constraint and serialized gated writes

- Status: accepted
- Date: 2026-12-14
- Decided by the solution architect (CRM-037, pipeline stages — the first resource with ordered children and
  multi-row writes). Not escalated to the project owner: the alternatives below are not equivalent (see the spikes
  P1–P8 in `docs/work/CRM-037-deals-pipelines/design.md`).
- Builds on [ADR 0006](0006-soft-delete-pattern.md) (soft delete) and [ADR 0007](0007-tenant-safe-references-between-resources.md)
  (composite FK). Template for any future ordered collection (e.g. checklist items).

## Context

A pipeline has 1..20 active stages in a client-defined order. The spec requires dense positions `0..n-1` among active
stages after every operation (create at the end or at a position with a shift, soft delete with compaction, restore at
the end, reorder by a full list), a per-parent limit, case-insensitive unique names among active children, and
deterministic results under concurrency (no duplicates, holes, mixed orders or 500s).

Constraints: no interactive transactions (CRM-027: adapter-pg returns a transaction's client to the pool after
`query_timeout`); multi-row changes must be one SQL statement or a batch transaction without application code between
statements (CRM-006, CRM-032); `db:drift` must stay clean.

Spike results (PostgreSQL 16.15, Prisma 7.10.1):

- A unique index on `(workspace_id, pipeline_id, position)` — partial or not — is checked **row by row**: reversing the
  order or shifting `position + 1` in one `UPDATE` fails with `23505`. A partial unique index cannot be deferrable, and
  a `UNIQUE` constraint cannot have a `WHERE`.
- A non-partial `UNIQUE (...) DEFERRABLE INITIALLY IMMEDIATE` constraint is checked **at the end of each statement**:
  any permutation, and "shift + insert" in one CTE, succeed; a statement that leaves a duplicate still fails. With
  `position = NULL` for deleted rows, NULLs never collide. `prisma migrate diff` sees the constraint as the schema's
  `@@unique` (no drift) but does **not** see the loss of `DEFERRABLE`, a `CHECK` or a column collation.
- Without serialization, parallel appends collide (`23505`), parallel reorders deadlock, and a `count < limit` gate in
  one statement leaks (the statement snapshot precedes a concurrent commit). With `pg_advisory_xact_lock` on the parent
  as the first statement of a READ COMMITTED batch, the second statement sees every earlier commit: exact limits,
  dense positions, reorder results are exactly one of the requested orders, zero errors.
- `$queryRaw` unique violations surface as `P2010` with the same `meta.driverAdapterError.cause` as `P2002`.

## Decision

1. **Storage.** `position integer NULL`: active child ⇔ `position IS NOT NULL`, enforced by
   `CHECK ((deleted_at IS NULL) = (position IS NOT NULL) AND position >= 0)`. A deleted child has no position (the API
   shows `null`); restore appends it at the end.
2. **Uniqueness of positions** is a non-partial `UNIQUE (workspace_id, parent_id, position) DEFERRABLE INITIALLY
   IMMEDIATE` constraint, declared in the Prisma schema as `@@unique([...], map: "<name>")` and edited by hand in the
   migration (`ALTER TABLE ... ADD CONSTRAINT ... DEFERRABLE INITIALLY IMMEDIATE` instead of `CREATE UNIQUE INDEX`).
   Density (no holes) is maintained by the write statements and verified by integration tests; the database guarantees
   no duplicates and no active row without a position. The schema integration test asserts `condeferrable`, the
   `CHECK` definition and the collation, because `db:drift` cannot.
3. **Every write to the collection is serialized per parent**: a batch
   `$transaction([advisoryLock(parent), gatedStatement], { isolationLevel: ReadCommitted })`. The lock key space is
   registered in `src/common/advisory-locks.ts` with a global lock order (`workspaceMembers` → `ownedWorkspaces` →
   `workspacePipelines` → `pipelineStages`, at most one key per space). Writes that change the set of active parents
   (create, rename, restore of a pipeline) take the workspace-level key the same way. Readers take no lock.
4. **One gated statement per operation.** A CTE computes a *facts* row (`parentFound`, `childFound`, `underLimit`,
   `nameFree`, `ok`, …) from a fresh snapshot, performs the multi-row change only when all facts hold (insert + shift,
   update with compaction via `CASE`, `UPDATE ... FROM unnest($ids) WITH ORDINALITY` for reorder) and returns the facts
   together with the affected rows as JSON. The service maps facts to errors in a fixed order (404 parent → 404 child →
   409 limit → 409 name / 400 list mismatch) — no second round trip, no read-then-write. The parent's activity is part
   of the same statement (unlike ADR 0007 point 2) because the statement changes positions and counts.
5. **Reorder takes the full list** of active child ids; any mismatch (missing, extra, duplicate, foreign, deleted,
   unknown, stale) is one 400 that reveals nothing about which id was wrong; the client reloads and retries.
   Position shifts and reorder do not bump `updated_at` of the shifted rows.
6. **Raw SQL** lives in one module of pure `Prisma.sql` builders (all values parameters, `workspace_id` on every table
   reference, explicit `deleted_at` state), unit-tested for parameters and covered by integration tests. Unique
   violations of raw statements (`P2010`) are mapped like `P2002` by `isUniqueViolation`; with point 3 they only happen
   on a serialization bug.

## Alternatives

### A. Deferrable unique constraint + per-parent advisory lock + gated CTE (accepted)
- Pros: the database rejects duplicate positions; any reorder or insert-with-shift is one statement; exact limits and
  deterministic outcomes under concurrency; no interactive transaction.
- Cons: hand-edited migration lines invisible to `db:drift` (covered by a schema test); a batch transaction per write
  (the CRM-006 class of the adapter's transactional path); raw SQL outside Prisma typing.

### B. Partial unique index `WHERE deleted_at IS NULL` + two statements (move to negative positions, then to final)
- Cons: double writes, no `position >= 0` check, the second statement must re-derive whether the first one passed its
  gate; still needs the lock for limits. Rejected.

### C. No unique index on positions, lock only
- Pros: simplest migration. Cons: the "no duplicate positions" invariant rests on code discipline only. Rejected:
  the deferrable constraint costs one hand-written line.

### D. Partial deferrable exclusion constraint (`EXCLUDE USING btree (... WITH =) WHERE (deleted_at IS NULL) DEFERRABLE`)
- Cons: Prisma cannot describe it; `db:drift` asks to create the schema's unique index instead. Rejected.

### E. Sparse or fractional positions (gaps, `numeric` midpoints)
- Cons: contradicts the dense `0..n-1` contract; limits and names still need serialization. Rejected.

### F. `SELECT ... FOR UPDATE` of the parent row instead of an advisory lock
- Cons: also blocks unrelated writes to the parent (rename, delete) and gives no advantage. Rejected.

## Consequences

- CRM-037 adds the key spaces `workspacePipelines` (6037) and `pipelineStages` (6137). The `workspacePipelines` key is
  `hashtext(workspaceId)`; the `pipelineStages` key is `hashtext(workspaceId || ':' || pipelineId)`.
- CRM-040 (S0, closes security minor 2a of CRM-037) computes the `pipelineStages` key **in SQL from a row of the caller's
  own workspace**: `hashtext(ws || ':' || (SELECT id FROM pipelines WHERE workspace_id = ws AND id = $id))` (or
  `pipeline_id` of a stage / a deal). An unknown or foreign id gives NULL, the strict lock function takes no lock, and the
  statement that follows answers 404, so a member of another workspace can neither queue behind nor hold up the writers of
  a pipeline it does not own, and there is no hash-collision window left that depends on a client-chosen id.
- CRM-040 (deals) takes the `pipelineStages` key in **shared** mode (`pg_advisory_xact_lock_shared`) for deal writes
  that target a stage, so that stage/pipeline deletion (exclusive) and its "no active deals" fact are atomic with
  respect to them; the delete statements only gain one fact.
- Any new ordered collection follows points 1–6 and gets its own key space after the existing ones in the lock order.
- A Prisma upgrade must re-run the schema test (deferrable/check/collation) and the 409 tests (error meta shape).
