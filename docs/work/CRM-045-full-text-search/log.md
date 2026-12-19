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
- Міграція `20261219110000_add_full_text_search` (24 с на 200k/40k/80k рядків), `schema.prisma` (`Unsupported("tsvector")?` + GIN ×3).
- `src/search/` (`buildTsQuery`, схеми, сервіс на одному `$queryRaw` з `UNION ALL`, контролер, модуль), підключено в `AppModule`.
- Seed `apps/api/scripts/seed-search-perf.ts` (guard: local host, не CI, `PERF_SEED=1`, не `*_test`; `--reset`) + `perf.md` (до/після).
  Після вимірів `--reset`: dev БД `crm` повернулась до 4 workspaces / 5 users / 0 contacts, нічого іншого не видалено.
- Тести: `search-query.spec.ts` (22), `perf-seed-guard.spec.ts` (8), `search.e2e-spec.ts` (33), `search-isolation.e2e-spec.ts` (7),
  `schema.int-spec.ts` (+6 і 3 списки індексів доповнено GIN).
- ADR 0013 → accepted, пункт 1 уточнено (тригер замість generated).
- Перевірки: build ✔ · typecheck ✔ · lint ✔ (0 warnings) · test 1666 ✔ · test:e2e 1313 ✔ + 1 todo · db:drift ✔.
→ next: @qa-engineer ∥ @code-reviewer
