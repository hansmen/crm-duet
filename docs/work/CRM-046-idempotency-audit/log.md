## 2026-12-19 — @solution-architect — DONE
- Wrote `design.md` (spec + design, AC1–AC30) and `docs/adr/0014-idempotency-keys-and-audit-log.md` (accepted).
- Key decisions: `idempotency_keys` in PostgreSQL, claim with lease, `crm_idempotency_commit` appended to the business batch (atomic), snapshot after commit with current-view fallback; audit via generic row trigger `crm_audit_row` with per-table column whitelist, actor via `set_config('crm.actor_id', …, true)` (fail-open), append-only, retention 365 d; cleanup jobs on the `maintenance` queue.
- Out of scope: outbox, auth-event audit, attachment upload idempotency, non-create routes.
- Next: spike (task 1 of §7) before the migration.

## [CRM-046] [@backend-developer] [DONE] — 2026-12-19
- **Spike (design §7 task 1): both PASS.** (a) `set_config('crm.actor_id', …, true)` as the first statement of a batch `$transaction` with the pg adapter is visible to the row trigger; the next, non-batch write and the next batch see `NULL` (no leak across pooled connections). (b) after the migration, `prisma migrate diff --from-config-datasource --to-schema … --exit-code` (`pnpm db:drift`) reports "No difference detected": drift ignores triggers and functions.
- **DB:** migration `20261219140000_add_idempotency_and_audit` (diff-generated tables + hand-written `crm_idempotency_commit`, `crm_camel`, `crm_audit_row`, `crm_audit_events_append_only` and row triggers on companies, contacts, deals, tasks, pipelines, stages, activities(note), attachments, memberships, workspaces). `search_vector` and other non-whitelisted columns are never audited.
- **Code:** `src/audit/*` (`auditedTransaction`, `GET /v1/workspaces/:id/audit-events` admin+, retention job), `src/idempotency/*` (interceptor, service, canonical JSON, cleanup job), `src/queue/maintenance-jobs.ts` (registry; the single maintenance worker in `AttachmentPurgeScheduler` dispatches registered jobs), `isIdempotencyLeaseLost`, 5 env vars (+ `.env.example`). All mutating services use `auditedTransaction`; the six create routes accept `Idempotency-Key`; creates generate UUIDs in the app.
- **Tests (final run):** build, typecheck, lint, db:drift clean; unit 1677 (70 files); e2e+int 1356 passed, 1 todo (64 files); `test/audit-triggers.int-spec.ts` 11, `test/idempotency.int-spec.ts` 12, `test/idempotency.e2e-spec.ts` 43, `test/audit.e2e-spec.ts` 13; new unit specs for canonical JSON, `auditedTransaction`, env bounds, scheduler registry, `isIdempotencyLeaseLost`.
- **Deviations:** `deleted`/`restored` events carry all changed whitelisted fields (a superset of "deletedAt only"); `workspaces` has no `created` trigger (a new workspace gets a `member created` event only); `WorkspaceContext` gained `userId`.
- **Environment note:** the shared DBs `crm` / `crm_test` hold stale CRM-045 objects (search_vector, migration row `20261219110000`), and cleaning them was not permitted, so all runs used a scratch DB `crm_wt046_test`. `db:drift` on `crm`/`crm_test` would show that CRM-045 diff until they are recreated.
- **Deferred:** `docs/api/external-api.md` input for CRM-047 (no `docs/api` directory in this tree); interceptor unit spec (covered by e2e); not committed.
- Next: @qa-engineer ∥ @code-reviewer

## QA

## [CRM-046] [@qa-engineer] [DONE] — 2026-12-19
- **Gap analysis:** `idempotency.e2e-spec.ts` / `audit.e2e-spec.ts` already cover AC1-AC9, AC11-AC13, AC16-AC19, AC24-AC27 and AC30. Missing: concurrency across scopes, odd keys, replay after delete, diff minimality, failed mutations, cross-workspace reads, SQL append-only variants, cursor edges.
- **Added (+20 e2e, both new files, all green):** `apps/api/test/idempotency-qa.e2e-spec.ts` (11: parallel same key across user/workspace/route = 1 resource each; parallel different keys; parallel same key with different bodies = 1×201 and the rest 422/409; parallel failing requests release the key; 4xx never holds the key; case-sensitive keys and all printable ASCII symbols; SQL-looking and non-ASCII keys; nested key order / array order; replay after soft delete returns the stored answer; pipeline replay; replay writes no second audit event; workspace scoping vs guards) and `apps/api/test/audit-qa.e2e-spec.ts` (9: update diff only changed fields and no event for no-op PATCH; no event on 400/403/404; actor on every create route; other workspace/foreign-entity filter reads nothing; UPDATE of any column of `audit_events` raises; cursor edges with identical `created_at`, exactly-`limit`, empty log, limit bounds, cross-workspace and tampered cursors).
- **Checks:** only the new files + `test/unit/source-hygiene.spec.ts` (15 passed); new e2e 20/20 passed on `crm_wt046_test`. Evidence not taken (economy mode).
- **Bugs:** none found. **Verdict: PASS.**
- Next: @code-reviewer ∥ @security-reviewer
