# DEBT-batch-1 — CRM-027, 028, 030, 035 (design, lean mode)

One PR, no migration, no new dependency (`@nestjs/schedule` is absent; Redis/BullMQ come in M8).

## CRM-030 — Prisma errors in logs
`AllExceptionsFilter` logs a Prisma error (name starts with `PrismaClient`) as `Prisma error: <name> code=<code> meta.code=<..> originalCode=<..>` only. No stack, message, args or values (they can carry emails/hashes). Each logged code must match `^[A-Za-z0-9_]{1,16}$`, else it is dropped. Other unknown errors keep the stack log. Response is unchanged (500, generic message).

## CRM-027 — interactive transactions
Decision: no wrapper. The project writes only with batch `$transaction([...])` (one connection, one round trip, nothing to leak on `query_timeout`). The risk of CRM-027 exists only for `$transaction(fn)`, so it is forbidden: a source-scan unit test (`test/unit/no-interactive-transaction.spec.ts`) fails on `$transaction(async`, `$transaction((`, `$transaction(function`, `$transaction(x =>` in `src/**` (not generated). Reason is written in the PrismaService doc comment. Revisit only if a feature truly needs read-then-write (then: advisory lock + batch, ADR 0008).

## CRM-028 — session cleanup
`SessionCleanupService` (AuthModule): `cleanup()` deletes sessions whose `revoked_at` or `expires_at` is older than `now - SESSION_RETENTION_DAYS` (default 30); refresh tokens go with them (FK `ON DELETE CASCADE`). Batches: `DELETE FROM sessions WHERE id IN (SELECT id ... LIMIT n)`, n = 1000, at most 50 batches per run, stops when a batch is short. Timer: `setInterval` in `onApplicationBootstrap`, `unref()`, every `SESSION_CLEANUP_INTERVAL_MINUTES` (default 60, 1..1440), no overlap, errors logged by name only; off when `SESSION_CLEANUP_ENABLED=false` or `NODE_ENV=test`. Active sessions are never touched (both columns must be past the cutoff / revoked past the cutoff). To be replaced by a BullMQ repeatable job in M8.

## CRM-035 — write limits
1. **Rate limit.** `WriteRateLimitGuard` (APP_GUARD registered in AuthModule right after `AccessTokenGuard`, so `req.auth` is set). Applies to POST/PUT/PATCH/DELETE whose path is `/v1/workspaces` or under it; tracker = user id; `ThrottlerStorage` (in-memory, per instance; Redis storage in M8). Default `WRITE_RATE_LIMIT=120` per `WRITE_RATE_WINDOW_SECONDS=60` (1..100000 / 1..3600). 429 is an `HttpException`, so `AllExceptionsFilter` formats it; `Retry-After` is set. Unauthenticated requests are left to `AccessTokenGuard` (401).
2. **Quota.** `WorkspaceQuotaService.assertRoom(workspaceId, resource)`: counts ACTIVE rows (`deleted_at IS NULL`) and throws `409 Conflict` ("Workspace limit reached: at most N companies") when `count >= limit`. Limits by env: `QUOTA_COMPANIES=10000`, `QUOTA_CONTACTS=50000`, `QUOTA_DEALS=50000`, `QUOTA_TASKS=50000` (1..1000000). Called before create (companies, contacts, tasks, deals) and before restore of those. Pipelines already have `MAX_ACTIVE_PIPELINES` (ADR 0008, race-free in SQL): no new quota.
   Race: check-then-insert is not atomic. Accepted: overshoot is at most the number of in-flight creates, bounded by the per-user write rate limit × members; the quota protects storage, not billing. No lock (hot path).
   Soft-deleted rows are not counted (a user can free room); churn is bounded by the rate limit; purge of old trash is out of scope.
3. **Search `q`.** Contacts `q` made `3 + N` ILIKE (N = spaces). Only the first 3 spaces are used as split points (names have 1-2); other resources are 1 ILIKE. No minimum length (existing contract).

## AC
- AC1 Prisma error log has name+code(+meta.code, originalCode) and no message/stack/args. AC2 non-Prisma error still logs stack. AC3 response stays generic 500.
- AC4 source scan flags the 4 interactive forms and passes `$transaction([`. AC5 src has none.
- AC6 cleanup deletes old revoked/expired sessions + their tokens, keeps active and recent ones. AC7 batches (several batches with n=2). AC8 timer disabled in test/when env false; `unref`'d.
- AC9 6th write → 429 in the standard error format with `Retry-After`; reads are not counted; other user not affected. AC10 `/v1/auth/*` unaffected.
- AC11 quota: at the limit POST → 409 with message; after soft delete room is free again; other workspace unaffected. AC12 env defaults/bounds validated.
- AC13 contacts `q` with many spaces builds at most 3+3 conditions.
