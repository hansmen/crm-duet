# ADR 0010: Cursor (keyset) pagination for append-only feeds — opaque `(createdAt, id)` cursor, `{ items, nextCursor, limit }`

- Status: accepted
- Date: 2026-12-17
- Decided by the solution architect (CRM-039, the activity timeline — the first unbounded append-only feed). Not
  escalated: ADR 0005 already named keyset pagination as the answer for such a feed; this ADR fixes the format.
  Design: `docs/work/CRM-039-activity/design.md`.

## Context

The activity timeline of a contact, company or deal (CRM-039) grows without an upper bound and is read newest first,
page after page ("load more"). With `limit`/`offset` (ADR 0005) a deep page costs O(offset), and a note added while the
user scrolls shifts every later page by one row (a duplicate on the next page). Nobody needs page numbers or a total
on a timeline. Requirements: newest-first order that is total and stable, no duplicates or gaps between pages when rows
are added at the head, O(limit) per page on an index, strict validation of client input (`AllExceptionsFilter`
format), no new secret or dependency.

## Decision

1. **Scope.** Keyset pagination is used only for append-only feeds ordered by creation time (activities now; the
   audit log of M9 later). Ordinary lists keep ADR 0005. One list never offers both.
2. **Order.** Fixed `ORDER BY created_at DESC, id DESC`; no `sort` parameter. `created_at` is `timestamptz(3)`
   (millisecond precision, exactly what a JS `Date` and the cursor carry — a column with microseconds would make the
   cursor lossy and skip rows) and `id` (uuid) breaks ties.
3. **Query.** `limit` (integer 1..100, default 20) and `cursor` (optional string, at most 200 characters) via a shared
   Zod schema `CursorQuery` in `src/common/cursor.ts`; `offset` is not part of it (stripped like any unknown key);
   a repeated parameter is a 400.
4. **Cursor format.** `base64url(JSON.stringify({ v: 1, t: "<createdAt ISO 8601 UTC with ms>", i: "<uuid>" }))`. It is
   opaque to clients (documented as "pass `nextCursor` back unchanged"). Decoding is strict: valid base64url, JSON
   object with exactly these keys, `v === 1`, `t` an ISO datetime, `i` a UUID; anything else is a **400**
   `cursor: Invalid cursor`. The version field allows a later format change without ambiguity.
5. **Page query.** `WHERE <filter> AND (created_at, id) < (t, i)`, `ORDER BY created_at DESC, id DESC`,
   `LIMIT limit + 1`. The extra row only says whether a next page exists. Each feed filter has an index
   `(workspace_id, <filter column>, created_at, id)` that PostgreSQL scans backwards. The comparison MUST be written as
   the SQL row comparison: the expanded form `created_at < t OR (created_at = t AND id < i)` (what a Prisma `OR` produces)
   is only a *filter* for the planner — measured on 10 000 rows (CRM-039): the backward scan read and discarded 4 999 rows
   before the cursor, i.e. O(offset) — while the row comparison is an *index condition* (`Index Cond: ROW(created_at, id)
   < ROW(...)`) and costs O(limit). So a feed page is one `$queryRaw` statement with bound parameters (`feedSql`), still
   built from the workspace and the soft-delete state like every other query.
6. **Response.** `{ items: T[], nextCursor: string | null, limit: number }` (`cursorPageOf(item)` next to `pageOf`).
   `nextCursor` encodes the last returned row and is `null` on the last page. No `total`.
7. **No signature.** The cursor is a position, not a capability: every page query is still built from `scoped()` and
   the authenticated workspace (ADR 0004/0006), so a forged or foreign cursor only moves the start position inside the
   caller's own feed. A cursor of a row that was deleted meanwhile still works (it is compared, not looked up).
8. **Guarantees, documented in Swagger.** Rows added after the first page appear at the head (seen on reload, never as
   duplicates in later pages); deleted rows disappear; a row is never returned twice in one forward walk. A row whose
   transaction commits after a later page was read, with a `created_at` older than that page's cursor, is not seen by
   that walk (accepted for a timeline; a reload shows it).

## Alternatives

- **Offset (ADR 0005)**: O(offset) and duplicates on concurrent inserts at the head — exactly the timeline's workload.
- **Prisma `cursor:` option**: needs a unique field, looks the cursor row up (fails or jumps when that row is
  soft-deleted) and still uses `skip: 1`; the explicit keyset condition is simpler and independent of the row's state.
- **HMAC-signed or encrypted cursor**: hides the position and prevents tampering, but adds a secret, rotation and a
  failure mode, and protects nothing that tenant scoping does not already protect (point 7).
- **Plain `?before=<createdAt>&beforeId=<uuid>`**: transparent but freezes the format into the public contract; the
  opaque, versioned cursor can change (e.g. another order) without breaking clients.
- **A `total` with the page**: a `count` over the whole feed on every page defeats the purpose; not needed by the UI.

## Consequences

- New shared code: `src/common/cursor.ts` (`CursorQuery`, `encodeCursor`, `decodeCursor`, `sliceCursorPage`,
  `cursorPageOf`, `CursorPage<T>`) with unit tests (round trip, every malformed variant → 400, tie on `created_at`); the
  keyset condition itself lives in the feed's SQL statement (point 5).
- Feeds must keep `created_at` immutable and at millisecond precision; adding a sort option later means a new cursor
  version.
- Events of one deal are ordered to the millisecond only: with an equal `created_at` the `id` tie-break decides (CRM-041).
- The `api-contract` skill points to this ADR for feeds; ADR 0005 stays the rule for ordinary lists.
