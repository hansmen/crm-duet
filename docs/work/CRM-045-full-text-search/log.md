# CRM-045 — log

## 2026-12-19 [@solution-architect] DONE
- `design.md` (21 AC, spec + design, режим економний) і `docs/adr/0013-full-text-search.md` (proposed).
→ next: @backend-developer

## 2026-12-19 [@backend-developer] DONE
- **R1 перевірено першим:** `GENERATED ALWAYS AS (...) STORED` + GIN → `db:drift` НЕ чистий: Prisma 7 бачить вираз generated-колонки
  як змінений default (`Altered column search_vector (default changed ... to None)`). Використано fallback з дизайну: nullable
  `search_vector tsvector` + тригер `BEFORE INSERT OR UPDATE OF <індексовані колонки>` + backfill у міграції
  (`UPDATE t SET col = col`, що запускає тригер). `db:drift` чистий. Міграція, застосована першою (generated), відкочена на dev і test БД
  вручну (DROP COLUMN/INDEX + DELETE з `_prisma_migrations` лише свого запису) і перероблена; `migrate reset` не запускався.
- Міграція `20261219130000_add_full_text_search` (24 с на 200k/40k/80k рядків), `schema.prisma` (`Unsupported("tsvector")?` + GIN ×3).
- `src/search/` (`buildTsQuery`, схеми, сервіс на одному `$queryRaw` з `UNION ALL`, контролер, модуль), підключено в `AppModule`.
- Seed `apps/api/scripts/seed-search-perf.ts` (guard: local host, не CI, `PERF_SEED=1`, не `*_test`; `--reset`) + `perf.md` (до/після).
  Після вимірів `--reset`: dev БД `crm` повернулась до 4 workspaces / 5 users / 0 contacts, нічого іншого не видалено.
- Тести: `search-query.spec.ts` (22), `perf-seed-guard.spec.ts` (8), `search.e2e-spec.ts` (33), `search-isolation.e2e-spec.ts` (7),
  `schema.int-spec.ts` (+6 і 3 списки індексів доповнено GIN).
- ADR 0013 → accepted, пункт 1 уточнено (тригер замість generated).
- Перевірки: build ✔ · typecheck ✔ · lint ✔ (0 warnings) · test 1666 ✔ · test:e2e 1313 ✔ + 1 todo · db:drift ✔.
→ next: @qa-engineer ∥ @code-reviewer

## QA
## 2026-12-19 [CRM-045] [@qa-engineer] [DONE]
- Added `apps/api/test/search-qa.e2e-spec.ts` — 69 new e2e tests for the gaps in AC coverage: tsquery-hostile `q` (`& | ! : * ( ) ' \ <->`, quotes, NUL, 5000 chars, emoji, RTL, combining marks, bidi/ZWJ/BOM), Cyrillic (ґ/є/ї, case, no folding, apostrophes ASCII/U+2019/U+02BC), email/website, soft delete and restore (also the past-the-end count branch), same word in another workspace, pagination edges, `types` validation, ranking (name > email > job title > notes; company/deal; repeated notes word), updates and trigger scope (phone, companyId, deletedAt, amount do not change `search_vector`; indexed fields do).
- Run: new file 69/69 pass, `test/unit/source-hygiene.spec.ts` 15/15 pass. Nothing else was run (economy mode); nothing committed.
- Bugs: none found in production code. Observations (not defects): no accent folding (`Jose\u0301` vs `José` are found each by its own spelling; the prefix `jos` finds both); a lone combining mark / emoji-only `q` is a 400 `q: must contain a word…`.
- Verdict: **pass** → next: @code-reviewer
