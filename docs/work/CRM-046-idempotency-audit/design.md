# CRM-046: Idempotency keys + audit log — spec + design (lean)

Milestone 9, plan in CRM-045 design §9. One PR, one migration, no new dependency. ADR: `docs/adr/0014-idempotency-keys-and-audit-log.md`.

## 1. Scope

**In.** (A) optional `Idempotency-Key` on six create routes of a workspace: `POST companies`, `contacts`, `deals`, `tasks`,
`pipelines`, `{contacts|companies|deals}/:id/activities` (note). (B) append-only audit log of the mutations of key resources
and of memberships, written by the database in the same transaction as the change; `GET …/audit-events` for admin+.

**Out (recorded):**
- Idempotency of `PATCH`/`DELETE`/`restore`/`move`/`PUT order` (idempotent by meaning or answer with the current state);
  stage create, workspace create (`POST /v1/workspaces` is not workspace-scoped), auth routes.
- **Attachment upload:** a multipart stream would have to be buffered to hash the body; the header is ignored there (as on
  every route that does not support it) and Swagger says so. Revisit with resumable uploads.
- Transactional outbox (no consumer before webhooks), audit of auth events (login, refresh, password reset — they live in
  user-scoped tables and logs, not in a workspace), audit of reads/exports, actor filter on the audit list, actor names in
  the audit view (client resolves ids through the members list).

## 2. Idempotency (contract)

| Case (same user, workspace, route, key; not expired) | Answer |
|---|---|
| no header | unchanged behaviour, nothing stored |
| first request | normal processing; a **2xx** answer is stored (status + body) |
| repeat, same body, original finished with 2xx | stored status + body, header `Idempotent-Replayed: true`; handler not run (no quota check, no write) |
| repeat, **different body** | **422** `Idempotency-Key was used with a different request body` |
| repeat while the original is still running | **409** `A request with this Idempotency-Key is in progress` |
| original ended with non-2xx (4xx/5xx) | key released: the next request with it runs normally |
| key older than 24 h (`IDEMPOTENCY_TTL_HOURS`) | treated as new |
| invalid header (not 1..255 chars of `[\x21-\x7E]`, or repeated) | **400** `Idempotency-Key: Invalid` |

- **Key scope:** `(workspace_id, user_id, route_id, key)`; `route_id` is a constant per handler (`companies.create`,
  `notes.create.deal`, …), never the raw path. Another user or workspace with the same key is independent.
- **Body hash:** SHA-256 of the canonical JSON (keys sorted recursively) of `req.body` as parsed by Express, i.e. before
  Zod; key order and whitespace do not matter, any value difference does. Path params are part of the route (a note on
  another deal = different `:id` → included in the hash input as `{params, body}`).
- Guards run first: 401/403/404 (membership, role), 429 (write rate limit counts a replay too — documented) come before any
  key logic. A replay after the user lost access is therefore 404/403, never a stored body.
- Only these error texts; the stored body is never shown to another user (scope includes user).

## 3. Idempotency (design)

**Storage: PostgreSQL table, not Redis.** The "completed" mark must commit atomically with the business row; only the same
database can do that inside the existing batch `$transaction([...])` (no interactive transactions, CRM-027). Redis would give
a crash window (row created, key not marked → duplicate on retry) and makes the feature depend on Redis availability.

Table `idempotency_keys`:

| column | type | notes |
|---|---|---|
| id | uuid pk default gen_random_uuid() | |
| workspace_id | uuid not null FK workspaces ON DELETE CASCADE | |
| user_id | uuid not null FK users ON DELETE CASCADE | |
| route_id | text not null | |
| key | text not null | |
| request_hash | char(64) not null | |
| state | text not null check in ('pending','completed') | |
| lease_token | uuid not null | new per claim |
| locked_until | timestamptz(3) not null | `now() + IDEMPOTENCY_LEASE_SECONDS` (30) |
| resource_id | uuid null | set by commit |
| response_status | smallint null, response_body jsonb null | snapshot |
| created_at, expires_at | timestamptz(3) not null | `expires_at = now() + TTL` |

Unique `(workspace_id, user_id, route_id, key)`; index `(expires_at)` for cleanup. All times are the database clock.

