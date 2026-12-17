# CRM-040 — log

## [CRM-040] [@solution-architect] [DONE] — 2026-12-17
**Що зроблено:** один документ `design.md` (spec як BA + design), економний режим. 30 AC (S0 борг, CRUD/move/restore, цілісність воронки S13, T1–T10 з T5, гонки R1–R5, схема/Swagger).

**Ключові рішення:**
- D1 `deals.pipeline_id` + складений FK `(workspace_id, pipeline_id, stage_id) → stages(workspace_id, pipeline_id, id)`; FK на contacts/companies за ADR 0007 (нові unique: `stages(ws, pipeline, id)`, `contacts(ws, id)`).
- D2/D3 create/move/restore угоди — batch `[pipelineStagesLock shared, gated CTE]`; DELETE стадії і пайплайна — той самий ключ exclusive + факт `noDeals`. Ключ рахується в SQL з рядка свого воркспейсу (pipelines/stages/deals); чужий id → NULL → lock не береться (spike підтвердив) — закриває security minor 2a CRM-037.
- D4 PATCH не змінює стадію (`stageId` → 400), PATCH/DELETE угоди без lock-а.
- D5 `amountMinor` bigint 0…10^15−1, JSON-число; D6 сума+валюта парою; D7 валюта з `Intl.supportedValuesOf`; D8 статус = тип стадії; D9 stage/pipeline у проекції завжди об'єкт; D10 restore з необов'язковим `stageId`.
- Проекція без N+1: ≤ 4 scoped-запити на сторінку (корзина ≤ 6).

**Артефакти:** `docs/work/CRM-040-deals/design.md`. Нового ADR немає (ADR 0008 «Consequences» оновлює виконавець у S0).
**Перевірки:** spike у scratch-БД `crm_spike_040` (NULL-ключ не бере lock; shared = ShareLock), БД видалена; dev/test БД не чіпались.
**Ризики:** контенція lock-а пайплайна; парсер relation сторожа і 3-польовий FK; BigInt-серіалізація; ICU-список валют.
**NEEDS-INPUT:** немає (дефолти D5/D6/D9 можна змінити до реалізації).
**Next:** @backend-developer — план §6 (S0 → міграція → код → тести, повний набір перевірок один раз).

## [CRM-040] [@backend-developer] [DONE] — 2026-12-17
**Що зроблено (весь план §6, 30 AC):**
- **S0 (борг CRM-037):** `pipelineStagesLock(prisma, ws, { pipelineId } | { stageId } | { dealId }, 'exclusive' | 'shared')` — ключ `hashtext(ws || ':' || (SELECT … FROM <pipelines|stages|deals> WHERE workspace_id = ws AND id = $id))` у SQL; чужий/невідомий id ⇒ NULL ⇒ lock не береться (перевірено в `pg_locks`). Нітпіки: `_count: true` у сторожі вимагає allow лише для to-many; тест «lock first» перевіряє `ops[0]` за ідентичністю; AND→OR-мутації ловить точний рядок гейта + загальний тест «жоден факт не з OR»; JSDoc `stages.service.ts`/`advisory-locks.ts`, ADR 0008 «Consequences» оновлено.
- **Міграція `20261217100000_add_deals`:** SQL з `prisma migrate diff … --script` + 3 CHECK вручну (amount 0..10^15−1, currency `^[A-Z]{3}$`, пара amount/currency); застосована до dev і test, клієнт перегенеровано, `db:drift` — No difference. `deals` додано в TRUNCATE (`test/support/db.ts`). Нові unique: `stages(workspace_id, pipeline_id, id)`, `contacts(workspace_id, id)`.
- **Код:** `src/deals/{deals.schemas,deals.constants,deal-statements,deals.service,deals.controller,deals.module}.ts`, `src/common/currency.ts` (+spec), `Notes` перенесено в `common/text.ts` (реекспорт у contacts), `DealsModule` в `app.module`. Pipelines: `deleteStageSql` + факт `noDeals`, новий `deletePipelineSql` (batch exclusive-lock), `STAGE_HAS_DEALS_MESSAGE`/`PIPELINE_HAS_DEALS_MESSAGE`, Swagger 409 в обох DELETE.
- **README:** розділ «Deals» (+ уточнення Pipelines); Swagger описує масштаб `amountMinor`.

**Артефакти:** `apps/api/src/deals/*`, `apps/api/src/common/{currency,advisory-locks}*.ts`, `apps/api/prisma/migrations/20261217100000_add_deals/`, `apps/api/test/{deals,deals-isolation}.e2e-spec.ts`, `apps/api/test/integration/deals-concurrency.int-spec.ts`, `apps/api/test/support/deals.ts`.

