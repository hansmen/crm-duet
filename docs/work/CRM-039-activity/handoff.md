# CRM-039 — Handoff

[CRM-039] [@orchestrator] [MERGED] — PR #16 → main `9e83feb` (milestone 7, slice 5 — last; M7 complete). Lean mode.

## Що зроблено
- S0 (nits CRM-038): `DealsService.withRefs` → окремий метод, прибрано зайве `stageFound` у `moveDealSql`.
- Міграція `20261217140000_add_activities`: `activities` (enum типу, `body` для нотаток, `payload jsonb` ≤ 2048 для подій), три nullable складені FK на contact/company/deal (ADR 0007), автор `ON DELETE SET NULL`, CHECK-и (ціль, тип ↔ body/payload, розмір payload), індекси стрічки.
- Нотатки: CRUD для автора, admin+ — видалення будь-якої, корзина, restore; чужий текст не редагує ніхто; системні події незмінні (409).
- Події угод `deal_created`, `deal_stage_changed` пишуться тим самим SQL-оператором, що й зміна (CTE; move читає угоду `FOR UPDATE`) — рівно одна подія на зміну, жодної на no-op/4xx.
- Стрічка на одну ціль з курсорною пагінацією (ADR 0010: `{ items, nextCursor, limit }`; keyset через row comparison `(created_at, id) < (…)` у `$queryRaw` — ADR п. 5 поправлено з вимірюванням).
- Спільний `common/cursor.ts`, `common/target-refs.ts` (tasks переведено без зміни поведінки).

## Маршрут (M/L, економний режим)
architect (spec + design + ADR 0010) → backend (один повний прогін) → QA (pass, +5 тестів, evidence M7) ∥ code+security review (APPROVED) → tech-writer (PROJECT_STATUS, кінець M7) → merge.

## Перевірки
test 1428, test:e2e 1059 (+1 todo) у виконавця; QA-файл і гонки 14/14. CI: перший прогін червоний — `source-hygiene.spec.ts` знайшов буквальний ZWJ у QA-тесті; виправлено (`\u200D`), повторний CI зелений. Висновок для процесу: QA тепер запускає й `source-hygiene.spec.ts` (`.claude/agents/qa-engineer.md`).
Evidence: `evidence/CRM-039-M7/` (10 скріншотів, наскрізний сценарій M7).

## Відкладено
- minor: корзина нотаток (`deleted=only`) у `feedSql` сканує активні рядки цілі — частковий індекс за потреби.
- ADR 0010 п. 8: рядок, закомічений пізніше зі старішим `created_at`, не видно на вже прочитаних сторінках (прийнято).
- Події задач/контактів/компаній, аудит змін, outbox — M9.