**Flow** (`IdempotencyInterceptor` + `@Idempotent(routeId)`; `IdempotencyService`):
1. **Claim** — one statement: `INSERT … state='pending' ON CONFLICT (…) DO UPDATE SET <fresh claim> WHERE
   idempotency_keys.expires_at < now() OR (state='pending' AND locked_until < now() AND request_hash = EXCLUDED.request_hash)
   RETURNING id, lease_token`. A row back = we own the key; the claim `{id, token}` goes to `req.idempotency`.
   Nothing back → `SELECT` the row: hash differs → 422; `completed` → replay; `pending` → 409; row gone (released meanwhile) →
   retry the claim once, then 409.
2. **Business write** — the service appends `idempotencyCommit(prisma, claim, entityType, resourceId)` **to its existing
   batch**, after the write. The resource id is generated in the application (`randomUUID()`) and passed to the insert, so the
   commit knows it without a read. The statement is `SELECT crm_idempotency_commit(id, token, entity, resource_id)`
   (plpgsql, migration): if no `pending` row with that token exists (the lease was taken over) it **raises** SQLSTATE `CR409`
   → the whole batch rolls back → mapped to 409; else, if the resource row exists in the table of `entity` (gated CTE creates
   may have inserted nothing), sets `state='completed', resource_id`; if not, does nothing (the request will fail and release).
3. **Snapshot** — after the handler returns 2xx, the interceptor stores `response_status`, `response_body`
   (`UPDATE … WHERE id AND lease_token AND state='completed'`). On non-2xx/exception it releases: `DELETE … WHERE id AND
   lease_token AND state='pending'`, best effort (a failure is logged by name; the lease expires).
4. **Crash windows.** Before/inside the batch: nothing committed, the key stays `pending`, a retry after the lease takes it
   over (same hash) and runs once. After the batch, before the snapshot: `completed` without snapshot → replay answers
   201 with the **current** view read through the service's `get(resourceId)`; if the resource is gone (deleted since) →
   409 `Original response is no longer available` (documented, needs a crash plus a delete).
- The lease (30 s) is larger than the batch transaction timeout (5 s, Prisma default), so a live request is never taken over
  in practice; if it is, step 2 raises and only one of the two commits.
- **Cleanup:** maintenance queue (CRM-042) job `idempotency-cleanup` every `IDEMPOTENCY_CLEANUP_INTERVAL_MINUTES` (60):
  `DELETE … WHERE id IN (SELECT id … WHERE expires_at < now() LIMIT 1000)`, at most 50 batches per run. Same switches as
  CRM-042 (off in `NODE_ENV=test`, off without worker); tests call the service. Expired rows are harmless before cleanup
  (the claim treats them as absent).

## 4. Audit log (spec)

- **Covered tables → entity types:** companies `company`, contacts `contact`, deals `deal`, tasks `task`, pipelines
  `pipeline`, stages `stage`, activities with `type='note'` `note`, attachments `attachment`, memberships `member`
  (entity id = user id), workspaces `workspace` (rename).
- **Actions:** `created` (INSERT), `updated` (UPDATE with ≥ 1 audited field changed), `deleted` (`deleted_at` null → set),
  `restored` (set → null), `removed` (hard DELETE: member removal, attachment purge). An UPDATE that changes no audited
  field writes nothing (e.g. `updated_at` only, a no-op move).
- **Event:** `{ id, action, entityType, entityId, actorId | null, changes, createdAt }`; `changes` = `{ <field>: [before, after] }`
  over a **whitelist** of columns per table (camelCase in the API): created → `[null, v]` for non-null fields; removed →
  `[v, null]`; deleted/restored → `{ deletedAt: [...] }`. `actorId = null` means system (job, seed, migration).
- **Never stored:** columns outside the whitelist — `updated_at`, `created_at`, ids already in the event, `storage_key`,
  `sha256`, search vectors (CRM-045), any future column until added explicitly; file bytes; anything from `users`, `sessions`,
  tokens. Stage `position` is not audited (reorder writes no events — noise, recorded).
- **Read:** `GET /v1/workspaces/:ws/audit-events?entityType=&entityId=&cursor=&limit=` — **admin+** (`@MinRole('admin')`,
  member → 403); `entityType` and `entityId` together or neither (one alone → 400); ADR 0010 cursor envelope
  `{ items, nextCursor, limit }`, newest first. Events of deleted/removed entities stay readable. Foreign workspace → 404
  (membership guard); events of another workspace never appear.
