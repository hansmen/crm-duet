# ADR 0003: Authentication sessions — cookie transport, token model, CSRF, password hashing and rate limiting

- Status: accepted (Option A)
- Date: 2026-12-13
- Decided by the project owner on 2026-12-13 (Option A over Option B; Option C rejected).

## Context

CRM-005 (register / login / me) and CRM-023 (refresh / logout / rate limit) implement roadmap milestone 5
("Implement authentication"). The roadmap asks for: registration, login, password hashing, logout and refresh;
"store only hashes of reset/refresh secrets"; secure cookie settings and rate limits; and an exit check with automated
tests for valid and invalid authentication, **expired/reused credentials** and **session revocation**. Milestone 6
(CRM-006) then resolves the active workspace "from authenticated context, not from an untrusted client claim alone".

What already exists and constrains the decision:

- ADR 0001 chose **cookie-JWT** for authentication.
- `.env.example` and `src/config/env.schema.ts` already define and validate `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`
  (each ≥ 32 characters, placeholders refused in production), `JWT_ACCESS_TTL=15m`, `JWT_REFRESH_TTL=30d`.
  CI passes the two secrets to `test:e2e`.
- `src/setup-app.ts`: `helmet`, `cookie-parser`, CORS allow-list from `CORS_ORIGIN` with `credentials: true`, URI
  versioning, global Zod pipe, `AllExceptionsFilter`, Swagger with `addCookieAuth('access_token')`.
- `prisma/schema.prisma`: `users` (`email citext unique`, `password_hash` nullable, always null today),
  `workspaces`, `memberships` (role enum). Seeded users have `password_hash = null`; the CRM-004 security review requires
  that such users can never log in and that registering an existing email never sets or changes a password.
- The API is the product; frontend is out of scope (ADR 0001). Clients are Swagger UI (same origin), curl/Postman and,
  later, an optional `apps/web` (Vite, `http://localhost:5173`, i.e. **same-site** with `http://localhost:3000`).
- The project is a learning project: what the learner implements and understands matters, not only the outcome.
- NestJS 12.6.3 is installed. The agents' environment cannot reach `docs.nestjs.com`; package facts below come from the
  npm registry (`pnpm view`, 2026-12-13), the packages' type declarations and a local spike.

Registry and spike findings (2026-12-13):

| Package | Version | Notes |
| --- | --- | --- |
| `@nestjs/jwt` | 12.0.5 | peer `@nestjs/common ^8 … ^12`; wraps `jsonwebtoken` 9.0.3 |
| `@nestjs/throttler` | 6.8.0 (`latest`) | peer `@nestjs/common`/`@nestjs/core` `… ^11 \|\| ^12`; engines `^22.12 \|\| >=24` |
| `@nestjs/authentication` | 1.0.0 (published 2026-12-04) | **exists**, first-party, ESM, no third-party deps, peer `@nestjs/* ^12`. Global deny-by-default guard with `@Public()`; `SessionCookieProvider` + `SignInService` (server-side sessions in a cookie, rotation, idle/absolute TTL, login-CSRF and session-fixation defences); `TokenService` (JWT access + opaque, hashed, single-use refresh tokens in families with reuse detection) aimed at **bearer** clients; `JwtBearerProvider` reads only `Authorization: Bearer`; `PasswordHasher` uses **scrypt** (not argon2); stores are interfaces you implement (Prisma) and check with `authenticationStoreContract()` from `@nestjs/authentication/testing`; in-memory stores are refused in production |
| `@nestjs/passport` | 12.0.2 | not needed (see below) |
| `@node-rs/argon2` | 2.2.2 | N-API prebuilt binaries as per-platform `optionalDependencies` (Linux/macOS/Windows, x64/arm64); **no install script**, so nothing to add to `onlyBuiltDependencies`; default algorithm Argon2id; exports `const enum Algorithm` (do not import it: `isolatedModules: true` forbids ambient const enums — rely on the Argon2id default) |
| `argon2` (node-argon2) | 0.45.3 | install script `node-gyp-build`; pnpm 10 ignores it ("Ignored build scripts: argon2") but bundled prebuilds (linux-x64/arm64, darwin-arm64, win32-x64, …) still load; to silence the warning it would go to `onlyBuiltDependencies`; pulls `cross-env` as a runtime dependency |
| `node:crypto.argon2` | — | not in Node 22 (local Node 22.23.5: `undefined`); `engines.node` is `>=22.12`, so it cannot be used yet |
| NestJS core | 12.6.3 | `app.enableCsrfProtection({ trustedOrigins, exclude })` (Nest ≥ 12.1): Fetch Metadata (`Sec-Fetch-Site`) with `Origin`/`Host` fallback, the algorithm of Go's `net/http.CrossOriginProtection`; `GET/HEAD/OPTIONS` always pass, requests without `Sec-Fetch-Site` and `Origin` (non-browser clients) pass, cross-origin unsafe requests get `403` through the exception filters |

