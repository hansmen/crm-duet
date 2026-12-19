# CRM-047 — stable OpenAPI, Redis throttler storage, external API contract (M9, slice 3)

Basis: «План M9» in `docs/work/CRM-045-full-text-search/design.md` §9. Size M, economy mode (design + implementation in one agent).

## Decisions

1. **OpenAPI is generated from code, without infrastructure.** `NestFactory.create(AppModule, { preview: true })` scans the module graph and
   instantiates nothing, so no DB, Redis or SMTP connection is opened; placeholder env values satisfy the env schema. Output: sorted keys, 2-space
   indent, trailing newline, no timestamps/build versions → byte-identical between runs. File: `docs/api/openapi.json` (committed).
   `setupApp` and the exporter share `enableApiVersioning` and `createOpenApiDocument`, so the file equals `/docs-json`.
2. **"Additive only" for `/v1`** is a pure function `findBreakingChanges(base, next)` (paths, operations, parameters, request body, response
   statuses/properties, enum narrowing, property type) used by a CLI that CI runs on pull requests against the base branch file. A breaking
   change needs `/v2`; there is no escape hatch.
3. **Redis `ThrottlerStorage`**: one Lua script (atomic across instances, Redis `TIME` as the clock), sliding-window log in a sorted set, plus a
   block key when `blockDuration > 0` — same semantics as the in-memory storage (the auth throttlers get `blockDuration = ttl` by default).
   Keys `<QUEUE_PREFIX>:ratelimit:{<throttler>:<key>}`. `RATE_LIMIT_STORAGE=memory|redis` (default `memory`: tests and single instance),
   `RATE_LIMIT_REDIS_TIMEOUT_MS` (default 250). Client: no offline queue, command + connect timeout, background reconnect → an outage costs ≤ the
   timeout per request, never a hang.
4. **Redis down — per-route policy** (the storage only throws `ThrottlerStorageUnavailableError`):
   - **fail-closed (503)**: `login`, `register`, `password-reset/request`, `password-reset/confirm`. The limit *is* the protection against credential guessing and
     inbox flooding; "no counter" must not mean "no protection". Password reset already answers 503 when Redis (the queue) is down, so closed adds nothing new there.
   - **fail-open + log (≤ 1 line / 30 s / scope)**: workspace writes (`WriteRateLimitGuard`), `refresh`, `logout`. These limits are abuse
     control; refusing every write or every token refresh because a cache is down would turn a Redis outage into a full outage.
   Cost of the choice: during an outage login is unavailable (users with a live session are unaffected: access/refresh work) and writes are unlimited.
   Upload slots (CRM-008) stay in-process (they count open connections of *this* instance, not requests over time).
5. **Not solved here:** victim lock-out by the email limit (CRM-031 remains open for that part).

## Acceptance criteria (→ tests)

| # | AC | Test |
|---|----|------|
| 1 | `docs/api/openapi.json` equals a fresh generation (the PR must regenerate it) | `src/openapi/openapi-document.spec.ts` "is up to date" |
| 2 | Generation is deterministic, needs no DB/Redis, `/v1` paths versioned, `/health` `/ready` neutral | `openapi-document.spec.ts` "is generated without a database…", "sortKeys…" |
| 3 | Removed path/operation/parameter/response/property, new required parameter/body/property, narrowed enum, changed type → breaking | `src/openapi/openapi-compat.spec.ts` |
| 4 | New path/operation/optional parameter/property/enum value/status → allowed | `openapi-compat.spec.ts` "additive changes are allowed" |
| 5 | CI regenerates and fails on diff; on PRs fails on non-additive change | `.github/workflows/ci.yml` steps (checked manually, see log) |
| 6 | Env: `RATE_LIMIT_STORAGE` (memory default / redis), timeout bounds | `src/config/env.schema.spec.ts` "rate limit storage" |
| 7 | Config picks the storage | `src/rate-limit/throttler-storage.factory.spec.ts` |
| 8 | Counts, blocks at limit+1, Retry-After ≥ 1 | `test/integration/redis-throttler-storage.int-spec.ts` "counts hits…" |
| 9 | Atomic: 40 parallel hits, limit 10 → 10 pass | same, "is atomic" |
| 10 | Shared between instances | same, "is shared"; `test/rate-limit-redis.e2e-spec.ts` "shared counters" (login, writes) |
| 11 | Sliding window; separate keys/throttlers; keys expire | same, "sliding window", "keys live under" |
| 12 | `blockDuration` semantics = in-memory | same, "with blockDuration…", "the block lasts…" |
| 13 | Unreachable / hung Redis → `ThrottlerStorageUnavailableError` within timeout, no key in message | same, last two tests |
| 14 | Writes fail open, logged once | `rate-limit-redis.e2e-spec.ts` "write limit fails OPEN" |
| 15 | login / password reset fail closed (503, standard error format, no cookies) | same, "login fails CLOSED", "password reset … fail CLOSED" |
| 16 | register fails closed (no enumeration oracle / argon2 CPU); refresh / logout fail open | same, "register fails CLOSED", "refresh and logout fail OPEN" |
| 17 | No request hangs on a dead Redis | same, "does not hang" |
| 18 | `docs/api/external-api.md`, every row cites a test | review |
