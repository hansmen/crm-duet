# CRM-047 handoff — stable OpenAPI, Redis throttler storage, external API contract

## Done
- `docs/api/openapi.json` (41 paths, deterministic, no DB/Redis: Nest `preview` mode); `pnpm openapi:export`; shared `enableApiVersioning`/`createOpenApiDocument` in `setup-app.ts`.
- `src/openapi/openapi-compat.ts` + CLI `check-openapi-compat` ("additive only" for `/v1`); CI steps: regenerate + fail on diff, and on PRs compare with the base-branch file.
- `src/rate-limit/redis-throttler-storage.ts` (one Lua script, sliding window + block key, Redis `TIME`, fail-fast client), `throttler-storage.factory.ts`, `storage-failure.ts` (policy + throttled log).
  `AuthModule` uses `ThrottlerModule.forRootAsync`; `RATE_LIMIT_STORAGE=memory|redis` (default memory), `RATE_LIMIT_REDIS_TIMEOUT_MS` (250).
- **Redis down:** fail-CLOSED 503 for login, password-reset request/confirm; fail-OPEN + log (≤1/30 s/scope) for workspace writes, register, refresh, logout. Upload slots stay in-process.
- `docs/api/external-api.md` (7 sections, every row cites a test; idempotency section marked planned/CRM-046) and `design.md`.

## Checks (once, at the end)
build ✔, typecheck ✔, lint ✔ (0), test 1724 ✔ (73 files), test:e2e 1408 ✔ + 1 todo (65 files), db:drift ✔ no difference.
New tests: `src/openapi/*.spec.ts` 20, `throttler-storage.factory.spec.ts` 2, env spec +9, int `redis-throttler-storage.int-spec.ts` 10, e2e `rate-limit-redis.e2e-spec.ts` 7.

## For the reviewer
- `AuthThrottlerGuard.canActivate` catches only `ThrottlerStorageUnavailableError`; any other error is rethrown.
- Lua: with `blockDuration > 0` the over-limit hit starts a block key and clears the counter (mirrors the in-memory storage, which the auth throttlers use because the throttler defaults `blockDuration = ttl`).
- Storage is created by the module factory (not DI class): shutdown hook `onApplicationShutdown` closes the connection (verified: e2e apps close without hanging).
- Policy trade-off: during a Redis outage login is unavailable for new sign-ins; writes are unlimited. Documented in `external-api.md` §5, §7.

## Deferred / not done
- CRM-031: victim lock-out by the per-email limit is NOT solved (stated in external-api.md).
- The "additive" CI step was verified locally against hand-broken files, not in a real GitHub run (CI is the arbiter).
- `/ready` does not check Redis (unchanged; documented).
- Idempotency rows of external-api.md wait for CRM-046 (ADR 0014 is not in this branch).
- `RATE_LIMIT_STORAGE` defaults to `memory`; production deployments with more than one instance must set `redis` (in `.env.example`).