Spike (scratch directory, pnpm 10.28, Node 22.23.5): both argon2 packages installed without enabling build scripts and
hashed/verified Argon2id `m=19456,t=2,p=1` in tens of milliseconds; their PHC strings verify across packages, so the
choice of package is reversible without rehashing.

## Decision

Two parts: the **session model** (Option A, chosen by the project owner) and **cross-cutting decisions**.

### Session model — Option A (accepted)

**Option A — short-lived JWT access token in an httpOnly cookie + opaque refresh token stored only as a hash, rotated on
every use, with reuse detection per token family; logout revokes the family.** Hand-written with `@nestjs/jwt`.

- Login creates a **session** (= refresh-token family) row and the first refresh token, and sets two cookies:
  - `access_token` — HS256 JWT signed with `JWT_ACCESS_SECRET`, lifetime `JWT_ACCESS_TTL` (15 min). Claims: `sub`
    (user id), `sid` (session id), `iat`, `exp`. Verification pins `algorithms: ['HS256']`. No email, workspace or role
    claims. Cookie: `HttpOnly; SameSite=Lax; Path=/; Max-Age` = access TTL; `Secure` when `NODE_ENV=production`.
  - `refresh_token` — 32 random bytes (base64url), not a JWT. Stored as `HMAC-SHA256(JWT_REFRESH_SECRET, token)`
    (keyed hash; the secret acts as a pepper, so the existing variable keeps a meaning). Cookie:
    `HttpOnly; SameSite=Strict; Path=/v1/auth; Max-Age` = remaining session lifetime; `Secure` when
    `NODE_ENV=production`. The narrow path keeps it off every request except refresh and logout.
- Refresh (`POST /v1/auth/refresh`): look up the hash; mark it used with **one conditional write**
  (`UPDATE … SET used_at = now() WHERE id = ? AND used_at IS NULL`); exactly one caller wins. A token that is already
  used ⇒ **reuse** ⇒ revoke the whole session (family) and answer 401. Expired, unknown or revoked ⇒ 401. Success ⇒
  new refresh token in the same family + new access token. The family's absolute lifetime is `JWT_REFRESH_TTL` from
  login; rotation never extends it.
- Logout (`POST /v1/auth/logout`): revoke the session of the presented refresh token (if any), clear both cookies,
  `204`, idempotent. An access token that was already issued stays valid until it expires (≤ 15 min) — see
  Consequences.
- Data (for the design / database engineer, not a final schema): `sessions` (id, user_id, created_at, expires_at,
  revoked_at) and `refresh_tokens` (id, session_id, token_hash unique, created_at, used_at); a refresh token expires
  with its session. Both are user-scoped, like `users`: they carry **no `workspace_id`** (they are not business tables).
- Slicing: CRM-005 issues both cookies at login/register and authenticates `me` from the access cookie; CRM-023 adds
  refresh rotation, reuse detection, logout and the throttler.

Option B (server-side sessions through `@nestjs/authentication`) was the close alternative and is recorded under
Alternatives as rejected by the project owner; Option C is rejected on technical grounds.

### Cross-cutting decisions

1. **CSRF:** `SameSite` cookies (Lax for the credential cookie, Strict for the refresh cookie) **plus**
   `app.enableCsrfProtection({ trustedOrigins })` in `setupApp`, with `trustedOrigins` = the parsed `CORS_ORIGIN` list
   (CORS origins are not trusted implicitly). No double-submit token: Fetch Metadata/Origin checking covers modern
   browsers, including login CSRF, and needs no client cooperation; Swagger UI is same-origin; curl/Postman send no
   `Origin` and pass. Every state-changing route stays non-`GET`. Cross-site deployments (API and app on different
   registrable domains) are not supported by this design and would need a new ADR.
