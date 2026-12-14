# ADR 0009: Default workspace data — created in the same atomic write as the workspace, backfilled once

- Status: accepted
- Date: 2026-12-14
- Decided by the solution architect (CRM-037, the default "Sales" pipeline). Product decision (a new workspace starts
  with a ready pipeline) by the product manager in `docs/work/CRM-037-deals-pipelines/brief.md`; this ADR fixes the
  mechanism. Spikes P9–P12, P15 in `docs/work/CRM-037-deals-pipelines/design.md`.

## Context

Every workspace must own a default pipeline with six stages from the moment it exists: workspaces created through
`POST /v1/workspaces` (a gated CTE after a per-user advisory lock, CRM-006), personal workspaces created by
registration (one nested Prisma `user.create`, CRM-005), seed workspaces, and workspaces that already exist when the
feature ships. A workspace without its defaults, or defaults without a workspace, must never be observable. No
interactive transactions (CRM-027). The defaults are ordinary data afterwards: they can be renamed, changed or deleted
and are never re-created automatically.

## Decision

1. **One template in code**: `src/pipelines/default-pipeline.ts` exports the template and small helpers (parallel
   arrays for `unnest`, the nested-create input, a seed statement). Every creation path uses it; the migration keeps a
   literal copy, and a test compares the migration's copy and the result of every path with the template.
2. **Created by the same atomic write as the workspace**:
   - `POST /v1/workspaces`: two more CTEs (`INSERT pipelines ... FROM ws`, `INSERT stages ... FROM p CROSS JOIN
     unnest(...) WITH ORDINALITY`) in the existing single statement after the existing lock; no new lock;
   - registration: one more branch of the existing nested `create` (`workspace.create.pipelines.create.stages.create`);
     Prisma fills `workspace_id` of the stages from the composite relation.
   Lazy creation on first read is rejected (writes on reads, races between readers).
3. **Existing workspaces**: one idempotent statement at the end of the migration that creates the tables
   (`INSERT ... SELECT ... WHERE NOT EXISTS (any pipeline row of the workspace)`), between marker comments so that an
   integration test can run exactly that SQL. "Any row", deleted included, means a workspace whose user deleted the
   defaults never gets them back.
4. **Atomicity is tested by fault injection**: a test-only `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` on
   the child table raises for marker rows; the test asserts that users, workspaces, memberships and the default rows
   are all unchanged.

## Alternatives

- **A. Same atomic write + migration backfill (accepted).** Pros: no window without defaults, no new transactional
  paths, one statement per creation path. Cons: the workspace-creation CTE grows; the template exists twice (code and
  migration), guarded by a test.
- **B. A separate statement after the workspace is created** (or a second batch). Cons: a crash between them leaves a
  workspace without defaults; a batch would need the generated workspace id across statements. Rejected.
- **C. A database trigger `AFTER INSERT ON workspaces`.** Pros: impossible to forget. Cons: hidden logic invisible to
  Prisma and `db:drift`, the template lives only in SQL, tests and seeds cannot opt out. Rejected.
- **D. A SQL function shared by the app and the migration.** Cons: invisible to `db:drift`, a second language for the
  template, harder to change. Rejected.
- **E. Lazy creation on first read.** Rejected (brief, point 2 above).

## Consequences

- Future workspace defaults (e.g. default tags) follow the same rule: extend the creation statement and the nested
  create, add a backfill block with markers, add the path to the template-equality test.
- Workspace creation and registration tests must assert the defaults and the unchanged limit behaviour.
- Changing the template affects new workspaces only; existing ones keep their data.
