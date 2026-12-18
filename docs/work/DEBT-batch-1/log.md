# DEBT-batch-1 log

## [CRM-027,028,030,035] [@backend-developer] [DONE] — 2026-12-18
Done (design: `design.md`, no migration, no new dependency):
- **CRM-030** `all-exceptions.filter.ts`: `describeForLog` — Prisma errors log `name code meta.code originalCode` only (codes must match `^[A-Za-z0-9_]{1,16}$`). Spec `all-exceptions.filter.spec.ts` (6). `auth-register.e2e-spec` AC1.22 adjusted: it expected the DB message "forced failure" in the log; it now expects the short Prisma line and that the message is absent.
- **CRM-027** no wrapper. `test/unit/no-interactive-transaction.spec.ts` (10) scans `src/**`; reason in the `PrismaService` doc comment.
- **CRM-028** `auth/session-cleanup.service.ts` (batched DELETE, 1000 × max 50, retention `SESSION_RETENTION_DAYS`=30, `setInterval` + `unref`, off in `NODE_ENV=test` / `SESSION_CLEANUP_ENABLED=false`). Int-spec `test/integration/session-cleanup.int-spec.ts` (3).
- **CRM-035** `auth/write-rate-limit.guard.ts` (APP_GUARD after AccessTokenGuard in AuthModule; ThrottlerStorage, key = user id; `WRITE_RATE_LIMIT`=120 / `WRITE_RATE_WINDOW_SECONDS`=60); `common/workspace-quota.service.ts` called in the controllers before create/restore of companies, contacts, deals, tasks (`QUOTA_*` 10000/50000/50000/50000, active rows only, 409); contacts `q` limited to 3 name-split points (`MAX_NAME_SPLITS`). `test/write-limits.e2e-spec.ts` (6). New env vars validated in `env.schema.ts` (+ 12 spec cases).
Checks: build OK; typecheck clean; lint clean; `pnpm test` 52 files / 1455 tests; `pnpm test:e2e` 50 files / 1073 passed + 1 todo (1074); `db:drift` no difference.
Risks: quota is check-then-insert (overshoot bounded by in-flight creates × write rate limit); quota check precedes reference validation in the controller, so at the limit a 409 wins over 404/400; in-memory counters are per instance.
Next: @code-reviewer
