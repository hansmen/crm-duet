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
