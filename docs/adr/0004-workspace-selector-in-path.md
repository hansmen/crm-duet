# ADR 0004: Workspace selector — path segment `/v1/workspaces/:workspaceId/...`

- Status: accepted
- Date: 2026-12-13
- Decided by the solution architect (CRM-006). Not escalated to the project owner: one option is clearly better on
  every criterion that matters for this project (see Alternatives); the other is a matter of URL length only.

## Context

ADR 0001 chose shared tables with `workspace_id`; ADR 0003 (point 6) fixed that credentials identify the **user only**
and that the client chooses the active workspace **per request**, always checked against `memberships` in the database.
It left one question to CRM-006: does the client name the workspace in the **path** (`/v1/workspaces/:workspaceId/...`)
or in a **header** (e.g. `X-Workspace-Id`)?

The answer is the pattern every later resource copies (contacts and companies in CRM-007, deals, activities, members in
CRM-032, files, exports), so it is recorded once here.

Constraints and facts:

- URI versioning (`/v1/...`), global `AccessTokenGuard` (deny by default) that puts `{ userId, sessionId }` on the
  request and reads `sessions` on every protected request (ADR 0003 amendment).
- CRM-006 spec: non-member, unknown workspace, former membership and a malformed id give the **same 404**; a member with
  a too-low role gets 403; order of checks 401 → 404 → 403 → 400 → business rules; a `workspaceId` in the body is ignored.
- The workspace itself has endpoints (view, rename now; members in CRM-032; deletion in CRM-034).
- Clients: Swagger UI, curl/Postman, an optional `apps/web` later. CSRF is handled by `SameSite` cookies plus Fetch
  Metadata (`enableCsrfProtection`), ADR 0003.
- AC5.5 of CRM-006 asks for a "watchdog" test that fails when a workspace-scoped route without the membership guard is
  added.

## Decision

1. **The workspace is a path segment.** Every workspace-scoped route lives under
   `/v1/workspaces/:workspaceId/...`:
   - the workspace itself: `GET|PATCH /v1/workspaces/:workspaceId`;
   - its resources: `/v1/workspaces/:workspaceId/<resource>` and `/v1/workspaces/:workspaceId/<resource>/:id`
     (e.g. `/v1/workspaces/:workspaceId/contacts/:contactId`).
   User-level routes stay outside it: `GET|POST /v1/workspaces` (my workspaces, create), `/v1/auth/*`.
2. **The path value is only a selector.** A controller-level `WorkspaceMembershipGuard` (applied with the
   `@WorkspaceScoped()` decorator on every controller whose path contains `:workspaceId`) runs after the global
   `AccessTokenGuard` and:
   - answers **404 `Workspace not found`** when the value is not UUID-shaped (checked before any query, so it never
     reaches PostgreSQL) or when there is no `memberships` row for (`workspaceId`, current user) — one lookup through the
     existing unique index;
   - answers **403 `Insufficient role`** when the member's role is below the route's `@MinRole(...)` (hierarchy
     `owner > admin > member`, default `member`, unknown roles fail closed);
   - puts `{ workspaceId, role }` on the request; handlers read it with `@CurrentWorkspace()` and pass it to services.
   Services never take a workspace id from the body, query or another header.
3. **No server-side "current workspace"** (no column on sessions, no cookie), no workspace or role claim in tokens
   (ADR 0003).
4. **The path does not replace the query filter.** Resource ids stay global UUIDs, and every query still filters by
   `workspaceId` (`/v1/workspaces/A/contacts/<id of a contact in B>` → 404 because the `where` has `workspaceId = A`).
5. **API responses carry `Cache-Control: no-store`** (set once in `setupApp`): tenant data must not be stored by
   browsers or shared caches.
6. A watchdog e2e test lists every OpenAPI path containing `{workspaceId}` and checks that a non-member gets the
   standard 404 on each method; it fails for a new route that lacks the guard.

## Alternatives

### A. Path segment `/v1/workspaces/:workspaceId/...` (accepted)

- REST clarity: the tenant is part of the resource's identity; one mechanism for the workspace itself and for
  everything inside it (view/rename/members are naturally `/v1/workspaces/:workspaceId[...]`).
- Caching: the URL is the cache key, so two tenants can never share a cached response even if a cache ignores `Vary`.
- Swagger/OpenAPI: path parameters are first-class and always required; the generated document shows which routes
  are tenant-scoped, and the watchdog test can enumerate them statically from the document.
- Testability and operations: the tenant is visible in test code, curl commands and access logs without logging
  headers; links and downloads (`<a href>`, later CSV/file exports) work because no custom header is needed.
- CSRF: neutral (see B).
- Cons: longer URLs; one extra nesting level in controllers; the `tenant-isolation` skill example
  (`/v1/<res>/:id`) has to be updated; `ParseUUIDPipe`/Zod on the param would give 400, so the guard does the UUID check
  itself to keep the spec's 404.

### B. Header `X-Workspace-Id` on flat routes (`/v1/contacts/:id`)

- Pros: shorter URLs; resources look tenant-independent; matches the current `tenant-isolation` skill example. A
  custom header forces a CORS preflight for cross-origin browser requests, a small extra CSRF barrier.
- Cons: the workspace's own endpoints would still use the path, giving **two** selection mechanisms; any cache in
  front of the API must honour `Vary: X-Workspace-Id`, and a misconfigured one serves tenant A's data to tenant B;
  OpenAPI needs the header repeated on every operation and nothing in a route definition shows it is tenant-scoped (the
  watchdog would rely on decorator metadata only); "header missing" becomes a new error case; plain links and
  downloads cannot carry it; logs and bug reports lose the tenant unless headers are logged.
- The CSRF advantage is marginal here: Fetch Metadata/Origin checking (ADR 0003) already rejects cross-origin unsafe
  requests, and safe (`GET`) requests do not change state.

### C. Server-side "current workspace" (stored in the session, switched by an endpoint)

- Pros: shortest URLs, no selector on each request.
- Cons: hidden state: two browser tabs on different workspaces overwrite each other; every request's meaning depends
  on an earlier call; harder to test and to cache safely. The CRM-006 brief asks for an explicit selector per request.
  Rejected.

### D. Workspace in the token (claim) or in a subdomain

- Token claim: rejected by ADR 0003 (roles and membership are read from the database on every request; a claim would be
  stale after a role change).
- Subdomain (`acme.api.example.com`): needs wildcard DNS/TLS and per-tenant cookie scoping; disproportionate for a
  learning API with no deployment yet. Rejected.

## Consequences

- CRM-007 and later resources are written as `@Controller('workspaces/:workspaceId/<resource>')` +
  `@WorkspaceScoped()`, take `@CurrentWorkspace()` and pass `workspaceId` into every Prisma `where`.
- Malformed resource ids inside a workspace (`:contactId`) also answer 404 (same body as "not found"), not 400;
  CRM-007 adds a small 404-on-malformed-UUID param pipe next to the guard's UUID check.
- The `tenant-isolation` and `api-contract` skills are updated to this pattern (route shape, guard, fixture, T1–T10).
- A non-member, an unknown workspace and a malformed id are indistinguishable (404); 403 confirms membership only to
  members.
- `GET /v1/workspaces/` (empty selector) is the list route; other methods on it have no route (404 from Nest).
- One extra indexed read (`memberships`) per workspace-scoped request, in addition to the `sessions` read of
  ADR 0003; no caching of roles.
- Changing the selector later (e.g. to a header for API-key clients, roadmap §9) needs a new ADR; a header could then
  be added as an alternative input to the same guard without changing services.
