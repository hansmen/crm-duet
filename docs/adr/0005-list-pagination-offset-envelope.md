# ADR 0005: List pagination — `limit`/`offset` query with a `{ items, total, limit, offset }` envelope

- Status: accepted
- Date: 2026-12-13
- Decided by the solution architect (CRM-032, the first paginated list). Not escalated: for the lists this project
  has and plans (members, contacts, companies, deals) one option is clearly simpler and sufficient; the other is
  recorded as the answer for a future unbounded feed.

## Context

The `api-contract` skill asks every list to use the same envelope and says "cursor or offset with `limit <= 100`;
record the decision in an ADR on first use". `GET /v1/workspaces` (CRM-006) returns `{ items }` without pagination
because a user owns at most 20 workspaces (BR12 of CRM-006). `GET /v1/workspaces/:workspaceId/members` (CRM-032) is
the first list that is not bounded by a limit, and CRM-007 (contacts, companies) follows.

Requirements: stable order, a hard upper bound on page size, a total count for clients (Swagger UI, a future
`apps/web` table with page numbers), a non-breaking way to add pagination to `{ items }` lists, validation errors in the
`AllExceptionsFilter` format.

## Decision

1. Paginated lists take `limit` (integer 1..100, default 20) and `offset` (integer 0..1 000 000, default 0) in the
   query string, validated with Zod (`z.coerce.number().int()`); out-of-range or non-integer values are a **400**.
   Unknown query keys are ignored (stripped by `z.object`).
2. The response is `{ items: T[], total: number, limit: number, offset: number }`; `limit`/`offset` echo the applied
   values, `total` is the number of rows matching the filter (one extra `count` query, same `where`).
   An offset past the end gives `items: []` with the real `total`.
3. Every paginated query has a **total order** ending with a unique column (e.g. `ORDER BY created_at, id`), so pages
   do not overlap or skip rows between requests when nothing changes.
4. Lists bounded by a business limit may stay `{ items }` without pagination (`GET /v1/workspaces`); adding the
   three fields later is a non-breaking change.

## Alternatives

- **Cursor (keyset) pagination** (`?cursor=<opaque>&limit=`): stable under concurrent inserts and O(1) for deep pages,
  but no `total` without an extra query, no page jumps, an opaque cursor format to version and validate, and more test
  surface. Chosen later, in its own ADR, for an unbounded append-only feed (activity timeline, audit log) where deep
  offsets would be slow.
- **Page/size** (`?page=&pageSize=`): the same as offset with a different spelling; offset composes better with
  arbitrary windows and is what the skill already shows.
- **No pagination with a hard cap**: rejects or truncates silently once a workspace grows (after invitations, CRM-033).

## Consequences

- One shared Zod schema (`PaginationQuery`) and one envelope helper for all paginated lists (CRM-032 introduces them,
  CRM-007 reuses them).
- Deep offsets cost O(offset) in PostgreSQL; with `offset <= 1 000 000` and per-workspace filters this is acceptable for
  the learning project. Concurrent inserts/deletes between two page requests can shift rows by a page boundary; clients
  that need exactness re-read.
- The `api-contract` skill points to this ADR.
