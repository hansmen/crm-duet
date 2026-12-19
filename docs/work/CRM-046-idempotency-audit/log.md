## 2026-12-19 — @solution-architect — DONE
- Wrote `design.md` (spec + design, AC1–AC30) and `docs/adr/0014-idempotency-keys-and-audit-log.md` (accepted).
- Key decisions: `idempotency_keys` in PostgreSQL, claim with lease, `crm_idempotency_commit` appended to the business batch (atomic), snapshot after commit with current-view fallback; audit via generic row trigger `crm_audit_row` with per-table column whitelist, actor via `set_config('crm.actor_id', …, true)` (fail-open), append-only, retention 365 d; cleanup jobs on the `maintenance` queue.
- Out of scope: outbox, auth-event audit, attachment upload idempotency, non-create routes.
- Next: spike (task 1 of §7) before the migration.