2. **Password hashing:** Argon2id via **`@node-rs/argon2`** 2.2.2, parameters `memoryCost: 19456` (KiB),
   `timeCost: 2`, `parallelism: 1` (OWASP Password Storage Cheat Sheet minimum configuration), stored as the PHC string
   in `users.password_hash`. Behind a small injectable `PasswordHasher` service so unit tests can use cheaper
   parameters; the PHC string records the parameters, so rehash-on-login can be added when they change (not before).
   Unicode-normalize passwords (NFKC) before hashing and cap their length (128 code points, CRM-005 spec BR3) against
   hashing DoS. No `onlyBuiltDependencies` change.
3. **Non-enumerating login:** unknown email, wrong password and `password_hash = null` give the same 401 body; for
   unknown email and null hash the service still verifies against a fixed dummy Argon2id hash so the work is the same.
   Registration never writes a password onto an existing user.
4. **Rate limiting (CRM-023):** **`@nestjs/throttler` ^6.8.0**, applied to auth routes only (login, register, refresh),
   tracked by client IP, and for login additionally by normalized email; `ThrottlerException` (429) goes through
   `AllExceptionsFilter`. In-memory storage for now (single instance); switch to a Redis storage when milestone 8 brings
   Redis. Limits are configured so e2e tests can raise or reset them.
5. **Guarding:** one global authentication guard (`APP_GUARD`), deny by default, with a `@Public()` decorator for
   `/health`, `/ready`, `register`, `login`, `refresh`, `logout`, `/docs`. The guard puts `{ userId, sessionId }` on the
   request; a `@CurrentUser()` param decorator reads it. **No `@nestjs/passport`**: one cookie strategy does not justify
   Passport's indirection.
6. **Workspace context (impact on CRM-006):** credentials identify the **user only**. The active workspace is chosen
   per request by the client (path `/v1/workspaces/:workspaceId/...` or a header — CRM-006 decides) and always checked
   against `memberships` in the database by CRM-006's membership guard. Roles are never cached in tokens or cookies, so
   a role change or removal takes effect on the next request.
7. **Swagger:** the cookie security scheme is `access_token` (already declared in `setupApp`); `me` and later
   protected routes declare it.

## Alternatives

### Option A — JWT access cookie + opaque hashed refresh with rotation and reuse detection (accepted)

- Security: httpOnly cookies are unreadable from JS (XSS cannot steal them, though XSS can still act as the user while
  the page is open); CSRF handled as above. Refresh theft is detected on the next use by either party (family revoked).
  The refresh token is useless from a database dump (keyed hash). Weakness: an access token survives logout and user
  deactivation for up to 15 minutes, unless the guard also checks `sid` against `sessions` (one indexed read per request,
  which would remove most of the stateless benefit).
- Complexity: medium-high. Two cookies, two tables, a conditional-update rotation, a race (two tabs refreshing at once
  look like reuse; the client must refresh single-flight), clock/TTL handling, cookie clearing on 401 from refresh.
- Learning value: high and exactly what roadmap §5 lists — JWT signing/verification and its pitfalls (`alg` pinning,
  expiry), hashed refresh secrets, rotation, reuse detection, revocation semantics of stateless tokens. It is also the
  pattern most often met in job interviews and existing codebases.
- Fit with the repository: matches ADR 0001 ("cookie-JWT"), uses all four `JWT_*` variables as they are,
  `addCookieAuth('access_token')`, `cookie-parser` and `credentials: true` already in `setupApp`. No env or CI changes.
- Impact on CRM-006: neutral; the access token gives `sub` without a database read, but the membership guard reads the
  database anyway, so the per-request saving is small.
- New dependencies: `@nestjs/jwt`, `@node-rs/argon2`, `@nestjs/throttler`.
- Implementation variant considered: `@nestjs/authentication`'s `TokenService` already implements this token model
  (families, compare-and-set reuse detection, hashed opaque refresh). Not chosen for A: it is built for bearer clients
  (we would write a custom cookie provider around `JwtVerifier`), it is nine days old (1.0.0), its documentation is not
  reachable from the agents' environment, and it would hide the parts of milestone 5 the learner is meant to build.

