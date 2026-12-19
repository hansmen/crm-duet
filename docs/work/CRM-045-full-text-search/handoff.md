# CRM-045 handoff (backend-developer → QA ∥ code-reviewer)

Branch `feature/CRM-045-full-text-search`, not committed (the orchestrator commits). Design: `design.md` (21 AC), ADR 0013 (now accepted), measurements: `perf.md`, log: `log.md`.

Done:
- **Migration** `20261219130000_add_full_text_search`: `search_vector tsvector` on `contacts`/`companies`/`deals`, GIN index each, `BEFORE INSERT OR UPDATE OF <indexed columns>` trigger per table (weights A-D, `'simple'`), backfill by re-assigning an indexed column. Prisma: `Unsupported("tsvector")?` + `@@index(..., type: Gin)`.
- **API** `GET /v1/workspaces/:ws/search?q=&types=&limit=&offset=` (`src/search/`): any member; `buildTsQuery` (letters/digits runs, lower case, >= 2 code points, <= 8 terms, prefix `:*`, AND) bound into `to_tsquery('simple', $1)`; one `UNION ALL` statement per request, `ts_rank DESC, updated_at DESC, type, id`; `count(*) OVER ()` for `total` (a separate `count` only for a page past the end). List `q` is unchanged.
- **Perf tooling** `apps/api/scripts/seed-search-perf.ts` (outside `src`/`test`, not run by vitest; guarded and unit-tested by `test/unit/perf-seed-guard.spec.ts`; `--reset` removes only `perf-*` data) and `perf.md`.

## Deviations from the design
- **R1 happened**: Prisma 7 `db:drift` fails on a `GENERATED ... STORED` column (reports the expression as a changed default). The design's fallback is used: trigger + backfill. AC4.1 is therefore tested as "nullable tsvector column (not generated) + GIN index + trigger on exactly the indexed columns + function uses `'simple'::regconfig`" instead of `attgenerated = 's'`. ADR 0013 point 1 amended, Alternatives lists the generated column. Cost: migration 24 s instead of 9.5 s; +12 µs per row written.
- **Seed dictionaries** are 40 + 40 first names and 40 + 40 surnames (design: 60 + 60): `Петренко` matches 1 125 rows of W, not ~400 (P2 is heavier).
- **`q` schema** is written out in `search.schemas.ts` instead of `queryText(200).pipe(...)`: `queryText` is `optional()`, so Swagger would show `q` as not required. Messages: missing/empty `q: Required`; no word of 2+ chars `q: must contain a word of at least 2 characters`.
- **Shared test database**: `crm_test` on this machine is also used by the CRM-042 branch (it has `20261219120000_add_attachment_purge_indexes` applied, which makes `db:drift` against `crm_test` fail with "Removed index ... attachments"). I used a separate database `crm_wt045_test` through `TEST_DATABASE_URL` in the worktree `.env` (gitignored). In CI this does not apply.
- Existing `schema.int-spec` index-list assertions of companies/contacts/deals now include the GIN index.

## Measurements (details in perf.md; 200k contacts, W = 50k, ms, before = sum of the 6 list statements)
| Query | Before | After (1 statement) |
| --- | --- | --- |
| P1 `кенгуру` (notes) | 338 (0 rows: list `q` ignores notes) | 1.4 |
| P2 `Петренко` (1 125 rows) | 161 | 7.1 |
| P3 `ma` (24 758 rows, worst) | 153 | 56 |
| P4 `іван петр` | 467 | 5.7 |
| P5 `quokka` (noisy neighbour) | 328 | 3.3 |
| P6 `zzqx` (nothing) | 381 | 0.26 |

`btree_gin` (D8) is not needed: P5 fetches 5 heap rows via a BitmapAnd of the GIN and workspace indexes.

## For reviewers (points worth a look)
- `search.service.ts`: every branch has `workspace_id = $ws AND deleted_at IS NULL`; all values are bound parameters; no interactive transaction.
- The trigger fires on `UPDATE OF` the indexed columns only; a soft delete / restore does not recompute (tested in `schema.int-spec`).
- Migration is one transaction with `ACCESS EXCLUSIVE` and non-concurrent `CREATE INDEX` (accepted, ADR 0013 Consequences).

## Deferred
- Staged migration path for a large production table (nullable column, trigger, batched backfill, `CREATE INDEX CONCURRENTLY`) — documented in ADR 0013, not implemented.
- `btree_gin` composite index — only if a term ever appears in millions of rows across tenants.
- `apps/api/scripts/` is not covered by `lint` (`oxlint src/ test/ prisma/`) — typecheck only.
- Dev database `crm`: the table heap of contacts/companies/deals is larger after the backfill (`VACUUM FULL` was run once on them there).

## Review (PR #22, APPROVED) — fixed by the orchestrator / deferred
- Fixed: perf seed `--reset` deletes only workspaces with the perf name pattern AND a membership of `perf-owner@example.test`, with bound parameters; AC1.4 test title matches the asserted behaviour (repeats in `types` are accepted).
- Deferred (minor): Postgres keeps an email/URL/float inside name, title or notes as one token, so `q=john` does not find `john@acme.com` written in notes (only the dedicated email/website columns are split with `translate`).
- Deferred (minor): an explicit test that a deal move keeps the deal searchable (the move CTE does not touch indexed columns).
- Deferred (nits): the "unreachable" throw in `search.service.ts` would surface as 500; the past-end count runs in its own snapshot; `scripts/` is not linted.
