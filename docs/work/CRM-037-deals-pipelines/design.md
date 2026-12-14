# CRM-037: Пайплайни та стадії (третій CRM-зріз M7) — Design

- **Автор:** @solution-architect, 2026-12-14
- **Вхід:** `spec.md` (S0–S13, 171 AC, BR1–BR24, D1–D14, Q1–Q12), `brief.md`, `log.md`, `docs/work/CRM-036-contacts/{design,handoff,code-review}.md`, `docs/work/CRM-006-workspaces/design.md` (spike S1–S3: lock + gated CTE), ADR 0002–0007, `apps/api/src/{workspaces,auth,companies,contacts,common}`, `prisma/schema.prisma` + міграції, `test/support/*`, скіли `tenant-isolation`, `api-contract`.
- **ADR:** [`0008-ordered-child-collections.md`](../../adr/0008-ordered-child-collections.md) — **accepted** (позиції: `NULL` для видалених + `UNIQUE … DEFERRABLE INITIALLY IMMEDIATE`; серіалізація advisory lock-ом батька + gated CTE у batch; рядок фактів для розрізнення помилок). [`0009-default-workspace-data.md`](../../adr/0009-default-workspace-data.md) — **accepted** (дефолтні дані створюються тим самим атомарним записом, що й воркспейс; один TS-шаблон; ідемпотентний backfill у міграції).
- **Міграція є** (§3) → після S0 наступний етап **@database-engineer**, потім **@backend-developer**.
- **NEEDS-INPUT:** немає. Усі розвилки нижче нерівноцінні й розв'язані spike-ами (§0); дефолти BA D1–D14 приймаю без змін.

## 0. Spike-и (2026-12-14, PostgreSQL 16.15 локально, scratch-БД `crm_spike_037` — **видалена**; Prisma 7.10.1 + `@prisma/adapter-pg`; клієнт згенеровано в scratchpad зі схемою = поточна + `Pipeline`/`Stage`; dev `crm`/`crm_test` не чіпались)

Підготовка: на scratch-БД застосовано 4 наявні міграції, додано дані «до CRM-037» (користувачі, 3 воркспейси, один без членів, компанія), далі — ручна міграція `add_pipelines_and_stages` (§3.4) з backfill.

