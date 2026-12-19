# CRM API — behaviour for external clients (exit check of M9)

Contract file: [`openapi.json`](./openapi.json) (generated from the code, also served at `/docs-json`, UI at `/docs`).
Every row below cites the test that pins it: `file` — "test title" (paths relative to `apps/api/`). A row marked **planned** describes a
behaviour of a ticket that is not merged yet; its tests are added by that ticket.

## 1. Versioning and the additive rule

| Rule | Test |
|---|---|
| Every business route is under `/v1`; `/health` and `/ready` are version-neutral and `/v1/health`, `/v1/ready` do not exist | `test/app.e2e-spec.ts` — "AC4.8 /ready is version-neutral; /v1/ready and /v1/health do not exist" |
| `docs/api/openapi.json` is committed and must equal what the code generates; a PR that changes the API regenerates it (`pnpm openapi:export`) | `src/openapi/openapi-document.spec.ts` — "docs/api/openapi.json is up to date…"; CI step "OpenAPI file is up to date" |
| Within `/v1` only **additive** changes: new paths, operations, optional parameters, optional request properties, response properties, enum values, response statuses | `src/openapi/openapi-compat.spec.ts` — "additive changes are allowed…" |
| Not allowed in `/v1` (needs `/v2`): removing a path/operation/parameter/response status/property, a new required parameter/body/request property, narrowing a request enum, changing a type, a response property that is no longer always present | `src/openapi/openapi-compat.spec.ts` — "rejects %s" (13 cases), "a new required request body…"; CI step "OpenAPI /v1 changes are additive" (pull requests, against the base branch file) |
| **What the checker does not see:** response constraints (`maxLength`, `pattern`…), content types other than `application/json` (e.g. attachment download headers), `description`/`example` text, `securitySchemes`, and semantic changes behind an unchanged schema. It does check: `nullable` both ways, `anyOf`/`oneOf`/`allOf` by branch index, and tighter request constraints (`min/max` bounds, `pattern`, `format`, `additionalProperties: false`) | `src/openapi/openapi-compat.spec.ts` — "nullable, composition and request constraints" |
| Clients must ignore unknown response properties **and unknown enum values**; unknown query keys are ignored by the server | `test/companies.e2e-spec.ts` — "AC4.21 AC4.22 unknown query keys are ignored…" |

## 2. Authentication and roles

| Behaviour | Test |
|---|---|
| Session = two HttpOnly cookies (`access_token`, `refresh_token`); no token in bodies. Sign-in returns both cookies | `test/auth-login.e2e-spec.ts` — "AC2.1 signs in: 200, AuthResult, both cookies, then me works" |
| No cookie or any bad access token → the same 401 | `test/workspaces-isolation.e2e-spec.ts` — "AC1.7 AC2.9 AC3.8 AC4.13 no cookie and every kind of bad access token give the same 401…" |
| State-changing requests from a foreign `Origin` are refused (403, no cookie); requests without `Origin` (server-to-server) pass | `test/auth-security.e2e-spec.ts` — "rejects a cross-origin POST /login…", "lets a request without an Origin header through…" |
| The workspace is part of the path (`/v1/workspaces/{workspaceId}/…`); a foreign, unknown or malformed workspace is the same 404 | `test/workspaces-isolation.e2e-spec.ts` — "AC3.4 AC3.5 AC3.6 a foreign, an unknown, a former and a malformed workspace answer identically" |
| Roles `owner > admin > member`; too low → 403 `Insufficient role`; a stranger on an admin route gets 404, never 403 | `test/workspaces-isolation.e2e-spec.ts` — "AC4.3 AC6.1 admin and owner pass, member gets 403", "AC6.4 a stranger on an admin route gets 404, never 403" |
| Order of checks: 401 → 404 → 403 → 400 → business rules | `test/workspaces-isolation.e2e-spec.ts` — "AC4.3 AC5.3 BR7 order of checks…" |
| A role change applies to the next request with the same token (roles are read from the database) | `test/workspaces-isolation.e2e-spec.ts` — "AC4.11 a role change in the database applies to the next request with the same token" |
| Roles per area: any member reads and creates/updates records; **trash and restore: admin+**; **role changes: owner** | `test/companies.e2e-spec.ts` — "AC4.18 AC4.19 AC4.20 the trash: admin and owner only…"; `test/workspace-members.e2e-spec.ts` — "AC2.8 admin and member get 403 on PATCH…" |

