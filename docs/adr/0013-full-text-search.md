# ADR 0013: Full-text search — trigger-maintained `tsvector` columns, `simple` config, app-built prefix `tsquery`, a separate `/search` endpoint

- Status: accepted (CRM-045, 2026-12-19; point 1 amended during implementation, see below)
- Date: 2026-12-19
- Decided by the solution architect; not escalated (the options were not equal, see Alternatives). Design:
  `docs/work/CRM-045-full-text-search/design.md` (D1–D8).

## Context

Roadmap §9 asks for PostgreSQL full-text search with measured query plans. Lists of contacts, companies and deals
already take `q` (case-insensitive ILIKE substring with literal `% _ \`, bounded by CRM-035), and clients and tests
depend on that contract. The data is mostly proper nouns (person and company names, deal titles, emails), about half in
Cyrillic (Ukrainian). The schema is managed by Prisma, and `db:drift` must stay clean.

## Decision

1. Each searchable table (`contacts`, `companies`, `deals`) gets a nullable `search_vector tsvector` with field weights
   A–D and a GIN index. In Prisma it is `Unsupported("tsvector")?` plus `@@index([searchVector], type: Gin)`. The value
   is kept by a `BEFORE INSERT OR UPDATE OF <indexed columns>` trigger (a function per table, added by hand in the
   migration, which also backfills by re-assigning an indexed column to itself). The first design used
   `GENERATED ALWAYS AS (…) STORED`; it was rejected when the first check of risk R1 showed that Prisma 7 `db:drift`
   reports the generation expression as a changed column default and fails. Triggers are drift-blind, so
   `schema.int-spec` checks the column, the index, the trigger columns and the `'simple'` config in the function.
2. The text search config is `simple` everywhere (lowercasing and tokenizing, no stemming, no stop words). There is no
   `english` and no `unaccent`.
3. The application builds the query: it splits `q` into `[\p{L}\p{N}]+` tokens, lowercases them, drops tokens shorter
   than 2 code points, keeps at most 8, and passes them as `'t1':* & 't2':*` (a bound parameter) to
   `to_tsquery('simple', …)`. User input never reaches tsquery syntax.
4. Search is a separate endpoint, `GET /v1/workspaces/:ws/search`. It returns mixed results ranked by `ts_rank`, with
   ADR 0005 offset pagination. List `q` keeps its ILIKE substring semantics.

## Alternatives

- `GENERATED ALWAYS AS (…) STORED` (the first choice): the expression lives in one place and nothing can forget to
  maintain it, but `db:drift` fails on it with Prisma 7. A trigger is the design's own fallback for this case.
- Expression GIN index: no extra column, but every query must repeat the expression byte for byte, and Prisma cannot
  describe the index, so drift would flag it.
- `english` stems Latin names wrongly and does nothing for Cyrillic. `unaccent` is STABLE, so it cannot be used in a
  generated column, and it merges distinct Ukrainian letters (`й`/`и`, `ї`/`і`).
- Replacing list `q` with FTS would break its documented substring contract. `pg_trgm` for ILIKE could be added
  separately if the list `q` ever needs speed.
- `websearch_to_tsquery` and `plainto_tsquery` do not support prefix matching for search-as-you-type.

## Consequences

- The columns take extra disk space and add a small write cost (measured: +12 µs per written row, see
  `perf.md`). The migration backfills every row and builds the indexes under `ACCESS EXCLUSIVE` in one transaction
  (24 s for 200k contacts, 40k companies and 80k deals). That is fine at the project's scale, and the time is measured in `perf.md`. A large production
  table would instead need a nullable column, a trigger, a batched backfill and `CREATE INDEX CONCURRENTLY`.
- Matching is by word prefix, not substring (`ренко` does not find `Петренко`). The `q` description in Swagger says so.
- Correct case folding of Cyrillic depends on the database `LC_CTYPE` (`C.UTF-8` and `en_US.utf8` work, plain `C` does
  not). A test guards it.
- The GIN index does not include `workspace_id`. A composite index through `btree_gin` is a measured follow-up only.