- **Append-only:** no API to change or delete events; a trigger rejects every `UPDATE` of `audit_events`; `DELETE` only by
  the retention job (and the workspace cascade). Retention: `AUDIT_RETENTION_DAYS` (default 365, min 30), job
  `audit-retention` on the maintenance queue, daily, batched like cleanup.

**Not the activity feed.** Activities = a business timeline of one contact/company/deal, visible to every member, made of
curated events (notes, deal created, stage changed) whose notes are themselves editable and deletable. Audit = forensics for
admins: every mutation of every covered entity with before/after values, immutable, with membership/role changes and
workspace-wide listing. A note edit produces one audit event and no new activity; a deal move produces both (different
readers). The feed is never derived from the audit log nor vice versa.

## 5. Audit log (design)

**Written by row triggers, not by service code.** `AFTER INSERT OR UPDATE OR DELETE … FOR EACH ROW EXECUTE FUNCTION
crm_audit_row('<entity>', '<id column>', '<workspace column>', '<col>', …)` (whitelist in `TG_ARGV`; activities with
`WHEN (… type = 'note')`). The trigger runs inside the statement, so the event is in the **same transaction** as the change
by construction — including the gated CTEs of deals/pipelines/stages, Prisma client calls, cascades and jobs — and no write
path can forget it. The diff is computed in SQL from `to_jsonb(OLD)`/`to_jsonb(NEW)` restricted to the whitelist.

**Actor:** the service puts `auditActor(prisma, userId)` = `SELECT set_config('crm.actor_id', $1, true)` (transaction-local)
as the first statement of its batch; the trigger reads `current_setting('crm.actor_id', true)` (empty → `NULL`). Single
Prisma calls (`company.create`, `updateMany`, …) become `$transaction([auditActor, write(, idempotencyCommit)])`. No lock is
added, so the lock order of `advisory-locks.ts` is unchanged. Missing actor is **fail-open** (actor `NULL`), because seeds,
fixtures and system jobs write without one; the e2e matrix (AC22) asserts the actor for every mutation route instead.

Table `audit_events`: `id uuid pk`, `workspace_id uuid not null FK ON DELETE CASCADE`, `actor_id uuid null` (**no FK** — a
user deletion must not rewrite history), `action text check`, `entity_type text check`, `entity_id uuid not null`,
`changes jsonb not null`, `created_at timestamptz(3) not null default clock_timestamp()`. Indexes
`(workspace_id, created_at, id)` and `(workspace_id, entity_type, entity_id, created_at, id)`; the page is one `$queryRaw`
with the row comparison (ADR 0010 point 5), as `feedSql`. `BEFORE UPDATE` trigger raises.

Module `src/audit/` (controller, service, `audit-statements.ts`, schemas, `audit-actor.ts`), `src/idempotency/` (interceptor,
decorator, service, `canonical-json.ts`). `prisma-errors.ts` maps `CR409`. Prisma schema gets both models; functions and
triggers live only in migration SQL (Prisma does not model them) — a test checks they exist.

## 6. Acceptance criteria → tests

Idempotency (`test/idempotency.e2e-spec.ts`, unit where noted)
1. No header → behaviour and response identical to today; no row in `idempotency_keys` (e2e).
2. Same key + body twice on each of the six routes → one resource, second answer = first (status 201, body) with
   `Idempotent-Replayed: true`; quota not checked on replay (e2e).
3. Same key, different body (also: same body on another `:id` for notes) → 422, nothing created (e2e).
4. Concurrent same key+body (parallel requests) → exactly one 201 and the rest 409 or replay; exactly one row (e2e).
5. Original failed (400 validation, 404 stage, 409 quota) → key released; the same key then succeeds (e2e).
6. Same key by another user / in another workspace / on another route → independent (e2e).
7. Expired key (`expires_at` moved back in the test) → runs as new (e2e).
8. Invalid or repeated header → 400 standard format; key on an unsupported route (attachment upload) → ignored (e2e).
9. Stale `pending` with same hash after the lease → taken over and executed once; with another hash → 422 (e2e).
10. Lease lost before commit → `crm_idempotency_commit` raises, batch rolls back, no resource, 409 (integration).
11. `completed` without snapshot → replay returns 201 with the current view; resource deleted → 409 (e2e).
12. Gated create that inserts nothing (deal on unknown stage) → key not completed, 404, released (e2e).
13. Replay is still subject to guards: non-member 404, write rate limit counts it (e2e).
14. Canonical JSON: key order/whitespace equal, nested and array order significant, hash stable (unit).
15. Cleanup deletes expired rows in batches, keeps live ones; scheduler registered on `maintenance`, off in test (unit + e2e).