## 3. Pagination

| Behaviour | Test |
|---|---|
| Lists: `limit` (1..100, default 20) + `offset`; envelope `{ items, total, limit, offset }` (ADR 0005); an offset past the end is an empty page | `test/companies.e2e-spec.ts` — "AC4.1 AC4.2 envelope, defaults, newest first; empty workspace", "AC4.3 pagination bounds", "AC4.4 AC4.5 windows do not overlap and cover everything; offset past the end" |
| The order is total (ties broken by id): no duplicates or gaps across pages | `test/companies.e2e-spec.ts` — "AC4.6 a total order…" |
| Invalid `limit`/`offset`/`sort`/`order`, repeated parameters → 400 naming the parameter | `test/companies.e2e-spec.ts` — "AC4.8 invalid sort and order, repeated parameters"; `test/workspace-members.e2e-spec.ts` — "AC1.3 ?%s is a 400 naming the field" (it.each) |
| Append-only feeds (activities): cursor pagination, `{ items, nextCursor, limit }`; `nextCursor: null` on the last page; the cursor is opaque, pass it back unchanged (ADR 0010) | `test/activities.e2e-spec.ts` — "AC4.4 limit: default 20; exactly `limit` rows leave nextCursor null…" |
| A malformed or hostile cursor is a 400, never a 500; a cursor is only a position inside the caller's own feed | `test/activities-qa.e2e-spec.ts` — "hostile but well-formed cursors never give a 500…"; `test/activities-isolation.e2e-spec.ts` — "a cursor produced in B is only a position in A…" |
| Search (`/v1/workspaces/{id}/search`): `q` required (2+ characters of a word), tsquery syntax is plain text, `limit`/`offset` as ADR 0005 | `test/search.e2e-spec.ts` — "AC1.1 q is required…", "AC1.2 tsquery syntax in q is just text: no 500", "AC1.4 limit and offset follow ADR 0005" |

## 4. Idempotency (CRM-046, ADR 0014)

An optional `Idempotency-Key` header (printable ASCII, up to 255 characters) on the `POST` that creates companies, contacts, deals, tasks,
pipelines and notes. Attachment upload ignores it. The key is scoped to workspace + user + route; it is stored in PostgreSQL and completed in the
same batch transaction as the business write. `PATCH`/`DELETE` are idempotent by semantics and take no key.

| Behaviour | Test |
|---|---|
| A repeat with the same body returns the stored status and body with `Idempotent-Replayed: true`; JSON key order and whitespace do not matter | `test/idempotency.e2e-spec.ts` — "AC2 %s: the second answer is the first (201, same body, Idempotent-Replayed) and nothing is created twice", "AC2 key order and whitespace of the JSON do not matter" |
| Parallel requests with one key: exactly one runs, the others get 409 or the replay; one resource | same — "AC4 parallel requests with one key and body: exactly one 201 that ran, the rest 409 or replays; one resource" |
| The same key with a different body → 422; a pending key with a live lease → 409 | same — "AC3 %s: 422, nothing created, the stored answer is not shown", "a pending key with a live lease is a 409" |
| A 4xx (validation, unknown target, quota) releases the key | same — "400 validation: the same key then succeeds", "404 unknown stage (a gated create that inserts nothing): not completed, released, the same key then succeeds", "AC2 / AC13 a replay is not subject to the quota, but it counts for the write rate limit; a quota refusal releases the key (AC5)" |
| A replay is not subject to the workspace quota but **counts for the write rate limit** | same — "AC2 / AC13 a replay is not subject to the quota, but it counts for the write rate limit; a quota refusal releases the key (AC5)" |
| The key is printable ASCII, 1–255 characters, one header; anything else → 400; attachment upload ignores it | same — "%s: 400 in the standard format, nothing created", "a repeated header is invalid; an empty one too; 255 characters are fine", "a route that does not support the key (attachment upload) ignores it" |
| Keys of another user, route or workspace are independent; access is checked before any replay | same — "another user, another route and another workspace use the same key independently", "a non-member and a user who lost access get the guard answers, never a stored body" |
| A key expires after `IDEMPOTENCY_TTL_HOURS` (24) and then runs as new | same — "AC7 an expired key runs as new" |
| Crash after the write but before the stored answer: the replay answers with the current view, or 409 if the resource is gone | same — "answers 201 with the current view of the resource; 409 when it is gone" |

