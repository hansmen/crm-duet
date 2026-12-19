# CRM-045 — full-text search: measurements (before / after)

Not a CI gate; a record of what the design predicted and what was measured. Written by `@backend-developer`, 2026-12-19.

## Setup

- PostgreSQL 16.15 (Ubuntu), `datcollate = datctype = C.UTF-8`, `shared_buffers = 128MB`, 4 vCPU Xeon 2.3 GHz, one local instance,
  warm cache. Each statement ran 3 times with `EXPLAIN (ANALYZE, BUFFERS)`; the last run is recorded. Timings are noisy (±20 %).
- Data: dev database `crm` only (never `crm_test`), seeded by `apps/api/scripts/seed-search-perf.ts` (`PERF_SEED=1`, local host only,
  not in CI/vitest). 16 workspaces `perf-*`: `perf-big` (W) 50 000 contacts / 10 000 companies / 20 000 deals; `perf-01..15`
  10 000 / 2 000 / 4 000 each. Total 200 000 contacts, 40 000 companies, 80 000 deals; 5 % soft-deleted (192 490 active contacts).
  Seeded in 14 s. Markers: `кенгуру` in the notes of exactly 10 contacts of W; `quokka` in 5 contacts of W and 5 000 contacts of the
  other workspaces. After the measurements the seed was removed with `--reset` (see the last section).
- Deviation from design 5.1: the name dictionaries have 40 + 40 first names and 40 + 40 surnames (design: 40/40 and 60/60), so `Петренко`
  (and `Петренко-Ко`) matches 1 125 active contacts of W, not ~400. P2 is therefore a heavier case than planned.
- "Before" = the SQL that Prisma generates for the list endpoints with `q` (captured from the real services: contacts
  `first_name/last_name/email ILIKE '%q%'` plus the full-name split branch, companies `name ILIKE`, deals `title ILIKE`;
  `ORDER BY created_at DESC, id DESC LIMIT 20` and the separate `count`). A client that wants "everything" calls the three lists
  (page + count each = 6 statements), so "before" is the sum of those six. "After" = one `GET /search` statement
  (`UNION ALL`, `ts_rank`, `count(*) OVER ()`), the SQL of `SearchService` (the harness reproduces it with the same text).

## Schema cost

| | before | after (rows rewritten by the backfill, `VACUUM FULL`) |
| --- | --- | --- |
| contacts total (table + indexes) | 177 MB (45 + 132) | 207 MB (95 + 112) |
| companies total | 25 MB | 33 MB |
| deals total | 62 MB | 72 MB |

The `search_vector` payload itself: contacts 49 MB, companies 10 MB, deals 15 MB. GIN indexes: contacts 14 MB, companies 3.0 MB, deals 4.6 MB.
(The "before" index sizes are bloated by the bulk insert; compare table + vector payload, not the index column.)
Without `VACUUM FULL` the backfill leaves dead tuples: the heap was 191 MB for contacts right after the migration.

**Migration time on 200 000 contacts / 40 000 companies / 80 000 deals:** 24.2 s
(`_prisma_migrations.finished_at - started_at`; the first attempt with a generated column took 9.5 s, the trigger + backfill `UPDATE` version
takes ~2.5x longer because it runs the trigger per row). Table locks: `ACCESS EXCLUSIVE` for the whole file (Prisma runs it in one transaction).
Fine at this scale; a large production table would use the staged path of ADR 0013 (nullable column, trigger, batched backfill, `CREATE INDEX CONCURRENTLY`).

**Write cost:** `UPDATE contacts SET notes = notes || ' z'` on 10 000 rows: 862 ms, of which the search trigger 118 ms (12 µs per row),
the FK check 30 ms; the same statement updating `phone` only (trigger does not fire, `UPDATE OF`) 541 ms. About +0.012 ms per row written.

## Results (workspace W, 50 000 contacts)

All times are `Execution Time` in ms.

| # | Query | Before: contacts page + count / companies page + count / deals page + count | Before, sum of 6 | After: one search statement | After, shared hits |
| --- | --- | --- | --- | --- | --- |
| P1 | rare word `кенгуру` (10 rows, in notes) | 116 + 172 / 8.9 + 8.9 / 13 + 18 — **0 rows**: list `q` does not search notes (n/a) | 338 | **1.4** (10 rows) | 78 (before: 53 975) |
| P2 | typical surname `Петренко` (1 125 rows) | 3.5 + 112 / 9.4 + 9.3 / 12.6 + 13.7 | 161 | **7.1** | 983 (before: 4 250) |
| P3 | 2-char prefix `ma` (24 758 rows, worst case, D6) | 0.3 + 116 / 9.9 + 8.9 / 0.3 + 17 | 153 | **56** | 5 012 (before: 3 261) |
| P4 | two terms `іван петр` (15 rows) | 239 + 169 / 16 + 11 / 14.5 + 17.7 | 467 | **5.7** | 143 (before: 53 975) |
| P5 | noisy neighbour `quokka` (5 in W, 5 005 in the index) | 164 + 104 / 11 + 12 / 19 + 17 — 0 rows (notes) | 328 | **3.3** (5 rows) | 76 (before: 53 975) |
| P6 | nothing found `zzqx` | 168 + 160 / 9.8 + 12 / 16 + 15.5 | 381 | **0.26** | 22 (before: 53 975) |