| # | Що перевіряли | Результат |
| --- | --- | --- |
| **P1** | Reorder **одним** `UPDATE … FROM unnest($ids) WITH ORDINALITY` (+ gate) при **частковому** `UNIQUE INDEX (workspace_id, pipeline_id, position) WHERE deleted_at IS NULL` | ❌ `23505 duplicate key … (…, 0) already exists` на розвороті порядку; так само `UPDATE … SET position = position + 1` (зсув при вставці). Звичайний (не-constraint) унікальний індекс перевіряється **порядково**, частковий індекс не може бути `DEFERRABLE`; `UNIQUE (…) WHERE … DEFERRABLE` — синтаксична помилка (constraint не буває частковим) |
| **P2** | Той самий reorder при `CONSTRAINT … UNIQUE (workspace_id, pipeline_id, position) DEFERRABLE INITIALLY IMMEDIATE` (не частковий; `position = NULL` у видалених, NULL-и в unique різні) | ✅ розворот і ротація 6 стадій — один оператор, результат 0..5; неповний список (5 з 6) → gate `ok = false`, 0 рядків. Перевірка відбувається **в кінці оператора**: оператор, що лишає дубль (`SET position = 0` двом рядкам), все одно 23505. Зсув +1 при вставці в одному CTE з `INSERT` — ✅ |
| **P3** | `db:drift` (`migrate diff --from-config-datasource --to-schema --exit-code`) для: deferrable unique constraint замість `CREATE UNIQUE INDEX`; `CHECK`; `CITEXT COLLATE "und-x-icu"`; exclusion constraint | Deferrable constraint при `@@unique([workspaceId, pipelineId, position], map: …)` у схемі → **No difference** (exit 0). **Drift сліпий** до: втрати `DEFERRABLE` (звичайний unique index з тим самим ім'ям → No difference), відсутності `CHECK`, втрати ICU-колації, **expression-індексу** `lower(name)` (порожня міграція). Exclusion constraint `EXCLUDE USING btree (… WITH =) WHERE (deleted_at IS NULL) DEFERRABLE` → drift хоче `CREATE UNIQUE INDEX` (схема його не описує) — відкинуто |
| **P4** | `CHECK ((deleted_at IS NULL) = (position IS NOT NULL) AND position >= 0)` | Активна стадія з `position = NULL` → `23514 violates check constraint "stages_position_check"`; видалення (`deleted_at = now`, `position = NULL` в одному `UPDATE`) — ✅ |
| **P5** | 10 паралельних «додати в кінець» (`BEGIN; lock?; gated CTE; COMMIT` у psql, той самий порядок операторів, що в batch `$transaction`) | **Без lock-а:** 4 з 10 → `23505` (→ 500), 6 — успіх. **З `pg_advisory_xact_lock(ns, hashtext(pipelineId))` (у коді після security review #2 ключ — `hashtext(workspaceId || ':' || pipelineId)`):** 10/10 успішні, позиції 0..15 щільні |
| **P6** | Ліміт 20 стадій: 17 активних + 10 паралельних create, ×5 | З lock-ом: **рівно 3** `underLimit = t`, 7 `f`, щоразу 20 щільних позицій. 8 паралельних вставок на `position: 0` (з lock-ом) — 8/8, позиції 0..13 щільні. 6 паралельних однакових назв у різному регістрі — рівно 1 вставка, 5 `nameFree = f` |
| **P7** | Два паралельні reorder L1/L2 (6 стадій), ×10 / ×30 | З lock-ом: фінальний порядок завжди **рівно L1 або L2**, помилок 0. **Без lock-а:** `deadlock detected` у 9 з 30 прогонів (рядки оновлюються в різному порядку) |
| **P8** | Ліміт 10 пайплайнів: 9 активних + 6 паралельних create (gated CTE: пайплайн + стадії `unnest`), ×5; 6 паралельних `Support`/`support` | З lock-ом воркспейсу: щоразу **рівно 10** активних, 1 успіх; однакова назва — рівно 1 успіх, 5 `nameFree = f`. **Без lock-а:** 11 активних у 2 з 5 прогонів; однакова назва — `23505` |
| **P9** | `WorkspacesService.create`, розширений CTE: `ws → m (membership) → p (pipeline) → s (stages FROM unnest(${names}::text[], ${types}::stage_type[]) WITH ORDINALITY)` через Prisma batch `[lock, $queryRaw]` | ✅ один оператор (у лозі: lock, CTE, COMMIT); 6 стадій `Lead:open:0 … Lost:lost:5`; масиви JS передаються параметрами adapter-pg без інтерполяції; складений FK `stages → pipelines` перевіряється в кінці оператора (рядки сусіднього CTE видно) |
| **P10** | Fault injection для атомарності: `AFTER INSERT ON stages FOR EACH ROW` тригер з `RAISE`, якщо воркспейс стадії має маркерну назву | `P2010 Raw query failed … injected fault`; кількість `workspaces/memberships/pipelines/stages` до/після **однакова** |
| **P11** | Реєстрація: вкладений Prisma `user.create({ memberships: { create: { workspace: { create: { name, pipelines: { create: { name, stages: { create: [...] } } } } } } } })` | ✅ `tsc --noEmit` (strict) і runtime: Prisma сама підставляє `workspace_id` стадії зі складеного relation; 6 стадій, `workspaceId` усіх = воркспейс користувача; запити: `INSERT users, workspaces, pipelines, stages (одним INSERT), memberships`, 2 `SELECT`, `COMMIT` — той самий неявний транзакційний шлях, що вже є (CRM-005 §3.4) |
| **P12** | Fault injection для вкладеного create | Звичайний `AFTER ROW` тригер **не бачить** membership (Prisma вставляє її після стадій); `CREATE CONSTRAINT TRIGGER … DEFERRABLE INITIALLY DEFERRED` (спрацьовує на COMMIT) з маркером email власника → `P2039 … injected fault`; `users/workspaces/memberships/pipelines/stages` до/після однакові |
| **P13** | Форма помилки унікальності | Модельний запис (`pipeline.create`/`updateManyAndReturn`) → `P2002`, `meta.driverAdapterError.cause.constraint.index = "pipelines_workspace_id_name_active_key"`. **`$queryRaw` → `P2010`** з **тією самою** `meta.driverAdapterError.cause` (`originalCode 23505`, `constraint.index`). Стадія з `pipeline_id` пайплайна іншого воркспейсу → `P2003` (`stages_workspace_id_pipeline_id_fkey`) |
| **P14** | `citext` vs `lower()` (БД `C.UTF-8`, libc) | `'Продажі'::citext = 'продажі'` → t (і під `und-x-icu`); `lower(... COLLATE "C")` змінює **лише ASCII** (`ПРОДАЖІ ÉtÉ`) — поведінка залежить від locale кластера; ICU-колація на колонці робить її детермінованою (CI — `postgres:17-alpine`, інший libc). Частковий unique на `CITEXT COLLATE "und-x-icu"`: `Продажі` vs `ПРОДАЖІ`, `Sales` vs `sales` → 23505; назва видаленого — вільна. `Straße` ≠ `STRASSE` (lower-case, не case folding) — прийнято. Expression-індекс `lower(name)` drift не бачить (P3) |
| **P15** | Backfill-оператор міграції (§3.4) | Воркспейси W1, W2, W3 (без членів) → по одному «Sales» з 6 стадіями; компанія не змінилась. **Повторний прогін** — 0 нових рядків; воркспейс, у якого «Sales» **видалено**, не отримує нового. **50 000** воркспейсів → 50 000 пайплайнів + 300 000 стадій за **4.8 с** одним оператором |
| **P16** | Delete стадії з ущільненням одним `UPDATE` (`CASE WHEN id = target THEN deleted_at = now, position = NULL ELSE position - 1`), restore у кінець, «остання стадія» | ✅ 5 рядків за один оператор, позиції щільні; повторний delete → `stageFound = f`; restore при зайнятій назві → `nameFree = f`, нічого не змінено; restore → `position = n`; delete єдиної стадії → `notLast = f`, 0 рядків |
| **P17** | `pipeline.findMany({ include: { stages: { where: scoped } } })` | 2 запити (`pipelines` + `stages WHERE pipeline_id IN (…)`), без транзакції — не N+1. Проте обираємо явний другий `stage.findMany` (§4.4) |

## Відповіді на питання BA (Q1–Q12)

| # | Рішення |
| --- | --- |
| **Q1** атомарне створення дефолтного пайплайна | **`POST /workspaces`:** розширити наявний gated CTE у `WorkspacesService.create` двома CTE `p` (pipeline) і `s` (stages з `unnest(${names}::text[], ${types}::stage_type[]) WITH ORDINALITY`) — той самий **один оператор** після `ownedWorkspacesLock` (P9); нових lock-ів не треба (новий пайплайн невидимий іншим). **Реєстрація:** доповнити вкладений `user.create` гілкою `workspace.create.pipelines.create.stages.create` (P11) — атомарність Prisma-вкладеного запису, той самий транзакційний клас, що вже є; без raw SQL і без зміни мапінгу `P2002 → Email is already registered`. **Єдине джерело шаблону:** `src/pipelines/default-pipeline.ts` (`DEFAULT_PIPELINE`, `defaultStageArrays()`, `defaultStagesCreate()`), імпортують workspaces, auth, pipelines (create без `stages`), seed; SQL міграції містить літеральну копію, рівність доводить тест AC10.13 (§6). **S1 (create пайплайна + стадії):** batch `[workspacePipelinesLock(ws), gated CTE (facts → p → s)]` (§4.2, P8). **Fault injection (AC1.14, AC10.3):** тестовий `CONSTRAINT TRIGGER … DEFERRABLE INITIALLY DEFERRED` на `stages` з маркером (назва воркспейсу/пайплайна або email власника; P10/P12), встановлюється й знімається int-тестом |
| **Q2** reorder одним оператором | Один `UPDATE stages … FROM unnest($ids::uuid[]) WITH ORDINALITY` у CTE з **gate** (кількість активних = `cardinality`, без дублів, кожен id — активна стадія цього пайплайна) + рядок фактів (`pipelineFound`, `ok`) + `json_agg` оновлених рядків (§4.3). Унікальність позицій — **не частковий** `CONSTRAINT stages_workspace_id_pipeline_id_position_key UNIQUE (workspace_id, pipeline_id, position) DEFERRABLE INITIALLY IMMEDIATE`; видалена стадія має `position = NULL` (D9 — і зберігання, і відповідь). `CHECK (deleted_at IS NULL) = (position IS NOT NULL) AND position >= 0`. Обґрунтування — P1–P4; альтернативи (два проходи через від'ємні позиції, без індексу, exclusion constraint) — §10 і ADR 0008 |
| **Q3** гонки позицій | **Advisory lock на пайплайн** (`pipelineStagesLock`, новий простір **6137**) першим оператором batch `$transaction([lock, statement], { isolationLevel: ReadCommitted })`; другий оператор бере свіжий снапшот після lock-а (патерн CRM-006 S1–S3). Lock беруть **усі записи стадій**: create (включно зі вставкою на позицію), PATCH (назва — щоб unique не стріляв у raw-операторі), delete (ущільнення), restore, reorder. Ліміт 20, назва, позиція й зсув — у тому самому gated CTE (P5–P7, P16). `SELECT … FOR UPDATE` пайплайна відкинуто: блокує рядок пайплайна для PATCH/DELETE пайплайна (зайва серіалізація) і не прибирає потреби в batch |
| **Q4** ліміт 10 і назва пайплайна | **Advisory lock на воркспейс** (`workspacePipelinesLock`, простір **6037**) + gated CTE для create і restore; PATCH (перейменування) — batch `[lock, pipeline.updateManyAndReturn]`. Лише unique-індекс + `count` в одному операторі недостатньо (P8: 11 активних; снапшот до чужого коміту). Порядок 409 «ліміт → назва» (BR12) і 404 «restore активного» — з **рядка фактів**, який повертає той самий оператор (`found`, `underLimit`, `nameFree`), сервіс мапить їх у фіксованому порядку 404 → ліміт → назва. Частковий unique-індекс назви — запобіжник; його порушення (лише за багу серіалізації) мапиться на ту саму 409 через `isUniqueViolation`, розширений на `P2010` (P13) |
| **Q5** backfill | Чистий SQL **одним оператором** наприкінці міграції: `WITH template(name, type, position) AS (VALUES …), p AS (INSERT INTO pipelines … SELECT w.id, 'Sales' FROM workspaces w WHERE NOT EXISTS (SELECT 1 FROM pipelines x WHERE x.workspace_id = w.id) RETURNING id, workspace_id) INSERT INTO stages … FROM p CROSS JOIN template` (P15), між маркерами `-- crm:backfill-default-pipeline:begin/end`. Ідемпотентний (D13), не воскрешає видалений «Sales», 50k воркспейсів — 4.8 с (таблиці нові й порожні, блокування `workspaces` лише `ACCESS SHARE` на читання). Тест: int-тест витягає блок між маркерами з `migration.sql` і виконує його на тестовій БД над воркспейсами без пайплайнів (саме це — передумова оператора) двічі (§6, I3) |
| **Q6** регістронезалежність | **`citext COLLATE "und-x-icu"`** (як `contacts.email`) + частковий unique через `partialIndexes`: `pipelines_workspace_id_name_active_key (workspace_id, name) WHERE deleted_at IS NULL`, `stages_workspace_id_pipeline_id_name_active_key (workspace_id, pipeline_id, name) WHERE deleted_at IS NULL`. Drift бачить індекс і втрату предиката (CRM-036 S1); `lower()`-індекс drift не бачить (P3) і залежить від locale кластера без явної колації (P14). ICU-колація — вручну в міграції, перевіряє I2. Порівняння в gate — `name = ${name}::citext` (колація колонки). Мапінг: `PIPELINE_NAME_UNIQUE` → `Pipeline name already exists`, `STAGE_NAME_UNIQUE` → `Stage name already exists`; ICU-сортування назв не потрібне (пайплайни — за `createdAt, id`, стадії — за `position`) |
| **Q7** `position` видаленої, I1 у БД, читання без N+1 | Видалена стадія: `position = NULL` (зберігання = відповідь, D9). I1 у БД: deferrable unique (немає дублів) + `CHECK` (активна має позицію ≥ 0); **щільність** (без дір) БД не гарантує — її тримають оператори (кожен перераховує позиції від свіжого снапшоту під lock-ом) і перевіряють int-тести I1 (SQL-інваріант після кожного сценарію). Читання `PipelineView.stages`: `pipeline.findMany` + **один** `stage.findMany({ where: { ...scoped(ws), pipelineId: { in } }, orderBy: [{ pipelineId }, { position }] })` (ADR 0007 п. 3; P17). Узгодженість: позиції читаються одним оператором (I1 у будь-якому снапшоті); розбіжність у часі між рядком пайплайна й стадіями нешкідлива (назва пайплайна могла змінитись між двома SELECT-ами — це еквівалент «читання до/після»), batch-читання в REPEATABLE READ не потрібне |
| **Q8** ADR 0007 для стадій | Складений FK `stages(workspace_id, pipeline_id) → pipelines(workspace_id, id) ON DELETE NO ACTION ON UPDATE NO ACTION` + `@@unique([workspaceId, id])` на `Pipeline` (P13: крос-воркспейс → P2003). **Відхилення від ADR 0007 п. 2 (pre-check):** для стадій «пайплайн активний» перевіряється **в тому самому операторі** (CTE `pipe`), бо оператор змінює позиції й ліміт — окремий pre-read під lock-ом був би можливий, але дав би другий раунд без виграшу. Розрізнення 404: рядок фактів (`pipelineFound`, `stageFound`) з того ж оператора — **без другого раунду**. Для Prisma-шляхів (PATCH стадії, читання) — relation-фільтр `pipeline: { is: scoped(ws) }` у `where` і читання пайплайна лише на шляху помилки (як ADR 0007 п. 2) |
| **Q9** S0 | Метадані relation-полів — **з `prisma/schema.prisma`**: `test/support/prisma-schema-relations.ts` парсить блоки `model X { … }` і бере поля, тип яких — ім'я іншої моделі (`Map<model, Map<field, target>>`); делегат → модель через PascalCase. Без нових залежностей; `Prisma.dmmf` у Prisma 7 (`prisma-client`) не експортується, `runtimeDataModel` — внутрішній `internal/class.ts` («не імпортувати»). Обхід — рекурсивний (§7.1). API: `expectScopedCalls(calls, ws, label, { allowRelations?: Record<'<model>.<field>', string /* обґрунтування */> })`. `expectDeletedInvisible`: `searchText?`/`sorts?` необов'язкові, `paginated?: boolean` (за замовчуванням `true`; `false` лише для списку без `total`; списки CRM-037 пагіновані, тож його не використовують), `getById?: boolean` (стадії не мають `GET :id`). `source-hygiene` сканує ще `prisma/**/*.sql` і `prisma/schema.prisma` |
| **Q10** розбиття PR | **Один PR**, S0 — перші коміти (як CRM-036 Q6), потім DB, потім код. Restore/корзину не виносимо (шаблон ADR 0006 має бути цілісним, обсяг малий — один CTE і один `findMany` на сутність). Резерв: якщо дифф > ~2500 рядків або рев'ю застрягне — S0 cherry-pick-ом в окремий PR |
| **Q11** форма DELETE під CRM-040 | DELETE стадії вже є gated CTE під `pipelineStagesLock` з рядком фактів — CRM-040 додає факт `noDeals` (`NOT EXISTS (SELECT 1 FROM deals d WHERE d.workspace_id = ws AND d.stage_id = target AND d.deleted_at IS NULL)`) у `facts` і умову в `gate`, а записи угод (create/move/restore) беруть **`pg_advisory_xact_lock_shared`** на той самий ключ пайплайна (кілька угод паралельно, видалення стадії — ексклюзивно). DELETE пайплайна в CRM-037 — простий `updateMany` (ADR 0006 п. 3); CRM-040 переводить його на batch `[pipelineStagesLock(p), gated UPDATE з noDeals]`. Складений FK `deals(workspace_id, stage_id) → stages(workspace_id, id)` потребує `@@unique([workspaceId, id])` на `Stage` — **додаємо зараз** (дешево, без даних; інакше CRM-040 мігрує індекс на заповненій таблиці). Таблицю `deals` не створюємо |
| **Q12** константи, модулі, маршрути | Константи — `src/pipelines/pipelines.constants.ts` (`MAX_ACTIVE_PIPELINES = 10`, `MAX_ACTIVE_STAGES = 20`, назви індексів), шаблон — `src/pipelines/default-pipeline.ts` (без Nest-залежностей, його імпортують workspaces/auth/seed). **Один модуль** `PipelinesModule`, два контролери (`PipelinesController` — `workspaces/:workspaceId/pipelines`, `StagesController` — `workspaces/:workspaceId/pipelines/:pipelineId/stages`) і два сервіси. `PUT …/stages/order` не конфліктує з `:stageId` (немає `PUT :stageId`), але оголошується **першим** у контролері; `PATCH …/stages/order` → pipe → 404 `Stage not found` (AC7.9) |

### Уточнення спеки (архітектурні, не рішення користувача)
1. **Дублікати назв у `stages[]` при create пайплайна (AC1.10)**: Zod-перевірка (`toLowerCase()`) + факт `stagesDistinct` у CTE (`count(DISTINCT n::citext) = cardinality`) — суддя БД (ICU), щоб екзотичні збіги (`İ`/`i`) давали 400 `stages`, а не 500.
2. **Позиції після delete→restore пайплайна (AC5.1)**: стадії при видаленні пайплайна не змінюються, тож їхні позиції щільні й після restore (не перераховуються).
3. **AC6.6 `position: 20` → 400**: схема `z.int().min(0).max(19)` (MAX_ACTIVE_STAGES − 1).
4. **`updatedAt` (BR16)**: raw-оператори пишуть `updated_at` **явно** параметром `${now}` (той самий `Date`, що й `deleted_at`) лише для рядка, якого стосується операція; зсуви й reorder `updated_at` не чіпають (Prisma `@updatedAt` у raw SQL не діє — так і треба).
5. **Відповідь create/reorder/restore** будується з рядків, які повернув сам оператор (`json_agg`/`row_to_json`), а не повторним читанням — інакше паралельний запис між оператором і читанням дав би відповідь, що не відповідає виконаній операції.

## 1. Огляд

```
src/pipelines/pipelines.module.ts        NEW  controllers: [PipelinesController, StagesController], providers: [PipelinesService, StagesService, WorkspaceMembershipGuard]
src/pipelines/pipelines.controller.ts    NEW  @Controller('workspaces/:workspaceId/pipelines') @WorkspaceScoped()
src/pipelines/stages.controller.ts       NEW  @Controller('workspaces/:workspaceId/pipelines/:pipelineId/stages') @WorkspaceScoped()
src/pipelines/pipelines.service.ts       NEW  list/get/create/rename/remove/restore
src/pipelines/stages.service.ts          NEW  list/create/update/remove/restore/reorder
src/pipelines/pipeline-statements.ts     NEW  Prisma.sql-будівники gated CTE (§4.2, §4.3) — чисті функції, юніт-тестуються
src/pipelines/pipelines.schemas.ts       NEW  Zod body/query/view
src/pipelines/pipelines.constants.ts     NEW  ліміти, імена індексів
src/pipelines/default-pipeline.ts        NEW  DEFAULT_PIPELINE + хелпери (Q1)
src/common/advisory-locks.ts             CHANGE  +workspacePipelines 6037, +pipelineStages 6137, порядок
src/common/prisma-errors.ts              CHANGE  isUniqueViolation: P2002 | P2010 (P13)
src/workspaces/workspaces.service.ts     CHANGE  CTE + p, s (Q1)
src/auth/auth.service.ts                 CHANGE  вкладений pipelines.create (Q1)
prisma/seed-data.ts                      CHANGE  дефолтний пайплайн для сід-воркспейсів (AC10.11)
src/app.module.ts                        CHANGE  imports += PipelinesModule
prisma/schema.prisma + migrations/<ts>_add_pipelines_and_stages   NEW/CHANGE (database-engineer)

S0 (перші коміти):
test/support/prisma-schema-relations.ts  NEW  relation-метадані з schema.prisma
test/support/prisma-fake.ts              CHANGE  relation select/include/where/data + allowRelations
test/support/prisma-fake.spec.ts         CHANGE  самоперевірка AC0.5
test/support/soft-delete.ts              CHANGE  optional searchText/sorts, paginated, getById
test/unit/source-hygiene.spec.ts         CHANGE  + prisma/**/*.sql, schema.prisma
src/contacts/contacts.service.spec.ts    CHANGE  nit 5
test/companies-isolation.e2e-spec.ts     CHANGE  nit 6 (snapshotContacts)
src/contacts/contacts.controller.ts      CHANGE  nit 7 (Swagger-опис 404)
```

Залежності: `PipelinesController` → `PipelinesService`; `StagesController` → `StagesService`; обидва сервіси → `PrismaService` (делегати `pipeline`, `stage`; `$transaction`, `$queryRaw` — лише через `pipeline-statements.ts`). `StagesService` **не** викликає `PipelinesService` (перевірка пайплайна — в операторі або Prisma-фільтром). `WorkspacesService` і `AuthService` імпортують лише `default-pipeline.ts` (дані + хелпери), не модуль. Guard-и/pipes як CRM-036: `AccessTokenGuard` (401) → `WorkspaceMembershipGuard` (404 W / 403 `@MinRole`) → `UuidOrNotFoundPipe('Pipeline not found')` → `UuidOrNotFoundPipe('Stage not found')` → Zod (400) → сервіс (403 `deleted=only`, 404 пайплайна, 404 стадії, 409).

## 2. API-контракт

База `/v1/workspaces/:workspaceId`, `@WorkspaceScoped()`, `workspaceId` лише з `@CurrentWorkspace()`; помилки — `AllExceptionsFilter`; `Cache-Control: no-store` глобально.

### 2.1 Ендпойнти (12)

| Метод | Шлях | `@MinRole` | Запит | Успіх | Помилки |
| --- | --- | --- | --- | --- | --- |
| GET | `/pipelines` | member (`deleted=only` — admin, сервіс) | query `ListPipelinesQuery` | 200 `PipelineList` | 400, 401, 403, 404 W |
| POST | `/pipelines` | admin | body `CreatePipelineBody` | 201 `PipelineView` | 400, 401, 403, 404 W, **409** (ліміт/назва), 413 |
| GET | `/pipelines/:pipelineId` | member | — | 200 `PipelineView` | 401, 404 W / Pipeline |
| PATCH | `/pipelines/:pipelineId` | admin | body `UpdatePipelineBody` | 200 `PipelineView` | 400, 401, 403, 404 W / Pipeline, **409** |
| DELETE | `/pipelines/:pipelineId` | admin | — | 204 | 401, 403, 404 W / Pipeline |
| POST | `/pipelines/:pipelineId/restore` | admin | — | 200 `PipelineView` | 401, 403, 404 W / Pipeline, **409** |
| GET | `/pipelines/:pipelineId/stages` | member (`deleted=only` — admin) | query `ListStagesQuery` (limit/offset/deleted) | 200 `StageList` (`{ items, total, limit, offset }`) | 400, 401, 403, 404 W / Pipeline |
| POST | `/pipelines/:pipelineId/stages` | admin | body `CreateStageBody` | 201 `StageView` | 400, 401, 403, 404 W / Pipeline, **409**, 413 |
| PUT | `/pipelines/:pipelineId/stages/order` | admin | body `ReorderStagesBody` | 200 `ReorderedStages` (`{ items }`) | 400 (`stageIds`, включно з розбіжністю/застарілим списком), 401, 403, 404 W / Pipeline |
| PATCH | `/pipelines/:pipelineId/stages/:stageId` | admin | body `UpdateStageBody` | 200 `StageView` | 400, 401, 403, 404 W / Pipeline / Stage, **409** |
| DELETE | `/pipelines/:pipelineId/stages/:stageId` | admin | — | 204 | 401, 403, 404 W / Pipeline / Stage, **409** (остання стадія) |
| POST | `/pipelines/:pipelineId/stages/:stageId/restore` | admin | — | 200 `StageView` | 401, 403, 404 W / Pipeline / Stage, **409** |

Порядок: 401 → 404 W → 403 `@MinRole` → 404 malformed `:pipelineId` → 404 malformed `:stageId` (pipes, **перед** `@Body`) → 400 body/query → 403 `deleted=only` → 404 `Pipeline not found` → 404 `Stage not found` → 409 (ліміт → назва; для DELETE стадії — «остання»). Повідомлення 409: `Pipeline limit reached: at most 10 active pipelines`, `Pipeline name already exists`, `Stage limit reached: at most 20 active stages per pipeline`, `Stage name already exists`, `Pipeline must keep at least one stage`.

### 2.2 Zod-схеми

```ts
// src/pipelines/pipelines.schemas.ts
export const PipelineName = plainText({ max: 100 });   // BR1 (trim, 1..100 code points, Cc/Cf крім ZWNJ/ZWJ)
export const StageName = plainText({ max: 100 });
export const STAGE_TYPES = ['open', 'won', 'lost'] as const;
export const StageType = z.enum(STAGE_TYPES);
/** Same rule as UuidOrNotFoundPipe, canonical lower case (CRM-036 design, clarification 2). */
export const UuidField = z.string().refine(isUuidShaped, 'must be a UUID').transform((s) => s.toLowerCase());
// UuidField уже є в contacts.schemas.ts — перенести в src/common/uuid.ts (без зміни поведінки) і імпортувати звідти.

const lowerKey = (s: string) => s.toLowerCase();
export const StageInput = z.object({ name: StageName, type: StageType.default('open') });   // z.object відкидає id/position/pipelineId/deletedAt
export const CreatePipelineBody = z.object({
  name: PipelineName,
  stages: z.array(StageInput).min(1).max(MAX_ACTIVE_STAGES).optional()
    .refine((a) => !a || new Set(a.map((s) => lowerKey(s.name))).size === a.length, 'must not contain duplicate names'),
}).prefault({} as never);                                                     // {} / порожнє / не-JSON → 400 name
export const UpdatePipelineBody = z.object({ name: PipelineName }).prefault({} as never);   // stages/інші ключі відкидаються; без name → 400 name

export const CreateStageBody = z.object({
  name: StageName, type: StageType.default('open'),
  position: z.int().min(0).max(MAX_ACTIVE_STAGES - 1).optional(),            // ≥ n → clamp у кінець (D7), сервер повертає фактичну
}).prefault({} as never);
export const UpdateStageBody = z.object({ name: StageName.optional(), type: StageType.optional() })
  .prefault({} as never)
  .refine((b) => b.name !== undefined || b.type !== undefined, { message: 'must contain at least one of: name, type', path: ['body'] });
export const ReorderStagesBody = z.object({
  stageIds: z.array(UuidField).min(1).max(MAX_ACTIVE_STAGES)
    .refine((a) => new Set(a).size === a.length, 'must not contain duplicates'),   // після lower-case: AC8.6
}).prefault({} as never);

const Deleted = z.enum(['exclude', 'only']).default('exclude').meta({ description: '`only` = trash (admin or owner)' });
export const ListPipelinesQuery = PaginationQuery.extend({ deleted: Deleted });   // limit 1..100 (20), offset (ADR 0005, D5); sort/q відкидаються; масив → 400 deleted
export const ListStagesQuery = z.object({ deleted: Deleted });

export const StageView = z.object({
  id: z.uuid(), pipelineId: z.uuid(), name: z.string(), type: StageType,
  position: z.int().min(0).nullable(),                                         // null лише для видаленої (D9)
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable(),
});
export const PipelineView = z.object({
  id: z.uuid(), name: z.string(), stages: z.array(StageView),                 // активні, за position
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable(),
});
export const PipelineList = pageOf(PipelineView);     // { items, total, limit, offset }
export const StageList = pageOf(StageView);
export const ReorderedStages = z.object({ items: z.array(StageView) });   // PUT order: усі активні (≤ 20), не сторінка
```
Повідомлення 400 починаються з назви поля (`name`, `type`, `position`, `stages`, `stageIds`, `deleted`) — як у CRM-036 (перевірити, що `stages.3.name` форматується як `stages…`).

### 2.3 Приклади

```http
POST /v1/workspaces/7d0c…/pipelines   { "name": "Hiring", "stages": [{ "name": "Applied" }, { "name": "Hired", "type": "won" }] }
→ 201 { "id": "a1…", "name": "Hiring", "stages": [
        { "id": "s1…", "pipelineId": "a1…", "name": "Applied", "type": "open", "position": 0, "createdAt": "…", "updatedAt": "…", "deletedAt": null },
        { "id": "s2…", "pipelineId": "a1…", "name": "Hired",   "type": "won",  "position": 1, … } ],
      "createdAt": "2026-12-14T10:00:00.000Z", "updatedAt": "2026-12-14T10:00:00.000Z", "deletedAt": null }

POST …/pipelines/a1…/stages  { "name": "Interview", "position": 1 }   → 201 { …, "position": 1 }   (Hired → 2)
PUT  …/pipelines/a1…/stages/order  { "stageIds": ["s2…", "s3…", "s1…"] }  → 200 { "items": [ s2@0, s3@1, s1@2 ] }
PUT  …/pipelines/a1…/stages/order  { "stageIds": ["s2…", "s1…"] }  → 400 { "message": ["stageIds: must list every active stage of the pipeline exactly once; reload the stages and retry"] }
DELETE …/pipelines/a1…/stages/s1…  (єдина активна) → 409 "Pipeline must keep at least one stage"
```

### 2.4 Контролери
- `const PIPELINE_ID = new UuidOrNotFoundPipe('Pipeline not found')`, `STAGE_ID = new UuidOrNotFoundPipe('Stage not found')`; `@Param` перед `@Body`.
- `@MinRole('admin')` на всіх записувальних маршрутах; корзина — 403 у сервісі (як CRM-036).
- `@HttpCode(204)` на DELETE, `@HttpCode(200)` на restore і `PUT order`.
- Swagger: `@ApiConflictResponse` для POST/PATCH/restore пайплайна, POST/PATCH/restore/DELETE стадії; опис `PUT order` пояснює 400 «список не дорівнює множині активних стадій; перечитайте й повторіть» (D11) і щільні позиції; опис `POST /pipelines` — 6 стадій за замовчуванням; опис `POST /workspaces` і реєстрації — «створює пайплайн Sales». Класовий `@ApiNotFoundResponse` — `Workspace/pipeline not found`; `Stage not found` — на методах з `:stageId` (урок nit 7).
- `StagesController`: методи в порядку `list`, `create`, **`reorder` (`@Put('order')`)**, `update`, `remove`, `restore`.

## 3. Модель даних (ТЗ для @database-engineer)

### 3.1 Таблиці

`enum StageType { open won lost @@map("stage_type") }`

**`pipelines`**

| Поле (Prisma) | Колонка | Тип | Null | Default | Примітка |
| --- | --- | --- | --- | --- | --- |
| `id` | `id` | `uuid` | ні | `gen_random_uuid()` | PK |
| `workspaceId` | `workspace_id` | `uuid` | ні | — | FK → `workspaces(id)` ON DELETE CASCADE |
| `name` | `name` | `citext` **`COLLATE "und-x-icu"`** | ні | — | `@db.Citext`; колація вручну (P14) |
| `createdAt` / `updatedAt` | `created_at` / `updated_at` | `timestamptz(3)` | ні | `now()` (+ `@updatedAt`) | |
| `deletedAt` | `deleted_at` | `timestamptz(3)` | так | — | `NULL` = активний |

```prisma
@@unique([workspaceId, id])                                                    // ціль складеного FK stages (ADR 0007)
@@unique([workspaceId, name], where: { deletedAt: null }, map: "pipelines_workspace_id_name_active_key")
@@index([workspaceId, createdAt, id])                                          // список: createdAt asc, id asc
@@map("pipelines")
```

**`stages`**

| Поле (Prisma) | Колонка | Тип | Null | Default | Примітка |
| --- | --- | --- | --- | --- | --- |
| `id` | `id` | `uuid` | ні | `gen_random_uuid()` | PK |
| `workspaceId` | `workspace_id` | `uuid` | ні | — | FK → `workspaces(id)` CASCADE; спільне з relation `pipeline` |
| `pipelineId` | `pipeline_id` | `uuid` | ні | — | складений FK (нижче) |
| `name` | `name` | `citext` **`COLLATE "und-x-icu"`** | ні | — | колація вручну |
| `type` | `type` | `stage_type` | ні | `'open'` | |
| `position` | `position` | `integer` | **так** | — | `NULL` ⇔ видалена (`CHECK`) |
| `createdAt` / `updatedAt` / `deletedAt` | … | `timestamptz(3)` | як вище | | |

```prisma
pipeline Pipeline @relation(fields: [workspaceId, pipelineId], references: [workspaceId, id], onDelete: NoAction, onUpdate: NoAction)
@@unique([workspaceId, id])                                                    // ціль майбутнього FK deals (Q11)
// DEFERRABLE INITIALLY IMMEDIATE у міграції вручну (drift цього не бачить, P3) — перевіряє schema.int-spec.
@@unique([workspaceId, pipelineId, position], map: "stages_workspace_id_pipeline_id_position_key")
@@unique([workspaceId, pipelineId, name], where: { deletedAt: null }, map: "stages_workspace_id_pipeline_id_name_active_key")
@@map("stages")
```
Окремих індексів для читання стадій не треба: unique `(workspace_id, pipeline_id, position)` обслуговує «стадії пайплайна за позицією» і референсну сторону складеного FK. Зворотні поля: `Workspace.pipelines`, `Workspace.stages`, `Pipeline.stages`. Prisma генерує `workspaceId_pipelineId_position`/`…_name` unique inputs — **заборонені** (як `workspaceId_email`, ADR 0007 п. 4); коментар у схемі.

### 3.2 Обмеження поза Prisma (вручну в міграції; drift сліпий — I2 перевіряє)
- Колація `"und-x-icu"` на `pipelines.name`, `stages.name`.
- `CREATE UNIQUE INDEX "stages_workspace_id_pipeline_id_position_key"` **замінити** на
  `ALTER TABLE "stages" ADD CONSTRAINT "stages_workspace_id_pipeline_id_position_key" UNIQUE ("workspace_id", "pipeline_id", "position") DEFERRABLE INITIALLY IMMEDIATE;` (ім'я = `map`, інакше drift).
- `ALTER TABLE "stages" ADD CONSTRAINT "stages_position_check" CHECK (("deleted_at" IS NULL) = ("position" IS NOT NULL) AND "position" >= 0);`

### 3.3 Шаблон (BR14) — `src/pipelines/default-pipeline.ts`
```ts
export const DEFAULT_PIPELINE = {
  name: 'Sales',
  stages: [
    { name: 'Lead', type: 'open' }, { name: 'Qualified', type: 'open' }, { name: 'Proposal', type: 'open' },
    { name: 'Negotiation', type: 'open' }, { name: 'Won', type: 'won' }, { name: 'Lost', type: 'lost' },
  ],
} as const satisfies { name: string; stages: readonly { name: string; type: StageType }[] };
/** Parallel arrays for `unnest(${names}::text[], ${types}::stage_type[]) WITH ORDINALITY` (P9). */
export function stageArrays(stages: readonly { name: string; type: StageType }[]): { names: string[]; types: StageType[] };
/** Nested Prisma create for the registration write (P11): `{ name, stages: { create: [{ name, type, position }] } }`. */
export function defaultPipelineNestedCreate(): Prisma.PipelineCreateWithoutWorkspaceInput;
/** Seed (AC10.11): one statement, same SQL shape as the migration backfill, limited to `workspaceIds`. */
export function insertDefaultPipelines(prisma: Pick<PrismaClient, '$executeRaw'>, workspaceIds: string[]): Prisma.PrismaPromise<number>;
```

### 3.4 Міграція `add_pipelines_and_stages`
1. `schema.prisma`: enum, дві моделі, зворотні поля, коментарі (колація вручну, deferrable вручну, `CHECK` вручну, заборона generated unique inputs, складений FK і `NoAction` — як у `Contact`).
2. `pnpm --filter @crm/api db:migrate:dev --name add_pipelines_and_stages --create-only`; правки §3.2; наприкінці — backfill між маркерами:
   ```sql
   -- crm:backfill-default-pipeline:begin (template = src/pipelines/default-pipeline.ts, checked by migrations.int-spec)
   WITH template ("name", "type", "position") AS (
     VALUES ('Lead', 'open'::"stage_type", 0), ('Qualified', 'open', 1), ('Proposal', 'open', 2),
            ('Negotiation', 'open', 3), ('Won', 'won', 4), ('Lost', 'lost', 5)
   ), p AS (
     INSERT INTO "pipelines" ("workspace_id", "name")
     SELECT w."id", 'Sales' FROM "workspaces" w
     WHERE NOT EXISTS (SELECT 1 FROM "pipelines" x WHERE x."workspace_id" = w."id")
     RETURNING "id", "workspace_id"
   )
   INSERT INTO "stages" ("workspace_id", "pipeline_id", "name", "type", "position")
   SELECT p."workspace_id", p."id", t."name", t."type", t."position" FROM p CROSS JOIN template t;
   -- crm:backfill-default-pipeline:end
   ```
   Порядок у файлі: enum → таблиці → індекси/`pipelines_workspace_id_id_key` → constraints → FK → backfill. Жодних DROP. Нічого про `deals`.
3. `migrate dev` (застосувати) → `db:drift` порожній (P3) → `prisma generate` → `build`/`typecheck`.
4. `test/support/db.ts`: `TRUNCATE … stages, pipelines, contacts, companies, …` (явно).
5. Тести БД — I2/I3 (§6): колація, `condeferrable = t` і `condeferred = f`, `CHECK`-визначення, обидва partial unique з `WHERE (deleted_at IS NULL)`, `confdeltype = 'a'` складеного FK, `pipelines_workspace_id_id_key`, `stages_workspace_id_id_key`, 23505 на `Sales`/`sales` і `Продажі`/`ПРОДАЖІ` серед активних (не серед видалених / в іншому воркспейсі), 23503 на стадію з пайплайном іншого воркспейсу, 23514 на активну стадію з `NULL`, cascade при видаленні воркспейсу (AC11.22), перестановка позицій одним `UPDATE` проходить, дубль після оператора — 23505. `migrations.int-spec`: список таблиць і FK (+`pipelines_workspace_id_fkey`, `stages_workspace_id_fkey`, `stages_workspace_id_pipeline_id_fkey NO ACTION`), backfill-блок (AC10.8–10.10, 10.13).
6. Перевірити в CI-образі (`postgres:17-alpine`) — ICU і deferrable поводяться так само (PG ≥ 9 / ICU ≥ PG 10). Якщо ні — стоп, до архітектора.

## 4. Сервіси

### 4.1 Lock-и (`src/common/advisory-locks.ts`)
```ts
export const ADVISORY_LOCK_NS = { ownedWorkspaces: 6006, workspaceMembers: 6032, workspacePipelines: 6037, pipelineStages: 6137 } as const;
/** Pipelines of one workspace: create, rename, restore (MAX_ACTIVE_PIPELINES, active-name uniqueness). */
export function workspacePipelinesLock(prisma, workspaceId): Prisma.PrismaPromise<number>;   // (6037, hashtext(ws::uuid::text))
/** Stages of one pipeline: every stage write (positions, MAX_ACTIVE_STAGES, names). CRM-040: deal writes take it SHARED. */
export function pipelineStagesLock(prisma, workspaceId, pipelineId): Prisma.PrismaPromise<number>;   // (6137, hashtext(ws::uuid::text || ':' || p::uuid::text))
```
**Ключ `pipelineStages`** (security review #2): `hashtext(workspaceId::uuid::text || ':' || pipelineId::uuid::text)`. `pipelineId` береться з path до перевірки, що пайплайн належить воркспейсу; воркспейс уже перевірено guard-ом, тож учасник іншого воркспейсу, що знає чужий UUID пайплайна, отримує інший ключ і не може стати в чергу з письмами чужих стадій (окрім випадкової 32-бітної колізії). CRM-040 (shared-ключ угод) будує ключ тією ж функцією.

**LOCK ORDER** (оновити коментар реєстру): `workspaceMembers` → `ownedWorkspaces` → `workspacePipelines` → `pipelineStages`, не більше одного ключа кожного простору. У CRM-037 жодна транзакція не бере два ключі: створення воркспейсу — лише `ownedWorkspaces` (новий пайплайн невидимий), create пайплайна — лише `workspacePipelines` (нові стадії невидимі). Ключ пайплайна береться з path-id **до** перевірки належності воркспейсу (чужий/неіснуючий id лише на мілісекунди серіалізує з тим самим хешем; даних не розкриває).

Усі batch: `this.prisma.$transaction([lock, statement], { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })` — явний RC з коментарем-посиланням на CRM-006 S1 (снапшот другого оператора — після lock-а).

### 4.2 `PipelinesService`

| Метод | Реалізація | Відповідь / помилки |
| --- | --- | --- |
| `list(ctx, q)` | 403 якщо `only` і не admin (до БД); `pipeline.findMany({ where: scoped(ws, state), orderBy: active ? [{createdAt:'asc'},{id:'asc'}] : [{deletedAt:'desc'},{id:'desc'}], skip, take, select: FLAT })` + `count({ where })` (паралельно) → `withStages` лише для сторінки | `{ items, total, limit, offset }` |
| `get(ctx, id)` | `pipeline.findFirst({ where: { ...scoped(ws), id }, select })` → null → 404 → `withStages` | 200 |
| `create(ctx, b)` | batch `[workspacePipelinesLock(ws), $queryRaw(createPipelineSql(ws, b.name, stageArrays(b.stages ?? DEFAULT_PIPELINE.stages), now))]` → факти: `!underLimit` → 409 ліміт; `!nameFree` → 409 назва; `!stagesDistinct` → 400 `stages`; інакше view з JSON рядків | 201 |
| `rename(ctx, id, b)` | batch `[workspacePipelinesLock(ws), pipeline.updateManyAndReturn({ where: { ...scoped(ws), id }, data: { name: b.name }, select })]` → `isUniqueViolation(PIPELINE_NAME_UNIQUE)` → 409; `[]` → 404 → `withStages` | 200 |
| `remove(ctx, id)` | `pipeline.updateMany({ where: { ...scoped(ws), id }, data: { deletedAt: now } })` → `count !== 1` → 404 (стадії не чіпаються, BR10). Без lock-а: зменшення кількості/звільнення назви не порушує інваріантів | 204 |
| `restore(ctx, id)` | batch `[workspacePipelinesLock(ws), $queryRaw(restorePipelineSql(ws, id, now))]` → `!found` → 404; `!underLimit` → 409 ліміт; `!nameFree` → 409 назва; рядок + активні стадії з того ж оператора | 200 |

`withStages(ctx, pipelines)` — 0 id → без запиту; інакше один `stage.findMany({ where: { ...scoped(ws), pipelineId: { in: ids } }, orderBy: [{ pipelineId: 'asc' }, { position: 'asc' }], select: STAGE_FLAT })` і групування (для корзини пайплайнів — теж активні стадії, AC4.1/BR15).

`createPipelineSql` (форма; усі значення — параметри `Prisma.sql`):
```sql
WITH active AS (SELECT name FROM pipelines WHERE workspace_id = ${ws}::uuid AND deleted_at IS NULL),
input AS (SELECT t.name, t.type, t.ord FROM unnest(${names}::text[], ${types}::stage_type[]) WITH ORDINALITY AS t(name, type, ord)),
facts AS (
  SELECT (SELECT count(*) FROM active) < ${MAX_ACTIVE_PIPELINES} AS "underLimit",
         NOT EXISTS (SELECT 1 FROM active WHERE name = ${name}::citext) AS "nameFree",
         (SELECT count(DISTINCT name::citext) FROM input) = cardinality(${names}::text[]) AS "stagesDistinct"),
p AS (INSERT INTO pipelines (workspace_id, name, created_at, updated_at)
      SELECT ${ws}::uuid, ${name}, ${now}, ${now} FROM facts WHERE "underLimit" AND "nameFree" AND "stagesDistinct"
      RETURNING id, name, created_at, updated_at, deleted_at),
s AS (INSERT INTO stages (workspace_id, pipeline_id, name, type, position, created_at, updated_at)
      SELECT ${ws}::uuid, p.id, i.name, i.type, i.ord - 1, ${now}, ${now} FROM p CROSS JOIN input i
      RETURNING id, pipeline_id, name, type, position, created_at, updated_at, deleted_at)
SELECT f.*, (SELECT row_to_json(p) FROM p) AS pipeline, (SELECT json_agg(s ORDER BY s.position) FROM s) AS stages FROM facts f
```
`restorePipelineSql`: `target` = `pipelines WHERE workspace_id = ws AND id = $id AND deleted_at IS NOT NULL`; `active` — інші активні; факти `found`, `underLimit`, `nameFree` (`active.name = target.name`); `UPDATE pipelines SET deleted_at = NULL, updated_at = ${now} … WHERE gate`; плюс `json_agg` активних стадій цього пайплайна (`stages WHERE workspace_id = ws AND pipeline_id = $id AND deleted_at IS NULL ORDER BY position`).

### 4.3 `StagesService`
Кожен метод з `:pipelineId`, крім читань, — batch `[pipelineStagesLock(p), statement]`.

| Метод | Реалізація | Помилки |
| --- | --- | --- |
| `list(ctx, p, q)` | 403 `only`/member до БД; `assertPipeline` = `pipeline.findFirst({ where: { ...scoped(ws), id: p }, select: { id: true } })` → 404; `stage.findMany({ where: { ...scoped(ws, state), pipelineId: p }, orderBy: active ? { position: 'asc' } : [{ deletedAt: 'desc' }, { id: 'desc' }], skip, take })` + `stage.count({ where })` (паралельно) | `{ items, total, limit, offset }`; 404 Pipeline |
| `create(ctx, p, b)` | `createStageSql` (P5/P6): `pipe` (активний пайплайн ws), `active`, факти `pipelineFound`, `underLimit`, `nameFree`, `at = LEAST(COALESCE(position, n), n)`; `shifted` (`UPDATE … SET position = position + 1 WHERE position >= at AND gate`); `ins` (`INSERT … position = at`) | 404 → 409 ліміт → 409 назва |
| `update(ctx, p, s, b)` | batch `[lock, stage.updateManyAndReturn({ where: { ...scoped(ws), id: s, pipelineId: p, pipeline: { is: scoped(ws) } }, data: pick(b, ['name','type']), select })]`; P2002 `STAGE_NAME_UNIQUE` → 409; `[]` → шлях помилки: `assertPipeline` (404 Pipeline) інакше 404 Stage | 404/404/409 |
| `remove(ctx, p, s)` | `deleteStageSql` (P16): `pipe`, `target` (активна стадія цього пайплайна), факти `pipelineFound`, `stageFound`, `notLast`; один `UPDATE` з `CASE` (цільова: `deleted_at = ${now}`, `updated_at = ${now}`, `position = NULL`; решта з `position > target.position`: `position - 1`). **CRM-040** додає факт `noDeals` | 404 → 404 → 409 «остання» |
| `restore(ctx, p, s)` | `restoreStageSql`: `target` (видалена стадія цього пайплайна), факти `pipelineFound`, `stageFound`, `underLimit`, `nameFree`; `UPDATE … SET deleted_at = NULL, updated_at = ${now}, position = n` | 404 → 404 → 409 ліміт → 409 назва |
| `reorder(ctx, p, b)` | `reorderStagesSql` (P2/P7): `input` з `unnest(${ids}::uuid[]) WITH ORDINALITY`, `pipe`, `active`, факт `ok` (count = cardinality ∧ distinct ∧ ⊆ active); `UPDATE … SET position = ord - 1` (без `updated_at`); `pipelineFound = f` → 404; `ok = f` → 400 `stageIds` (`BadRequestException(['stageIds: must list every active stage of the pipeline exactly once; reload the stages and retry'])`) | 404 → 400 |

Усі оператори: кожне звертання до `pipelines`/`stages` — з `workspace_id = ${ws}::uuid` і явним станом `deleted_at`; пайплайн — завжди через CTE `pipe` (активний, того ж воркспейсу); стадії — `JOIN pipe` або `pipeline_id = ${p}::uuid AND workspace_id = ${ws}::uuid`. Мапер `toStageView(row)` нормалізує JSON-таймстемпи (`new Date(x).toISOString()`).

### 4.4 Зміни поза модулем
- **`WorkspacesService.create`** — CTE з P9 (додаються `p`, `s`; `SELECT … FROM ws` без змін); коментар: «default pipeline is part of the same statement (ADR 0009)». Повідомлення/коди ліміту не змінюються (AC10.4, AC10.5).
- **`AuthService.register`** — `workspace: { create: { name: 'Personal workspace', pipelines: { create: defaultPipelineNestedCreate() } } }` (P11). Мапінг `P2002 → Email is already registered` лишається: інші unique (назви) у свіжому воркспейсі неможливі.
- **`prisma/seed-data.ts`** — після upsert-ів у тій самій транзакції `insertDefaultPipelines(tx, SEED_WORKSPACES.map(w => w.id))` (ідемпотентно: `NOT EXISTS` будь-якого пайплайна).
- **`isUniqueViolation`** — `code ∈ {P2002, P2010}` з тією ж перевіркою `meta.driverAdapterError.cause.constraint.index` (+ U1: P2010 з потрібним індексом → true, P2010 з іншим/без meta → false).
- **`UuidField`** — перенести з `contacts.schemas.ts` у `src/common/uuid.ts` (поведінка та сама).

### 4.5 Гонки (S12)

| Гонка | Механізм |
| --- | --- |
| AC12.1, 12.3 паралельні create стадій | `pipelineStagesLock` → кожен CTE бачить попередній коміт; deferrable unique — запобіжник (P5, P6) |
| AC12.2, 12.10 ліміт 20 / restore vs create | gate `underLimit` під тим самим lock-ом (P6) |
| AC12.4, 12.14 (стадії) однакові назви | gate `nameFree` / P2002 у PATCH під lock-ом |
| AC12.5–12.9 reorder vs create/delete, два reorder, delete vs delete | усе під `pipelineStagesLock`; reorder після create/delete бачить нову множину → 400 (P7: L1 або L2, 0 помилок; без lock-а — deadlock) |
| AC12.11–12.14 (пайплайни) ліміт/назва/restore/rename | `workspacePipelinesLock` для create/restore/rename (P8) |
| AC12.15 delete пайплайна vs create стадії | delete без lock-а (`updateMany`); create стадії перевіряє `pipe` після свого lock-а: або 201 до видалення, або 404. Стадії видаленого пайплайна не змінюються, після restore I1 тримається |
| AC12.16 створення воркспейсів | наявний `ownedWorkspacesLock`; пайплайн — у тому ж операторі (P9) |

## 5. Авторизація та ізоляція
Як CRM-036 §5. T5 для стадій: (1) усі шляхи стадій перевіряють пайплайн `scoped(ws)` (в операторі — CTE `pipe`, у Prisma — `assertPipeline`/relation-фільтр); (2) стадія іншого пайплайна того ж воркспейсу — 404 `Stage not found` (умова `pipeline_id = p`); (3) складений FK — БД-інваріант `stages.workspace_id = pipelines.workspace_id`; (4) reorder з чужою/видаленою/неіснуючою стадією — той самий 400 (не оракул існування, D11), чужі рядки поза `WHERE` не оновлюються; (5) 409 назви — лише в межах воркспейсу/пайплайна (індекси містять `workspace_id`), тіло без id конфліктного запису; (6) lock-ключ з path-id чужого пайплайна нічого не читає й не пише.

## 6. Мапінг AC → тести

Файли: **H1** `test/support/prisma-fake.spec.ts`, **H2** `test/unit/source-hygiene.spec.ts`, **U1** `src/common/prisma-errors.spec.ts`, **U2** `src/pipelines/pipelines.schemas.spec.ts`, **U3** `src/pipelines/pipelines.service.spec.ts`, **U4** `src/pipelines/stages.service.spec.ts`, **U5** `src/pipelines/pipeline-statements.spec.ts`, **U6** `src/pipelines/default-pipeline.spec.ts`, **U7** `src/workspaces/workspaces.service.spec.ts`, **U8** `src/auth/auth.service.spec.ts`, **E1** `test/pipelines.e2e-spec.ts`, **E2** `test/stages.e2e-spec.ts`, **E3** `test/pipelines-isolation.e2e-spec.ts`, **E4** `test/workspace-routes.e2e-spec.ts` (автоматично), **E5** `test/workspaces.e2e-spec.ts` + `test/auth-register.e2e-spec.ts` (розширити), **I1** `test/integration/pipelines-concurrency.int-spec.ts`, **I2** `test/integration/schema.int-spec.ts`, **I3** `test/integration/migrations.int-spec.ts`, **I4** `test/integration/default-pipeline.int-spec.ts`, **I5** `test/integration/workspace-limit.int-spec.ts`, **I6** `test/integration/seed.int-spec.ts`.

| AC | Рівень | Де |
| --- | --- | --- |
| AC0.1–0.5 сторож relation + самоперевірка | unit | H1 (кожна форма порушення → `toThrow(/relation/)`, легальні форми проходять, `allowRelations` без обґрунтування → провал хелпера; парсер схеми: `Contact.company → Company`, `Pipeline.stages → Stage`, невідоме поле — не relation) |
| AC0.6 наявні сервіс-спеки | unit | `companies/contacts.service.spec.ts` без змін продакшн-коду |
| AC0.7 count/aggregate/updateMany/raw | unit | H1 |
| AC0.8 nits 4–7, 9 | unit + e2e + review | H1 (JSDoc), `contacts.service.spec.ts`, `companies-isolation.e2e-spec.ts`, `/docs-json` у `contacts.e2e-spec.ts`, H2 (`.sql`/`.prisma`) |
| AC0.9 S0 першим | гейти | після S0-коміту `test` ≥ 856, `test:e2e` ≥ 615, OpenAPI без змін, крім nit 7 |
| AC1.1–1.3, 1.6, 1.7, 1.15 create happy/шаблон/порядок/інваріант | e2e | E1 |
| AC1.4, 1.10, 1.11 валідація (повні матриці, Cc/Cf, `stages[]`) | unit + e2e | U2 (+ по 1–2 кейси в E1) |
| AC1.5, 1.8, 1.9 409 назва/ліміт/порядок | e2e + unit | E1 (кирилиця, регістр), U3 (порядок фактів: ліміт → назва; `stagesDistinct=f` → 400) |
| AC1.12, 1.13 mass assignment, ролі | e2e | E3 (T6/T7), E1 |
| AC1.14 атомарність | integration | I4 (fault-тригер на маркерну назву пайплайна: ні пайплайна, ні стадій) |
| AC2.1–2.9 читання | e2e + unit | E1, U3 (`withStages`: один `stage.findMany`, 0 id → без запиту) |
| AC3.1–3.7 rename | e2e + unit | E1 (знімок), U3 (P2002 лише для `PIPELINE_NAME_UNIQUE`, інший → rethrow; lock першим у batch) |
| AC4.1–4.7 delete | e2e | E1 (знімок стадій до/після) |
| AC5.1–5.11 restore/корзина | e2e + unit | E1 (round-trip, 409 і стан «лишився видаленим»), U3 (факти: 404 → ліміт → назва) |
| AC6.1–6.5, 6.15, 6.16 create стадії/позиції/`updatedAt` сусідів | e2e | E2 (знімок `updatedAt` зсунутих) |
| AC6.6–6.8, 6.14 валідація/mass assignment | unit + e2e | U2, E2, E3 |
| AC6.9–6.13 409/404/ролі | e2e + unit | E2, U4 |
| AC7.1–7.11 список/PATCH/`order` як id/немає `GET :id` | e2e + unit | E2, U2, U4 (шлях помилки PATCH: 404 Pipeline vs Stage) |
| AC8.1–8.14 reorder | e2e + unit + integration | E2 (усі розбіжності — однакове тіло 400, знімки), U2 (форма/дублікати/регістр), U5 (gate), I2 (перестановка одним `UPDATE`) |
| AC9.1–9.14 delete/restore стадії, корзина | e2e | E2 |
| AC10.1, 10.6, 10.7 `POST /workspaces` | e2e + unit | E5, U7 (CTE містить `p`/`s`, масиви = `DEFAULT_PIPELINE`) |
| AC10.2 реєстрація | e2e + unit | E5, U8 (`data` містить `defaultPipelineNestedCreate()`) |
| AC10.3 атомарність воркспейсу/реєстрації | integration | I4 (deferred constraint trigger, маркер назви воркспейсу / email; лічильники 5 таблиць до/після) |
| AC10.4, 10.5, AC12.16 ліміт і гонка воркспейсів | integration | I5 (+ «рівно один Sales із 6 стадіями в кожному», без осиротілих рядків) |
| AC10.8–10.10 backfill | integration | I3 (блок між маркерами з `migration.sql`: 3 воркспейси без пайплайнів, один без членів, один з видаленим пайплайном; двічі; знімок компаній/контактів) |
| AC10.9 ідемпотентність | integration | I3 (другий прогін — 0 рядків; повторний `migrate deploy` — наявний тест) |
| AC10.11 seed | integration | I6 |
| AC10.12 drift | гейт | `pnpm db:drift`; I3 — немає таблиці `deals` |
| AC10.13 один шаблон | integration + unit | I4: стадії з `POST /pipelines` без `stages`, `WorkspacesService.create`, `register`, backfill-блоку і seed порівнюються з `DEFAULT_PIPELINE`; U6: `VALUES` у `migration.sql` (розбір між маркерами) = `DEFAULT_PIPELINE` |
| AC11.1–11.8, 11.10–11.18 T1–T10, T5, multi, колишній член | e2e | E3 (`snapshotPipelines`/`snapshotStages` — усі колонки, включно з видаленими) |
| AC11.9 БД-інваріант | integration + e2e | I2 (23503), E3 `afterAll`: `SELECT count(*) FROM stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE p.workspace_id <> s.workspace_id` = 0 |
| AC11.19 сторож маршрутів, Swagger | e2e | E4 + E1 (`/docs-json`: 12 операцій, 409 там, де треба) |
| AC11.20 `expectDeletedInvisible` | e2e | E1 (`/pipelines`, `paginated` за замовчуванням: `limit=100` у запитах корзини), E2 (`/pipelines/P/stages`, `getById: false`, `patchBody: { name: 'x' }`) |
| AC11.21 сторож Prisma | unit | U3, U4 (`guardedPrisma({ pipeline, stage }, { allow: { $transaction, $queryRaw } })` + `expectScopedCalls` усіх модельних викликів, включно з relation-фільтром і шляхами помилок), U5 (кожен будівник: `ws`/`p` у `.values`, у `.sql` немає інтерполяції, `workspace_id =` для кожної таблиці) |
| AC11.22 cascade | integration | I2 |
| AC12.1–12.15, 12.17 гонки | integration | I1 (сервіси напряму + `createTestPrisma()`, `Promise.allSettled`, ≥ 10 повторів, SQL-перевірка I1–I5 після кожного прогону, будь-що крім `Conflict/NotFound/BadRequestException` = провал) |
| AC13.x | — | CRM-040 |

## 7. Тест-підтримка

### 7.1 S0: `prisma-fake.ts`
- `prisma-schema-relations.ts`: `loadRelations(schemaPath = 'prisma/schema.prisma')` — `/^model (\w+) \{([\s\S]*?)^\}/gm`, у тілі рядки `^\s+(\w+)\s+(\w+)(\[\])?\??\b` → relation, якщо тип ∈ множині моделей. Кеш у модулі. Ключ делегата `pipeline` → модель `Pipeline`.
- Обхід `args` (рекурсивно, з поточною моделлю): `select`/`include` — ключ-relation (або `_count.select.<relation>`) → провал, якщо to-many без scoped `where` (AC0.3) і не в `allowRelations`; to-one (`include: { company: true }`) — завжди провал без `allowRelations`; спуск у вкладені `select`/`include` з моделлю-ціллю. `where` — `AND`/`OR`/`NOT` (об'єкт або масив) і ключі-relation (`is`, `isNot`, `some`, `none`, `every` або прямий об'єкт): вкладений фільтр має містити `workspaceId === ws` і, для soft-delete моделі (має поле `deletedAt` за схемою), `deletedAt ∈ { null, { not: null } }`. `data` — ключ-relation з `connect|connectOrCreate|create|createMany|update|upsert|set|disconnect` → провал (AC0.4).
- Повідомлення: `${label}: prisma.${model}.${method}: relation "${field}" in ${where|select|include|data} is not scoped`.
- Перевірки — `throw new Error`, як у CRM-036 (H1 через `toThrow`).

### 7.2 Інше
- `test/support/tenancy.ts`: `snapshotPipelines`, `snapshotStages` (усі колонки, `orderBy: { id: 'asc' }`, включно з видаленими).
- `test/support/fault-injection.ts`: `installStageFault(prisma)` / `uninstallStageFault(prisma)` — `CREATE OR REPLACE FUNCTION crm_test_stage_fault()` + `CREATE CONSTRAINT TRIGGER crm_test_stage_fault AFTER INSERT ON stages DEFERRABLE INITIALLY DEFERRED FOR EACH ROW` (`RAISE`, якщо назва пайплайна/воркспейсу = `'fault-injection'` або email власника воркспейсу починається з `fault-`). Тест знімає тригер в `afterAll` (і `finally`). Int/e2e запускаються послідовно (`fileParallelism: false`), маркер не зачіпає інші дані.
- I1 — як CRM-036 §7.3. Перевірка інваріантів одним SQL: `GROUP BY pipeline_id HAVING count(*) <> max(position)+1 OR count(DISTINCT position) <> count(*) OR min(position) <> 0` (I1), активні пайплайни без активних стадій (I2), ліміти (I3/I4), `GROUP BY lower(name)` (I5).

## 8. План задач

Після кожного кроку — `build`, `typecheck`, `lint`, `test`; після 1, 3, 9–12 — ще `test:e2e`; після 2 — `db:drift`.

**S0 — перші коміти, без коду пайплайнів (@backend-developer):**
1. `prisma-schema-relations.ts` + розширення `expectScopedCalls` (§7.1) + H1 (AC0.1–0.5, 0.7); nits AC0.8 (JSDoc `recordingDelegate`, `contacts.service.spec.ts`, `snapshotContacts` у `companies-isolation`, Swagger 404 контактів, H2 для `.sql`/`.prisma`); `expectDeletedInvisible` — нові опції (поведінка для companies/contacts незмінна). Гейти, числа тестів ≥ 856 / 615. Коміт(и) `test(api): … [CRM-037] S0`.

**Пайплайни:**
2. **[DB] @database-engineer** — §3: схема, міграція з ручними правками §3.2 і backfill-блоком §3.4, `db:drift` порожній, `resetDatabase`, I2 (усе з §3.4.5), I3 (таблиці/FK + backfill-блок). Стоп і до архітектора, якщо CI-образ поводиться інакше, ніж P1–P4/P14.
3. **[BE] @backend-developer** — `default-pipeline.ts` + U6; `WorkspacesService.create` (CTE), `AuthService.register` (вкладений create), seed; U7, U8; E5 (AC10.1, 10.2), I4 (fault injection для воркспейсу/реєстрації, AC10.13 для цих шляхів), I5, I6. Наявні тести ліміту/реєстрації — без зміни очікувань.
4. **[BE]** `advisory-locks.ts` (+2 простори, порядок), `isUniqueViolation` (P2010) + U1, `UuidField` у `common/uuid.ts`.
5. **[BE]** `pipelines.constants.ts`, `pipelines.schemas.ts` + U2 (повні матриці BR1–BR7, BR17, `deleted`).
6. **[BE]** `pipeline-statements.ts` + U5 (будівники `Prisma.sql`: значення лише параметрами).
7. **[BE]** `PipelinesService` + U3 (сторож, факти → помилки, `withStages`).
8. **[BE]** `StagesService` + U4.
9. **[BE]** контролери, модуль, `AppModule`, Swagger; E4 зелений.
10. **[BE]** E1, E2 (CRUD, позиції, reorder, корзини, `expectDeletedInvisible`, `/docs-json`).
11. **[BE]** E3 (T1–T10, T5, ролі, multi, колишній член, SQL-інваріант) + `snapshotPipelines/Stages`.
12. **[BE]** I1 (усі гонки S12, ≥ 10 повторів); I4 — AC1.14 і AC10.13 для `POST /pipelines`.
13. **[BE]** README: розділ «Pipelines and stages» (маршрути, ролі, дефолтний Sales, позиції/reorder/400 застарілого списку, ліміти, корзина).
14. **[Docs] @tech-writer** (після merge) — скіл `tenant-isolation`: relation-сторож S0, lock + gated CTE для впорядкованих колекцій (ADR 0008), рядок фактів; `api-contract`: списки без пагінації для обмежених колекцій, `PUT …/order`.

## 9. Нові залежності
Немає. Нових preview-фіч Prisma немає (`partialIndexes` уже ввімкнено).

## 10. Ризики та альтернативи

| # | Ризик | Пом'якшення |
| --- | --- | --- |
| R1 | `DEFERRABLE`, `CHECK`, ICU-колацію drift не бачить (P3): майбутня міграція може їх загубити | I2 перевіряє `condeferrable`, `pg_get_constraintdef`, колацію; коментар у схемі «не прибирати» |
| R2 | Batch-транзакції (lock + оператор) — транзакційний шлях adapter-pg (CRM-027) на кожному записі конфігурації воронки | Той самий клас, що прийнятий у CRM-006/032 (без коду застосунку між операторами, lock мілісекунди, `idle_in_transaction_session_timeout`); записи конфігурації рідкісні (admin+). Остаточно закриє CRM-027 |
| R3 | Raw SQL поза типізацією й поза делегатним сторожем | Будівники в одному файлі як чисті функції `Prisma.sql` (U5: параметри, `workspace_id` для кожної таблиці), I1/E3 проти реальної БД, рев'ю SQL — обов'язковий пункт code review |
| R4 | Хтось змінить `isolationLevel` або злиє lock з оператором (P5/P8 — гонки повертаються) | Явний `ReadCommitted` + коментар; I1 падає при регресії |
| R5 | `P2010`/`P2002` meta — внутрішня форма Prisma | Одна функція `isUniqueViolation` + U1; при апгрейді Prisma — перезапуск 409-тестів (як CRM-036 R1) |
| R6 | Backfill на великій БД тримає транзакцію міграції (P15: 50k — 4.8 с) | Таблиці нові; у M7 обсяги малі; для великих — розбиття на пакети окремим скриптом (поза скоупом) |
| R7 | `citext` порівнює через lower-case: `Straße` ≠ `STRASSE`, а JS-перевірка дублікатів у `stages[]` може розійтись з ICU | Прийнято (як email); суддя — факт `stagesDistinct` у БД (уточнення 1) |
| R8 | Щільність позицій (без дір) не гарантована БД — лише операторами | Усі позиційні записи — 4 оператори в одному файлі під lock-ом; I1 перевіряє SQL-інваріант після кожної гонки; deferrable unique + `CHECK` ловлять дублі й NULL у активних |
| R9 | Видалений воркспейс під час запису (CRM-034) → P2003 → 500 | Як CRM-036 R7 |
| R10 | Реєстрація стала на 2 INSERT довшою | Неістотно (P11: один INSERT на 6 стадій) |

**Відкинуті альтернативи (Q2/Q3):**
- *Частковий unique-індекс позицій* — не відкладається, ламає перестановку й зсув одним оператором (P1).
- *Два оператори (позиції → від'ємні, потім → фінальні) з частковим індексом* — працює в batch, але: подвоєння записів, `CHECK position >= 0` неможливий, складніший gate (другий оператор має знати, що перший пройшов). Відкинуто на користь deferrable constraint.
- *Без унікального індексу позицій, лише lock* — найпростіше, але I1 тримається тільки дисципліною коду; deferrable constraint коштує одного ручного рядка в міграції.
- *Exclusion constraint `WHERE deleted_at IS NULL DEFERRABLE`* — drift вимагає `CREATE UNIQUE INDEX` (P3), Prisma його не описує.
- *Дробові/розріджені позиції (`position numeric`, вставка між сусідами)* — суперечить спеці (щільні 0..n-1, D7) і все одно потребує серіалізації для ліміту.
- *`SELECT … FOR UPDATE` рядка пайплайна* — блокує PATCH/DELETE пайплайна, не дає переваги над advisory lock-ом.
- *Ледаче створення дефолтного пайплайна при першому читанні* — відхилено в brief (гонки, читання зі змінами).

## 11. ADR
- [`0008-ordered-child-collections.md`](../../adr/0008-ordered-child-collections.md) — accepted: позиції `NULL` для видалених + не-частковий `UNIQUE … DEFERRABLE INITIALLY IMMEDIATE` + `CHECK`; кожен запис колекції — batch `[advisory lock батька, gated CTE]` у RC; помилки — з рядка фактів того ж оператора; реєстр lock-ів і порядок.
- [`0009-default-workspace-data.md`](../../adr/0009-default-workspace-data.md) — accepted: дефолтні дані воркспейсу створюються тим самим атомарним записом, що й воркспейс (CTE / вкладений create), з одного TS-шаблону; наявні воркспейси — ідемпотентним backfill-оператором у міграції; дефолти — звичайні дані, без повторного авто-створення.

## 12. Питання до користувача
Немає (NEEDS-INPUT не потрібен): варіанти механізму позицій/серіалізації нерівноцінні (P1–P8), рішення продукту прийняті PM/BA. Відкладені рішення користувача, що не блокують: hard delete/purge/retention корзини (як CRM-007/036).
