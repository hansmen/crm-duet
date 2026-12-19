# CRM-048 handoff — [@backend-developer] DONE

**What changed:** S0 (audit_events DELETE/TRUNCATE guard, stages update trigger `WHEN`, real status in idempotency snapshot) and observability: JSON/text logger (`LOG_FORMAT`, `LOG_LEVEL`), `X-Request-Id` (ALS) + `requestId` in error bodies, access log (route pattern only), redaction, fatal process handlers, `/ready` = DB + Redis with `{status:'error',checks}`, job failure logs, production env checks. Migration `20261219160000_audit_events_guard_and_stage_trigger_when` (SQL only, no table change). Details: `log.md`.

**Checks:** build ✔, typecheck ✔, lint ✔ (0 errors, 6 warnings in `idempotency.interceptor.spec.ts`), test 1749 passed (78 files), test:e2e 1507 passed + 1 todo (70 files), db:drift clean.

**AC → test:** 1–2 `app-logger.spec`, 3–5 `observability.e2e` + `request-context.spec`, 6 `observability.e2e` + filter spec, 7 `observability.e2e`, 8 `request-context.spec` + `observability.e2e`, 9 `redact.spec`, 10 `observability.e2e`, 11 filter spec + e2e, 12 `process-handlers.spec`, 13 `worker.host.spec`, 14–17 `ready.e2e` + `readiness.service.spec`, 18–19 `env.schema.spec`, 20 `boot-checks.spec`, 21–23 `audit-triggers.int-spec`, 24 `idempotency.interceptor.spec`, 25 this run.

**Deviations:** see `log.md` (503 body shape, `secret` regex, HttpException 5xx not logged, status from route metadata).

**Deferred / for QA & review**
- Reorder p95 before/after (D9b) not measured: perf seed not run.
- Replay can only answer with the route's own status (Nest overrides); no current route differs.
- AC24 has no HTTP-level test with a 200 create route (none exists); unit only.
- Request ID is not copied into the password-reset job payload; jobs log as `job:email:<id>`.
- Local-dir writability check has no test (tests run as root).
- 6 lint warnings in the new interceptor spec.
- `crm` (dev) database still needs `pnpm db:migrate` for the new migration.

Next: @qa-engineer ∥ @code-reviewer

## Deferred minors / nits (from code review + QA, CRM-048)

Fixed in this PR: distinct-secret floor lowered 16 → 10 (random hex secrets no longer rejected); readiness warn line logs Prisma errors via `describeForLog` (QA bug); `errorStack` masked for e-mails.

Deferred (S0 of the next ticket):
- Worker final-failure line is missing for `UnrecoverableError`.
- Double `app.close()` when SIGTERM and a fatal error coincide.
- Idempotency snapshots stored before this change keep status 201.
- No `requestId` on the per-attempt job warn line.
- Aborted requests are not access-logged.
- 6 oxlint warnings in `idempotency.interceptor.spec.ts` (await-thenable, unbound-method).
- ALS request ID is captured by lazily created resources.
- Use Nest's exported `HTTP_CODE_METADATA` instead of the `'__httpCode__'` literal; the bare `secret` placeholder match is deliberate.