Counting only the statements needed for a page (not the `count`), P2 and P3 "before" are faster than search: the contacts list stops
after 20 rows of an index scan on `created_at` (3.5 ms / 0.3 ms), while search must rank all matches (1 125 / 24 758 rows) to return the best 20.
That is the price of relevance ordering; `count` is where the old queries lose (a sequential-ish `ILIKE` over the whole workspace, 100-170 ms).

### Plans (key nodes)

**Before**, contacts list `q=quokka` / `кенгуру` / `zzqx` / `іван петр` (P1, P4, P5, P6, the notes-less ILIKE; same plan each time):
`Limit → Index Scan Backward using contacts_workspace_id_created_at_id_idx; Rows Removed by Filter: 50000; Buffers: shared hit=50563`
(116-239 ms: the whole workspace is read through the sort index and filtered). Its `count`: `Bitmap Heap Scan on contacts` through
`contacts_workspace_id_company_id_idx` (the workspace bitmap), `Rows Removed by Filter: 48875-50000`, `Heap Blocks: exact=1441` (103-172 ms).
Companies and deals: `Bitmap Heap Scan` through the workspace index, `Rows Removed by Filter: 10000` / `20000` (9-19 ms).

**After**, every query has the same shape (P5 `quokka`):

```text
Limit → Sort (top-N heapsort / quicksort) rank DESC, updated_at DESC, type, id
  → WindowAgg (count(*) OVER ())
    → Append
      → Bitmap Heap Scan on contacts   (Heap Blocks: exact=5)
          → BitmapAnd: Bitmap Index Scan on contacts_search_vector_idx (5 005 TIDs)
                       Bitmap Index Scan on contacts_workspace_id_company_id_idx (workspace W)
      → Bitmap Heap Scan on companies  → Bitmap Index Scan on companies_search_vector_idx
      → Bitmap Heap Scan on deals      → Bitmap Index Scan on deals_search_vector_idx
Execution Time: 3.3 ms, shared hit=76
```

Other plans: P1 `Heap Blocks: exact=10`, 1.4 ms; P4 `Rows Removed by Filter: 45`, `Heap Blocks: exact=60`, 5.7 ms;
P6 the GIN lookups return nothing, the workspace bitmaps are `never executed`, 0.26 ms; P2 `Heap Blocks: exact=918`, 1 125 rows ranked, 7.1 ms;
P3 contacts 17 258 rows + companies 2 333 + deals 5 167 ranked and sorted, 56 ms (`ma` is a prefix of a large share of the vocabulary).
Full plans are not stored in the repository (they are reproducible with the seed script and the statement in design 4).

## Conclusions

1. P1, P2, P4, P5, P6 "after" are all below the 20 ms guide; P3 (worst case, a 2-character prefix matching 24 758 rows) is 56 ms: recorded only,
   as agreed. A search with a 2-character prefix on a workspace of this size is the upper bound of the endpoint's cost.
2. The new statement replaces six statements and reads up to ~700 times fewer buffers for rare terms (22-143 hits against 53 975) and about
   as many for common ones (P3: 5 012 against 3 261).
3. **D8 (`btree_gin`): not needed.** P5 (the word is in 5 005 rows of other workspaces and in 5 of W): the planner ANDs the GIN bitmap with the
   workspace bitmap and fetches only the 5 matching heap rows (`Heap Blocks: exact=5`, 76 buffers, 3.3 ms). The index work grows with the
   size of the posting list of the term across ALL workspaces (5 005 TIDs here, a few ms), not with the heap. Revisit if a term appears in
   millions of rows across tenants; not now.
4. `count(*) OVER ()` costs nothing noticeable over the page-only statement (P2 7.1 vs count-only 6.7 ms; P3 56 vs 46 ms); the design's
   alternative (two statements) is not needed. The extra `count` statement runs only for a page past the end (`offset > 0` and no rows).
5. Risk R1 happened: Prisma 7 `db:drift` reports the expression of a `GENERATED ALWAYS AS ... STORED` column as a changed default, so the
   fallback of the design was used (nullable column, `BEFORE INSERT OR UPDATE OF <columns>` trigger, backfill by re-assigning an indexed column).
   Measured effect: migration 24 s instead of 9.5 s, +12 µs per written row. See ADR 0013.

## Cleanup

`PERF_SEED=1 tsx scripts/seed-search-perf.ts --reset` removed the 16 `perf-*` workspaces with their rows, their memberships and the
`perf-owner@example.test` user from `crm`; the other rows of the dev database (4 workspaces, 5 users from the dev seed) were not touched
(counts checked before and after: see the handoff). The `VACUUM FULL` above ran on contacts, companies and deals of `crm` only.