Known limitation: a stale pending key whose request body differs answers 422 until it expires (ADR 0014).

## 5. Rate limits (429, `Retry-After`)

429 body is the standard error format (section 6); `Retry-After` is in seconds. Counters are per route and per client IP unless stated.

| Limit | Value | Test |
|---|---|---|
| Login per IP; and per normalized email (case/space-insensitive, across IPs) | 10 / min per IP; 10 / 15 min per email | `test/auth-rate-limit.e2e-spec.ts` — "AC-T1 the 11th login from one IP…", "AC-T2 the email limit holds across IPs…" |
| Register per IP | 10 / hour | same — "AC-T3 the 11th register from one IP within an hour is 429…" |
| Refresh, logout per IP | 30 / min each | same — "AC-T4 the 31st refresh and the 31st logout…" |
| Password reset request: per IP and per email; confirm per IP | 5 / 15 min and 3 / hour; 10 / 15 min | `test/password-reset.e2e-spec.ts` — "AC-Q5 the IP limit: the 6th request…", "AC-Q5 the email limit: the 4th request…", "AC-C9 the 11th confirm from one IP within the window is 429" |
| Workspace writes (`POST/PUT/PATCH/DELETE` under `/v1/workspaces/**`, uploads included) per user; reads are free | `WRITE_RATE_LIMIT` (default 120) per `WRITE_RATE_WINDOW_SECONDS` (60) | `test/write-limits.e2e-spec.ts` — "AC9 the 6th write of a user is a 429…" |
| Parallel uploads: 2 per user → 429; 3 per API instance → 503, both with `Retry-After` (in-process, **not** shared between instances) | 2 / 3 | `test/attachments-slots.e2e-spec.ts` — "a 3rd parallel upload of one user is 429…", "the instance limit: the 4th upload of ANY user is 503…" |
| A spoofed `X-Forwarded-For` does not give a fresh counter unless `TRUST_PROXY` says so | — | `test/auth-rate-limit.e2e-spec.ts` — "AC-T6 with TRUST_PROXY=0 a spoofed X-Forwarded-For…" |
| Email counters are never exposed in headers | — | same — "AC-T5 login exposes only the IP counter headers, never the email counter" |

**Counter storage** (`RATE_LIMIT_STORAGE`): `memory` (default; per instance, counters reset on restart) or `redis` (shared by all instances; keys
`<QUEUE_PREFIX>:ratelimit:*`, timeout `RATE_LIMIT_REDIS_TIMEOUT_MS`). Behaviour of the Redis storage: `test/integration/redis-throttler-storage.int-spec.ts`
(counting, atomicity, sliding window, blocking, expiry) and `test/rate-limit-redis.e2e-spec.ts` — "shared counters" (login and write limits are shared by two instances).
Known gap: the per-email login limit lets an attacker lock a victim out of login for 15 minutes (CRM-031, open).

## 6. Error format

| Behaviour | Test |
|---|---|
| Every error: `{ statusCode, error, message, path, timestamp }`; `error` is the status in upper snake case (`TOO_MANY_REQUESTS`, `SERVICE_UNAVAILABLE`…); unknown routes too | `test/write-limits.e2e-spec.ts` — "AC9 the 6th write…" (`ERROR_KEYS`); `test/app.e2e-spec.ts` — "unknown routes use the common error shape" |
| Validation errors name the field: 400 with `message` per field | `test/companies.e2e-spec.ts` — "AC1.6 missing / mistyped name and a non-JSON body name `name`", "AC1.16 null optionals; AC1.17 several errors at once" |
| Body over 100 KB → 413 | `test/companies.e2e-spec.ts` — "AC1.22 a body over 100 KB is a 413" |
| 500s are generic: no SQL, stack or driver text reaches the client | `src/common/all-exceptions.filter.spec.ts` — "AC3 answers a generic 500 and logs the short line" |
| Responses are `Cache-Control: no-store`, errors included | `test/app.e2e-spec.ts` — "every response carries Cache-Control: no-store (ADR 0004), errors included" |
| Soft-deleted records are 404 for ordinary reads; unknown, malformed and deleted ids give the same 404 | `test/companies.e2e-spec.ts` — "AC2.3 AC2.4 unknown and malformed ids give the same 404" |