**Перевірки (один повний прогін перед handoff):** build ✓; typecheck ✓; lint ✓ (0 помилок); `test` 1214/1214 unit (44 файли; було 1065); `test:e2e` 887 passed + 1 todo (39 файлів, разом з int); `db:drift` — No difference.
**Нові тести:** unit — `deals.schemas.spec` 61, `deal-statements.spec` 26, `deals.service.spec` 31, `advisory-locks.spec` 6, `currency.spec` 12, доповнення pipelines/stages/prisma-fake; e2e — `deals.e2e` 55, `deals-isolation.e2e` 19 (T1–T10 з T5); int — `deals-concurrency` 7 (R1–R5 ×10 ітерацій + I-D + shared∥shared + exclusive чекає shared), `pipelines-concurrency` +4 (AC0.1: pg_locks, чужий id не чекає), `schema.int` +10 (AC9.1).
**AC → тест:** за матрицею design §7; AC6.1–6.3 покриті в `deals.e2e` S6 (не в stages/pipelines.e2e — див. відхилення).

**Відхилення від design:**
1. AC1.3 «не-JSON тіло → 400 з `title`»: насправді 400 дає body-parser Express (`Unexpected token…`, як для всіх ресурсів), без префікса поля; з префіксом `title` — лише порожнє тіло. Тест перевіряє це розрізнення.
2. AC6.1–6.3 e2e лежать у `deals.e2e-spec.ts` (S6), а не в доповненнях `stages.e2e`/`pipelines.e2e` — щоб не дублювати фікстури; unit-частина — у `pipeline-statements.spec`/`stages.service.spec`/`pipelines.service.spec`, як у матриці.
3. `UpdateDealBody`: «хоч одне поле» враховує і `stageId`, щоб `{stageId}` давав одну помилку (`stageId: use POST …`), а не дві.
4. `restoreDealSql`: стан стадії читається двома UNION-гілками (`deleted_at IS NULL` / `IS NOT NULL`), а не одним запитом без стану — щоб кожен tenant-запит називав стан (вимога сторожа statements-спеків). Семантика як у design.
5. Сума в `createDealSql` іде в драйвер рядком і кастується `::bigint` (повна точність).
6. Додатково: сторож `expectScopedCalls` — `_count: true` вимагає allow лише для to-many (нітпіт AC0.2).

**Ризики/зауваги:** гонки R1–R5 — ймовірнісні (10 ітерацій), обидві допустимі гілки перевіряються, але яка саме спрацює — залежить від планувальника. ICU-список валют залежить від Node (unit фіксує USD/EUR/UAH/JPY ✓, ABC ✗). У `schema.int` індекс `contacts_workspace_id_id_key` додано до очікуваного переліку індексів контактів.
**Не робилось:** коміт/пуш (за правилами); Swagger-UI вручну не відкривався (перевірено `/docs-json` в e2e).
**Next:** @qa-engineer ∥ @code-reviewer

## [CRM-040] [@qa-engineer] [APPROVED] — 2026-12-17
**Зроблено:** матриця 30 AC → тести (design §7 + відхилення); перевірено асерти move/409/T5/restore/сума-валюта/null після видалення/корзина. Прогалини → `apps/api/test/deals-qa.e2e-spec.ts` (7 тестів: restore після видалення стадії/пайплайна, межі пайплайна, межі PATCH-суми, формат помилки, no-store, фільтр contactId).
**Перевірки:** власний файл + `deals-concurrency.int` — 15/15 ✓; lint, typecheck чисто. Повний набір не запускався (економний режим).
**Дефекти:** немає. **Ризики:** ймовірнісні гонки — арбітр CI. Звіт: `qa-report.md`.
**Next:** @code-reviewer (паралельно), далі коміт/пуш оркестратора.

## [CRM-040] [@code-reviewer] [APPROVED] — 2026-12-17
**Що зроблено:** рев'ю PR #14 (head `c5b0d8a`, `origin/main...HEAD`) + security-чекліст (економний режим): raw SQL і параметризація, `workspace_id`/`deleted_at` у кожному CTE, гейти й `noDeals`, S0 lock-ключ з рядка свого воркспейсу, shared/exclusive без deadlock, складені FK/CHECK міграції vs `schema.prisma`, BigInt → JSON, валюта, T1–T10/T5, ролі, mass assignment, проекція без N+1, тести гонок.
**Вердикт:** APPROVE — blocker 0, major 0, minor 3, nit 3 (деталі: `code-review.md`).
- minor 1: `moveDealSql` fallback повертає snapshot до row-lock-а → під гонкою (move ∥ DELETE; 2× move) 200 зі старим станом.
- minor 2: `withRefs` окремими запитами після запису → під гонкою (move + видалення старої стадії) 500 `deal reference invariant`.
- minor 3: PATCH contact/company — check-then-act без lock-а (видалений контакт може бути прив'язаний; ізоляцію не порушує).
- nit: тест «exclusive waits shared» не доводить очікування (pg_locks); JSDoc `NewDeal.amountMinor`; довгий рядок JSDoc `stages.service.ts:45`.
**[security]:** знахідок зі сценарієм атаки немає; S0 (борг CRM-037) закрито.
**Артефакти:** `docs/work/CRM-040-deals/code-review.md`, PR review COMMENT на #14.
**Перевірки:** тести/сервер не запускались (за правилами; арбітр — CI).
**Next:** @orchestrator — коміт артефактів рев'ю, merge; minor 1–3 — на розсуд (фікс зараз без повторного рев'ю або борг у наступний тікет).