Audit (`test/audit.e2e-spec.ts`, `test/audit-triggers.int-spec.ts`)
16. Create/update/delete/restore of company, contact, deal, task, pipeline, stage, note, attachment each write exactly one
   event with the right action, entity and actor (e2e matrix).
17. Update diff contains only changed whitelisted fields with `[before, after]`; `updated_at` only → no event (integration).
18. Deal move → one `updated` event `{stageId}` plus the existing activity; no-op move → no event (e2e).
19. Member role change and removal, membership created with a workspace → `member` events (`updated`/`removed`/`created`) (e2e).
20. Excluded columns never appear (`storage_key`, `sha256`, timestamps, search vectors); attachment purge → `removed` with
   actor `null` (integration).
21. Event is atomic with the change: a batch that fails after the write (e.g. `CR409`) leaves no event; a gated statement that
   changes nothing writes none (integration).
22. Every mutation route sets the actor (`actorId` = caller) — the matrix of AC16/19 asserts it; a direct write without
   context gives `actorId: null` (integration).
23. `UPDATE audit_events` raises; no controller route mutates events (integration + route list).
24. `GET audit-events`: admin and owner 200, member 403, foreign workspace 404, other workspace's events never listed (T1–T10
   style, e2e).
25. Pagination: newest first, cursor walk without gaps/duplicates, invalid cursor 400, `limit` bounds (ADR 0010) (e2e).
26. Filter `entityType`+`entityId` returns only that entity incl. after its deletion; one of them alone → 400 (e2e).
27. Retention job deletes events older than `AUDIT_RETENTION_DAYS`, batched; nothing else deletes (unit + e2e).
28. Triggers and functions exist after `migrate deploy`; `db:drift` clean (integration).
29. Env defaults and bounds: `IDEMPOTENCY_TTL_HOURS` 24 (1..168), `IDEMPOTENCY_LEASE_SECONDS` 30 (10..300),
   `IDEMPOTENCY_CLEANUP_INTERVAL_MINUTES` 60, `AUDIT_RETENTION_DAYS` 365 (30..3650), `AUDIT_RETENTION_INTERVAL_MINUTES` 1440 (unit).
30. Swagger: header on the six routes, 409/422 responses, `Idempotent-Replayed`; audit endpoint documented (e2e on `/docs-json`).

## 7. Task plan
1. [DB] Migration: two tables, indexes, `crm_audit_row`, `crm_idempotency_commit`, triggers, no-update trigger; Prisma models.
   **Spike first:** `set_config(..., true)` in a batch `$transaction` with the pg adapter is visible to the trigger of the next
   statement (AC22), and `db:drift` ignores triggers (AC28).
2. [BE] `auditActor` into every mutating batch (companies, contacts, deals, tasks, pipelines, stages, activities, attachments,
   members, workspaces); convert single writes to batches.
3. [BE] `src/audit/` read API. 4. [BE] `src/idempotency/` + six routes (client-side ids). 5. [BE] maintenance jobs.
6. [QA] e2e/integration per §6. 7. [Docs] Swagger, `.env.example`, `docs/api/external-api.md` input for CRM-047.

## 8. Risks
- **Hidden logic in triggers.** Mitigated: one generic function, whitelist next to the trigger in SQL, AC28 checks presence,
  ADR 0014 documents it. A new audited column needs a migration (intended: safe by default).
- **Write cost:** one extra insert per mutated row; bulk operations (stage reorder) excluded from auditing.
- **CRM-045 runs in parallel** and adds a migration/columns: rebase before merging, migration timestamp after CRM-045's;
  whitelists keep its search columns out.
- **Personal data in `changes`** (contact emails, names) is kept for the retention period after the record is deleted —
  deliberate for an audit trail; `AUDIT_RETENTION_DAYS` bounds it.