### Option B — server-side sessions (opaque session id cookie, `sessions` table), no JWT — rejected by the project owner

- Security: strongest of the three for a browser API. Logout, "sign out everywhere", password change and user removal
  take effect immediately. Only a hash of the session id is stored. Session fixation and login CSRF are handled by
  `SignInService`; idle (sliding) and absolute timeouts are built in. CSRF strategy identical (the library uses the
  same Fetch Metadata rule as `enableCsrfProtection`). No refresh token to steal; a stolen session cookie is valid until
  idle/absolute expiry or logout (same exposure as A's refresh token, without reuse detection).
- Complexity: lowest. One cookie, one table, one indexed read per request (CRM-006 reads memberships anyway). With
  `@nestjs/authentication` the guard, cookie handling, rotation and timeouts come ready-made; the project writes a Prisma
  `SessionStore` (six methods, verified by the library's contract tests) and the register/login/logout handlers.
  Redis is not needed (sessions in PostgreSQL; Redis only if the read ever becomes a hot spot).
- Learning value: medium. The learner implements the store (conditional writes, expiry) and password handling, and
  learns the server-session model and a first-party auth module, but not JWT, refresh rotation or reuse detection.
  Roadmap §5 "refresh" and "reused credentials" would be reinterpreted as session rotation/expiry.
- Fit with the repository: departs from ADR 0001's "cookie-JWT" (this ADR would supersede that line). `JWT_*` variables
  are replaced by session settings (e.g. `SESSION_TTL`, `SESSION_IDLE_TTL`) in `env.schema.ts`, `.env.example` and CI;
  Swagger's cookie scheme renames to the session cookie (the library defaults to `__Host-sid`). Follows the project rule
  "first-party `@nestjs/*` packages first" (`@nestjs/authentication` is the package `apps/api/AGENTS.md` names for
  sign-in).
- Impact on CRM-006: neutral to slightly positive; a session row could also hold a server-side "current workspace" if
  CRM-006 wants that, without trusting the client.
- Risks: dependence on a 1.0.0 package released on 2026-12-04 whose docs the agents cannot read (only type
  declarations); its in-memory stores refuse to run in production, so the Prisma store is mandatory from day one.
  A hand-written variant of B (no library) is ~a guard plus a table and remains possible.
- New dependencies: `@nestjs/authentication`, `@node-rs/argon2` (or the library's scrypt `PasswordHasher` — then no
  argon2 at all, but the backlog asks for argon2), `@nestjs/throttler`.

### Option C — JWT access + JWT refresh (stateless) with a denylist — rejected

- Revocation requires a denylist of `jti`s, i.e. server state anyway (PostgreSQL or Redis), without the simplicity of B.
- Reuse detection requires tracking every issued refresh `jti` per family — at which point it is Option A with a signed
  token instead of a random one, plus a forgeable-if-leaked secret (`JWT_REFRESH_SECRET`) and larger cookies.
- A stolen refresh JWT is valid for 30 days until someone notices and denylists it. Rejected.

### Other choices considered

- **`argon2` (node-argon2) instead of `@node-rs/argon2`:** equally correct, hashes interoperable. Rejected because pnpm 10
  reports its ignored install script on every install (or it must be added to `onlyBuiltDependencies`) and it carries
  an extra runtime dependency; `@node-rs/argon2` has no install script and prebuilt binaries for every OS in CI and on
  developer machines. Reversible without rehashing.
- **scrypt (`node:crypto`, or `@nestjs/authentication`'s `PasswordHasher`):** no native dependency at all; OWASP's
  second choice. Kept as the fallback if a native binary ever fails on a platform. `node:crypto.argon2` becomes the
  natural choice once `engines.node` is raised to a Node 24 line that has it.
- **Double-submit / synchronizer CSRF tokens:** extra cookie, header and client code for protection that Fetch
  Metadata + `SameSite` already give for the supported (same-site) deployments. Rejected.
- **Access token in `localStorage` / `Authorization` header:** readable by any XSS. Rejected for browsers; bearer
  tokens can be added later for API clients (roadmap §9 plans scoped API keys instead).
- **`@nestjs/passport`:** adds Passport and a strategy layer for a single cookie check. Rejected.

## Consequences

- ADR 0001's "cookie-JWT" stays valid; this ADR specifies it. B would have superseded it, and was not chosen: the
  project owner preferred the JWT/refresh learning path and the existing configuration over B's lower complexity.
- New dependencies (added with `pnpm --filter @crm/api add`, when the slice that needs them starts):
  `@nestjs/jwt`, `@node-rs/argon2` (CRM-005), `@nestjs/throttler` (CRM-023). No `onlyBuiltDependencies` change.
- `setupApp` gains `app.enableCsrfProtection({ trustedOrigins })` (before body parsing, so e2e tests exercise it); e2e
  tests must cover a cross-origin `POST` being rejected and a same-origin / no-`Origin` request passing.
- Auth tables (`sessions`, `refresh_tokens`) are user-scoped and exempt from the `workspace_id` rule; the
  tenant-isolation rule continues to apply to every business table.
- Revocation is "refresh denied immediately, access token expires within `JWT_ACCESS_TTL`"; the exit check
  "session revocation" is tested through refresh being refused after logout and reuse. If immediate revocation becomes
  a requirement, the guard adds a `sid` lookup.
- Browser clients must serialise refresh calls (two parallel refreshes revoke the family by design).
- `env.schema.ts` validates `JWT_*_TTL` as bounded durations instead of free strings (see CRM-005 `design.md`).
- Rate limits are per instance until Redis storage is introduced; documented as a known limitation.
- Registration that reveals an existing email (409, see the CRM-005 brief) remains a known limitation until email
  confirmation (CRM-025).

## Amendment (CRM-023, 2026-12-13)

Decided by the solution architect within the options this ADR already allows; details in
`docs/work/CRM-023-refresh-logout/design.md`.

- **The guard checks `sid` against `sessions` on every protected request** (the path this ADR names for immediate
  revocation). A session is valid only if it exists, belongs to `sub`, is not revoked and has not expired. Cost: one
  primary-key read (about 0.5 ms through Prisma on localhost, spike 2026-12-13); CRM-006 reads `memberships` per request
  anyway. Logout, reuse detection and session eviction now take effect immediately, and a token forged with a leaked
  secret cannot name an arbitrary session. This replaces the consequence "revocation is refresh denied immediately,
  access token expires within `JWT_ACCESS_TTL`".
- **No grace window for concurrent refresh:** the second use of a refresh token, including a parallel one, is reuse and
  revokes the session (as stated above; only hashes are stored, so the successor cannot be re-sent). Rotation uses
  single statements (conditional `UPDATE … WHERE used_at IS NULL`, plain `INSERT`), no interactive transactions.
- **At most 10 active sessions per user;** a new login revokes the oldest active ones beyond the limit.
- **Rate limits** (`@nestjs/throttler` 6.8.0, in-memory, per route): login 10/min per IP and 10/15 min per normalized
  email; register 10/hour per IP; refresh and logout 30/min per IP. The client IP comes from Express `trust proxy`,
  configured by `TRUST_PROXY` (number of trusted proxy hops, default `0`; `true` is not supported because
  `X-Forwarded-For` is client-controlled).
- **Known trade-off of the per-email limit:** every login request counts, successful ones too, and the 15-minute block
  is not extended. Anyone who keeps sending requests for an address (about one per minute) can therefore keep that
  address blocked for new sign-ins; existing sessions keep working. Accepted for now; follow-up CRM-031 (key by email
  plus IP, device cookie or CAPTCHA, shared Redis store). The email key is the address that actually signs in: the
  tracker normalizes (trim, lower case) before checking length, and the schema bounds the raw string at 320
  characters.

## Amendment (CRM-024, 2026-12-18)

Password reset: the token exists only as an HMAC (derived from the request id inside the worker; the database keeps a
second HMAC of it), is single-use, and only the newest request of a user is valid; TTL 30 minutes. Confirming it changes
the password and revokes every active session of the user in one SQL statement, and the user signs in again. The
`request` endpoint does not enumerate accounts: its response and HTTP path are the same for every email, all lookups
happen in the background job (ADR 0011). Rate limits: request 5 per 15 minutes per IP and 3 per hour per normalized
email; confirm 10 per 15 minutes per IP. Details: `docs/work/CRM-024-password-reset/design.md`.
