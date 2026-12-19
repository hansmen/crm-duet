# CRM-048 log

## [CRM-048] [@backend-developer] [DONE] — 2026-12-19

Scope: S0 (CRM-046 deferrals) + logging, request IDs, redaction, readiness (DB + Redis), process handlers, env checks (design D1–D9, AC1–25).

**Done**
- S0a migration `20261219160000_audit_events_guard_and_stage_trigger_when`: `BEFORE DELETE` row guard (allowed with `crm.audit_purge='on'` or `pg_trigger_depth()>1`) and `BEFORE TRUNCATE` guard (GUC only) on `audit_events`. `prisma migrate diff` was empty (no table change); SQL is manual. Test `db.ts` reset runs `set_config(.., true)` + TRUNCATE as a batch; new `purgeAuditEvents()` helper; `AuditRetention` deletes through the same batch.
- S0b `crm_audit_stages` split into `_insert` / `_update WHEN (OLD.name,type,deleted_at,pipeline_id) IS DISTINCT FROM (NEW.…)`. Reorder p95 before/after was NOT measured (perf seed not run) — see handoff.
- S0c interceptor stores the status Nest will answer with (`@HttpCode` metadata, else 201 for POST / 200), replay sets the stored status.
- `src/observability/`: request-context (ALS), redact, AppLogger (+factory, format/level), http-middleware (request ID, access log), process-handlers, boot-checks. `main.ts`: `bufferLogs`, `useLogger`, fatal handlers, boot warning. Filter adds `requestId`.
- Readiness: `/ready` = DB + Redis (`QueueService.ping`, shared in-flight probe each, 2 s), 503 body `{status:'error',checks}`.
- Worker: request ID `job:email:<id>` around handlers; final failed attempt logs `error` with name/id/attempts, no payload.
- Env: `LOG_FORMAT`, `LOG_LEVEL`; production checks (placeholders in JWT/reset/SMTP secrets, ≥16 distinct chars for JWT/reset secrets, https CORS). Local storage driver checks W_OK|X_OK at boot.
- Docs: README (readiness, logging, request IDs, audit guard limitation), `.env.example`.

**Checks (apps/api):** build ok; typecheck ok; lint 0 errors (6 warnings, all in the new `idempotency.interceptor.spec.ts`: unbound-method / await-thenable); test 78 files / 1749 passed; test:e2e 70 files / 1507 passed, 1 todo; db:drift no difference.

**Existing tests changed** (not new behaviour): error-body key lists now include `requestId`; "same body/headers" comparisons strip `requestId`/`x-request-id`; `ready.e2e` expects the new 503 body; `readiness.service.spec` rewritten for the non-throwing result; direct `DELETE FROM audit_events` in tests go through `purgeAuditEvents`; trigger-name lists in `audit-triggers.int-spec`; env spec fixtures use high-variety secrets and an https CORS origin.

**Deviations**
- `/ready` 503 no longer uses the standard error envelope (design D7 body); the controller sets the status.
- Placeholder regex uses plain `secret` (design wrote `secret{2,}`, which reads as a typo).
- HttpException 5xx are not logged by the filter (only unexpected errors, as before); the access line carries their status. Changing that would break the "does not log HttpExceptions" contract and flood on /ready outages.
- The stored idempotency status comes from route metadata, not `res.statusCode`: Nest applies the status after interceptors, so `res.statusCode` is still 200 there. Replay can still only answer with the route's own status (all current idempotent routes are 201).
- `createTestApp` now defaults to a quiet logger (`warn/error/fatal`) via new `logger` option.
- Test-app mocks of stdout in `observability.e2e-spec` read JSON lines; AC12 is unit-tested with injected `exit`.

**Environment note:** Postgres/Redis/Mailpit were down after the session restart and were restarted (Redis with `--dir /tmp`).

Next: @qa-engineer ∥ @code-reviewer

## QA

[CRM-048] [@qa-engineer] [CHANGES-REQUESTED] — 2026-12-19

- Added `apps/api/test/observability-qa.e2e-spec.ts`: 15 tests (14 pass, 1 fails on purpose = bug repro). Gaps closed: hostile `X-Request-Id` (128/129 chars, whitespace/tab, CRLF/LF/CR injection via raw socket, percent-encoded CRLF, Cyrillic/emoji/RTL/fullwidth/zero-width, repeated header), header == error-body ID on 400/401/403/404, no `requestId` in success bodies, access-log field whitelist (no query/e-mail/token/cookie/XFF/UA), Prisma error log without values, audit guard (GUC is transaction-local, `off`/empty/`true` do not unlock, workspace cascade with actors), `PUT stages/order` via API writes no audit event while rename does, replay uses the stored `response_status`, `/ready` with DB **and** Redis down (503, sanitized body, `/health` 200).
- Already covered, not duplicated: Redis-only down and DB-only down `/ready` (`ready.e2e-spec.ts`), DELETE/TRUNCATE guard and retention (`audit-triggers.int-spec.ts`).
- Ran: the new file (e2e config) and `test/unit/source-hygiene.spec.ts` (15 green); no other suites.
- **Bug (minor):** `ReadinessService.state()` logs `err.message` verbatim (`apps/api/src/health/readiness.service.ts:82-83`); for a Prisma error that is the full "Invalid `prisma.$queryRaw()` invocation … Can't reach database server at host:port" text, against the CRM-030 rule (class + codes only; D6). No credentials leak in the observed case (asserted), but host/port and query text do. Failing test: "the readiness warning logs no raw Prisma message". Fix: use `describeForLog(err)` for non-timeout errors.
- Next: @backend-developer fix, then the test goes green.