## 7. Failure modes

| Failure | What the client sees | Test |
|---|---|---|
| Redis down — **login** | 503 `Rate limiting is temporarily unavailable, try again later`, no cookies, no password check (**fail-closed**: the limit is what stops password guessing). Existing sessions keep working | `test/rate-limit-redis.e2e-spec.ts` — "login fails CLOSED…" |
| Redis down — **password reset** request/confirm | 503 (rate limit fail-closed; request additionally needs the queue). Validation errors (400) still win; no token row, no mail | `test/rate-limit-redis.e2e-spec.ts` — "password reset request and confirm fail CLOSED with 503"; `test/password-reset-qa.e2e-spec.ts` — "AC-Q6 503 leaves no token row and no mail…"; `src/auth/password-reset/password-reset.service.spec.ts` — "AC-Q6 answers 503 when the queue is unavailable" |
| Redis down — **workspace writes** | Work, **not limited** (fail-open); one log line per 30 s | `test/rate-limit-redis.e2e-spec.ts` — "write limit fails OPEN…" |
| Redis down — **register** | 503 for a new and a taken email alike (**fail-closed**: without a limit it is an account-enumeration oracle, an unlimited argon2 CPU cost and unlimited account creation); nothing is created | same — "register fails CLOSED…" |
| Redis down — **refresh, logout** | Work (fail-open) | same — "refresh and logout fail OPEN…" |
| Redis hung (accepts, never answers) or unreachable | Answer within `RATE_LIMIT_REDIS_TIMEOUT_MS` (default 250 ms), never a hang | `test/integration/redis-throttler-storage.int-spec.ts` — "an unreachable Redis…", "a Redis that accepts the connection but never answers…"; `test/rate-limit-redis.e2e-spec.ts` — "a request does not hang…" |
| Password reset email is delayed or fails | The API answers 202 (it only enqueues); the worker retries with backoff, failed jobs are dropped after a day | `test/password-reset.e2e-spec.ts` — "AC-J2 a transport that fails once is retried: exactly one mail, 2 attempts, one token row (exit check M8)" |
| Database down | `/ready` 503 (sanitized body, no host or credentials); `/health` stays 200 (it never queries the DB); data routes fail with a generic 500; the API starts without a DB. `/ready` does **not** check Redis or storage | `test/ready.e2e-spec.ts` — "AC4.2 / AC4.3 returns a sanitized 503", "AC4.6 the app starts without a database…", "AC4.7 /health never queries the database", "AC4.4 answers 503 within 3 seconds" |
| Attachment storage (local disk or S3) fails on upload | Generic 500, no row, no object left; on download a stored object whose size differs from the row → 500 without the file headers; S3 errors are reduced to name + status before they leave the driver (no ARN, key or message) | `test/attachments-limits.e2e-spec.ts` — "a failing INSERT -> 500 and the object is deleted; a failing put -> 500 and no row"; `test/attachments-slots.e2e-spec.ts` — "M3: a stored object whose size differs from the row is a 500 without the headers of the file"; `src/storage/s3.driver.spec.ts` — "SDK errors surface as StorageError with the name and HTTP status ONLY…" |
| Upload too large / chunked / over the capacity | 413 / 411 / 409 (`storage is full`), before the body is read where possible | `test/attachments-limits.e2e-spec.ts` — "a file over the limit -> 413…", "the 3rd file -> 409…", "sum + new file over the cap -> 409…"; `test/attachments-slots.e2e-spec.ts` — "a request without Content-Length (chunked) is 411…" |
