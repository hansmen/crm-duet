# CRM-040 — Handoff

[CRM-040] [@orchestrator] [MERGED] — PR #14, merge commit 0440dad (milestone 7, slice 3b: deals). First ticket in lean mode.

## Що зроблено
- S0 (борг CRM-037): ключ advisory-lock-а стадій обчислюється в SQL із рядка свого воркспейсу; чужий/невідомий id → lock не береться (int-тест через `pg_locks`); нітпіки сторожа й тестів, JSDoc, ADR 0008.
- Міграція `20261217100000_add_deals`: складені FK `deals → stages(workspace_id, pipeline_id, id)`, contacts, companies (NO ACTION), CASCADE на workspace; CHECK суми (0…10^15−1), валюти (`^[A-Z]{3}$`) і «сума ⇔ валюта».
- Ресурс `deals`: create, list (фільтри, сортування, пагінація ADR 0005), get, patch (без зміни стадії), move (лише в межах пайплайна), delete/restore (restore з необов'язковим `stageId`), корзина admin+. Статус = тип стадії.
- DELETE стадії й пайплайна з активними угодами → 409 (`noDeals` у CTE під exclusive-ключем; записи угод — shared-ключ).
- Валюта: Zod + `Intl.supportedValuesOf('currency')` + CHECK; `amountMinor` bigint → JSON number.

## Маршрут (L, економний режим)
architect (spec + design в одному документі, 30 AC) → backend (S0 + міграція + код + тести, один повний прогін) → QA (pass, без evidence) ∥ code review з чеклістом безпеки (APPROVED, 3 minor) → merge. Повторне рев'ю не потрібне (немає blocker/major).

## Перевірки
build, typecheck, lint, test 1214, test:e2e 887 (+1 todo) + 7 QA-тестів, db:drift — зелені у виконавця; QA-файл і гонки 15/15; CI зелений.

## Відкладено → перший крок CRM-038
- code minor 1: `moveDealSql` повертає `COALESCE(upd, d)` зі snapshot-а до row-lock-а — при move ∥ DELETE або move ∥ move клієнт може отримати 200 зі старими даними; повертати 404/фактичний рядок.
- code minor 2: `withRefs` читає проекцію окремими запитами після запису — при move + видаленні старої стадії між ними 500 `deal reference invariant`; читати стадії/пайплайни в обох станах одним запитом.
- code minor 3: перевірка контакту/компанії в `update` і UPDATE не атомарні (можна прив'язати щойно видалений контакт; ізоляцію не порушує).
- nits: тест «exclusive waits shared» має перевіряти `granted = false` у `pg_locks`; JSDoc `NewDeal.amountMinor`; довгий рядок JSDoc у `stages.service.ts:45`.
- AC1.3: не-JSON тіло дає 400 від body-parser без імені поля (як у всіх ресурсах) — прийнято.

CI: перший прогін червоний — нестабільний тест `stages.e2e` AC9.5 (мутація id `replace(/.$/, '0')` не змінювала id, що закінчувався на `0`, ймовірність 1/16); виправлено в тесті, повторний CI зелений.
