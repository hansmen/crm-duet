# CRM-046 handoff (backend-developer → qa-engineer ∥ code-reviewer)

Implemented per `design.md` (AC1–AC30) and ADR 0014. Not committed (working tree on `feature/CRM-046-idempotency-audit`).

Where to look
- Migration: `apps/api/prisma/migrations/20261219140000_add_idempotency_and_audit/migration.sql` (functions, triggers, whitelists).
- Audit: `apps/api/src/audit/`; Idempotency: `apps/api/src/idempotency/`; maintenance registry: `apps/api/src/queue/maintenance-jobs.ts`.
- Tests: `test/audit-triggers.int-spec.ts`, `test/idempotency.int-spec.ts`, `test/idempotency.e2e-spec.ts`, `test/audit.e2e-spec.ts`; helper `test/support/audit-fake.ts` for unit specs.

Review focus
- The actor statement must stay the FIRST statement of every audited batch; the idempotency commit LAST.
- Whitelists in the migration vs. design §5 (no `search_vector`, no `position`).
- `deleted`/`restored` events include all changed whitelisted fields (superset of the design).
- Lease loss → SQLSTATE `CR409` → batch rollback → 409.

Run DB tests against a DB whose name ends in `_test`; the shared `crm`/`crm_test` contain stale CRM-045 objects (see log.md).

## Orchestrator: merge with main (CRM-045)
- After merging `main` (full-text search), `audit-triggers.int-spec` AC20 dropped the now-real `contacts.search_vector` column in `afterAll`, which broke every later suite. The test no longer adds or drops the column; it uses the real one. Full suite after the merge: unit 1707, e2e 1471 + 1 todo, drift clean.
- Local DBs `crm` and `crm_test`: the CRM-045 migration row was renamed from `20261219110000_…` to `20261219130000_…` (metadata only, no data touched), then `migrate deploy`; drift clean on both.

## Review (PR #23, APPROVED) — deferred to the next ticket's S0
- minor [security]: `audit_events` is append-only for UPDATE only; add `BEFORE DELETE` (allow only rows past `AUDIT_RETENTION_DAYS`) and `BEFORE TRUNCATE` guards.
- minor (perf): +3–4 round trips per audited write; `crm_audit_row` builds `to_jsonb` of the whole row (incl. `search_vector`) and fires on every stage reorder — add a `WHEN` clause on `crm_audit_stages` UPDATE and measure p95 on the perf seed.
- minor: the stored snapshot hard-codes status 201; store `res.statusCode` and replay it.
- nits: `__proto__` dropped by canonical JSON (Zod strips unknown keys); a stale pending key with another hash answers 422 for the whole TTL (AC9, document in external-api.md); `CR409` detection depends on the adapter error shape (covered by AC10); design §5 file names differ from code.
