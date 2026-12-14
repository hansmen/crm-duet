# CRM-037 — log

## [CRM-037] [@product-manager] [DONE] — 2026-12-14

**Що зроблено:**
- Написано `brief.md` для зрізу 3 з 5 майлстоуну 7 (пайплайни, стадії, угоди).
- Розбиття: **CRM-037** — пайплайни + стадії (M/L); новий **CRM-040** — угоди (L, залежить від CRM-037). У BACKLOG додано рядок CRM-040, оновлено CRM-037, CRM-038 тепер залежить від CRM-040, «наступний вільний ID» = CRM-041.
- Дефолти продукту: дефолтний пайплайн «Sales» (Lead, Qualified, Proposal, Negotiation, Won, Lost) створюється з воркспейсом (і при реєстрації) + backfill існуючих; тип стадії `open|won|lost`, статус угоди похідний від типу стадії; конфігурація воронки admin+, угоди member+ (delete/restore admin+); позиції щільні, reorder повним списком `stageIds` одним оператором/batch; пайплайни й стадії soft-deletable (ADR 0006), стадію/пайплайн з активними угодами видалити не можна (409, перевірку додає CRM-040); сума — ціле в мінорних одиницях + валюта ISO 4217 (обов'язкова при сумі), без конвертації й агрегатів; переміщення угоди — один умовний UPDATE у межах одного пайплайна; історії переміщень немає (CRM-039); ліміти 10 пайплайнів / 20 стадій (дефолт).
- Перший крок CRM-037 (S0): борг CRM-036 — `expectScopedCalls`/`guardedPrisma` мають ловити relation `select`/`include` і вкладені relation-фільтри без `workspaceId`; дрібні nits code review.

**Артефакти:** `docs/work/CRM-037-deals-pipelines/brief.md`, `docs/team/BACKLOG.md`, `docs/team/STATUS.md`.
**Перевірки:** код не змінювався; тести не запускались (лише документація). Гілку не перемикав, не комітив.
**Ризики:** транзакції (CRM-027: reorder, створення воркспейсу з пайплайном — один оператор/batch); гонки позицій стадій; регресія критичного шляху створення воркспейсу/реєстрації; витоки видалених/чужих записів у relation-читаннях (S0); масштаб/переповнення суми.
**Питання до користувача:** NEEDS-INPUT немає; 7 прийнятих дефолтів перелічено в brief.
**Наступний крок:** @business-analyst — spec.md для CRM-037 (CRM-040 — окремий spec пізніше).

## [CRM-037] [@business-analyst] [DONE] — 2026-12-14

**Що зроблено:** `spec.md` для CRM-037 (пайплайни + стадії; угоди — CRM-040): S0 (борг CRM-036: сторож relation select/include/вкладені фільтри/вкладені записи + самоперевірка, nits), S1-S5 пайплайни, S6-S9 стадії (create/позиція, PATCH, reorder, delete/restore/корзина), S10 дефолтний «Sales» (воркспейс, реєстрація, backfill, seed), S11 ізоляція T1-T10 (T5 стадія чужого пайплайна/воркспейсу), S12 гонки, S13 відкладені правила CRM-040.
**Ключові дефолти:** назви унікальні ci серед активних → 409; ліміти 10/20 (409, ліміт перед назвою); restore стадії в кінець; position>n → clamp; reorder: будь-яка розбіжність → 400 `stageIds`; остання стадія не видаляється (409); create пайплайна без `stages` = 6 стадій шаблону; списки без пагінації; updatedAt не змінюється побічними зсувами позицій; backfill за відсутністю будь-яких пайплайнів у воркспейсі.
**Артефакти:** `docs/work/CRM-037-deals-pipelines/spec.md`, `STATUS.md`. Код не змінювався, гілку не перемикав, не комітив.
**Ризики:** атомарність воркспейс+пайплайн+стадії (CRM-027), unique-індекс позицій при reorder, гонки позицій/лімітів, регресія реєстрації.
**NEEDS-INPUT:** немає. **Наступний крок:** @solution-architect (Q1-Q12 у spec).

## [CRM-037] [@solution-architect] [DONE] — 2026-12-14

**Що зроблено:** `design.md` — відповіді Q1–Q12, API-контракт 12 маршрутів (Zod, порядок помилок, Swagger), модель даних для @database-engineer (ручні правки міграції, backfill-блок з маркерами), сервіси з SQL-формами gated CTE, гонки S12, мапінг AC → тести (H/U/E/I), план S0 → DB → BE (14 кроків), ризики R1–R10 і відкинуті альтернативи. ADR 0008 (впорядковані дочірні колекції) і ADR 0009 (дефолтні дані воркспейсу) — accepted.

**Ключові рішення:**
- Позиції: `position NULL` для видаленої стадії + **не-частковий `UNIQUE (workspace_id, pipeline_id, position) DEFERRABLE INITIALLY IMMEDIATE`** + `CHECK (deleted_at IS NULL) = (position IS NOT NULL) AND position >= 0`; reorder/вставка зі зсувом/ущільнення — **один оператор** (частковий unique-індекс ламає перестановку — spike P1).
- Серіалізація: batch `$transaction([advisory lock, gated CTE], ReadCommitted)`; нові простори lock-ів `workspacePipelines` 6037 (create/rename/restore пайплайна) і `pipelineStages` 6137 (усі записи стадій); порядок 6032 → 6006 → 6037 → 6137. Помилки (404/409/400) — з рядка фактів того ж оператора, без другого раунду.
- Дефолтний «Sales»: `POST /workspaces` — +2 CTE в наявному операторі; реєстрація — вкладений Prisma create (`pipelines.create.stages.create`); seed — той самий SQL, що backfill; шаблон один — `src/pipelines/default-pipeline.ts`; backfill — один ідемпотентний оператор у міграції (`NOT EXISTS` будь-якого пайплайна).
- Назви: `citext COLLATE "und-x-icu"` + частковий unique (`partialIndexes`), а не `lower()` (drift не бачить expression-індекс; `lower` під `C` — лише ASCII). `isUniqueViolation` розширити на `P2010` (raw-оператори).
- Один `PipelinesModule`, 2 контролери/2 сервіси; raw SQL — лише в `pipeline-statements.ts` (чисті `Prisma.sql`-будівники); `@@unique([workspaceId, id])` на `Stage` уже зараз (ціль FK угод CRM-040).
- S0: relation-метадані зі `schema.prisma` (парсер у `test/support`), рекурсивний обхід select/include/where/data, `allowRelations` з обґрунтуванням; `expectDeletedInvisible` — опції `paginated`/`getById`.
- Один PR, S0 — перші коміти; restore/корзина в скоупі.

**Spike-и:** PG 16.15, Prisma 7.10.1 + adapter-pg, scratch-БД `crm_spike_037` (створена й **видалена**), клієнт згенеровано в scratchpad (видалено). P1–P17 у design §0: deferrable vs частковий індекс, drift (сліпий до DEFERRABLE/CHECK/колації/expression-індексу), гонки з/без lock-а (без lock-а: 23505, deadlock, ліміт 11/10), CTE воркспейсу з пайплайном, fault injection (AFTER ROW і deferred constraint trigger), вкладений create реєстрації (`tsc` strict OK), форма P2010, citext/ICU на `C.UTF-8`, backfill (ідемпотентний, 50k воркспейсів — 4.8 с). Dev `crm`/`crm_test` не чіпались.

**Артефакти:** `docs/work/CRM-037-deals-pipelines/design.md`, `docs/adr/0008-ordered-child-collections.md`, `docs/adr/0009-default-workspace-data.md`, `docs/team/STATUS.md`, цей лог. Код не змінювався; гілку не перемикав, не комітив.
**Перевірки:** лише spike-и (продуктові гейти не запускались — змін коду немає).
**Ризики:** drift сліпий до ручних обмежень (I2 перевіряє); batch-транзакції на записах воронки (клас CRM-006, закриє CRM-027); raw SQL поза типізацією (U5 + I1/E3); щільність позицій тримають оператори (I1-інваріант після гонок).
**NEEDS-INPUT:** немає.
**Наступний крок:** @backend-developer — S0 (design §8 крок 1), далі @database-engineer (крок 2), потім @backend-developer (кроки 3–13).

## [CRM-037] [@backend-developer] [DONE] — 2026-12-14 (крок S0)

**Що зроблено (лише S0, design §8 крок 1; AC0.1–0.9):**
- `test/support/prisma-schema-relations.ts` (новий): `parseSchema`/`loadSchemaModels`/`loadRelations` — парсер блоків `model X {…}` зі `schema.prisma` (relation = тип поля є іменем моделі; `fields` для визначення `deletedAt`), кеш, `modelOfDelegate`.
- `test/support/prisma-fake.ts`: `expectScopedCalls(calls, ws, label, { allowRelations? })`. Збережені перевірки CRM-036, плюс рекурсивний обхід: `select`/`include` (будь-яка глибина, `_count.select`) — relation проходить лише як to-many із власним scoped `where`; `where` (AND/OR/NOT будь-якої глибини, `is/isNot/some/none/every`, прямий об'єкт) — вкладений фільтр мусить мати `workspaceId === ws` і (модель із `deletedAt`) `deletedAt` null/`{not:null}`; `data` — будь-який вкладений запис relation (connect/create/…/set/disconnect) = провал. Повідомлення: `<label>: prisma.<model>.<method>: relation "<field>" in <where|select|include|data> is not scoped`. `allowRelations: { 'contact.company': '<обґрунтування>' }` — порожнє обґрунтування або не-relation ключ валить сам хелпер; дозвіл діє лише на це поле (вкладені relation усередині все одно перевіряються). Делегат, якого немає в схемі, — провал. JSDoc `recordingDelegate` — nit 4.
- `test/support/soft-delete.ts`: `expectDeletedInvisible` — `searchText?`, `sorts?`, `paginated?` (default true; false: без `limit`/`total`), `getById?` (default true; false: без GET `/:id`). Поведінка для companies/contacts незмінна.
- Nits: 5 (`contacts.service.spec.ts`: без зайвого `updateManyAndReturn` для list; `create with companyId` повертає рядок із `companyId`), 6 (`companies-isolation.e2e-spec.ts` → `snapshotContacts`), 7 (`contacts.controller.ts`: клас — «Workspace … or contact not found», «company not found» лише на POST і PATCH; OpenAPI перевірено через `/docs-json`), 9 (`source-hygiene.spec.ts` сканує ще `prisma/migrations/**/*.sql` і `prisma/schema.prisma`).
- Самоперевірка в `prisma-fake.spec.ts` (+парсер): ~29 ловців (include/select to-one, depth 2, `_count`, some/none/every/is/isNot/direct, OR/NOT/AND depth 3, connect/create/connectOrCreate/disconnect/set у data, чужий workspace, відсутній deletedAt) і 11 пропусків; `allowRelations`, count/aggregate/groupBy/updateMany(AndReturn), `$queryRaw`/`$executeRaw` без allow.
- Наявні сервіс-спеки companies/contacts/workspaces проходять сторож без `allowRelations` і без послаблень (продакшн-код не змінювався, крім Swagger-декораторів).

**Перевірки (з кореня):** `build` OK; `typecheck` OK; `lint` OK (0 помилок); `test` — 34 файли, **904** тести (було 856); `test:e2e` — 30 файлів, **615** passed + 1 todo.
**Ризики/примітки:** парсер — regex по `schema.prisma` (не підтримує багаторядкові поля й `type`-блоки; у схемі проєкту їх немає). Сторож НЕ перевіряє `orderBy` по relation. Для `Workspace.*` relation потрібен `allowRelations` (у `Workspace` немає `workspaceId`). Нових залежностей немає; гілку не перемикав, не комітив, БД/`generated`/`dist` не чіпав.
**NEEDS-INPUT:** немає.
**Наступний крок:** @database-engineer (design §8 крок 2: схема й міграція пайплайнів/стадій). Коміт S0 (`test(api): … [CRM-037] S0`) робить оркестратор.

## [CRM-037] [@database-engineer] [DONE] — 2026-12-14

**Зроблено (крок 2 плану, design §3, §8):**
- `apps/api/prisma/schema.prisma`: `enum StageType`, моделі `Pipeline`, `Stage` (citext для назв, часткові unique назв серед активних, `@@unique([workspaceId, id])` на обох, складений FK `stages -> pipelines` NoAction, `position Int?`), зворотні поля `Workspace.pipelines/stages`, коментарі про ручні обмеження і заборону generated unique inputs.
- Міграція `apps/api/prisma/migrations/20261214103000_add_pipelines_and_stages/migration.sql` (SQL з `prisma migrate diff --script`, ручні правки): `COLLATE "und-x-icu"` на обох `name`; звичайний unique-індекс позицій замінено на `CONSTRAINT stages_workspace_id_pipeline_id_position_key UNIQUE (...) DEFERRABLE INITIALLY IMMEDIATE`; `stages_position_check`; ідемпотентний backfill «Sales» між маркерами `crm:backfill-default-pipeline:begin/end` (лише воркспейси без жодного рядка в `pipelines`). Жодних DROP, без `deals`.
- Застосовано до dev (`db:migrate`) і test (`db:test:migrate`), клієнт перегенеровано.
- `test/support/db.ts`: `stages, pipelines` у TRUNCATE.
- `schema.int-spec.ts` (I2, 15 тестів): колація/citext, DEFERRABLE (`condeferrable`/`condeferred`), CHECK (обидва напрямки, delete/restore), часткові індекси, 23505 `Sales/sales`, `Продажі/ПРОДАЖІ`, видалена назва вільна, позиції (дубль, від'ємна, NULL у видалених), розворот і зсув одним `UPDATE`, дубль після оператора, 23503 крос-воркспейс, NO ACTION і cascade воркспейсу, enum, resetDatabase.
- `migrations.int-spec.ts` (I3): таблиці/FK оновлено; backfill-блок витягується з `migration.sql` і виконується двічі (3 воркспейси, один без членів, знімок компаній, ідемпотентність), не воскрешає видалений «Sales», пропускає воркспейс з іншим пайплайном, `deals` немає.

**Перевірки (з кореня):** build, typecheck, lint — OK; test 904 OK; test:e2e 634 passed + 1 todo (було 615, +19); `db:drift` — No difference detected.

**Відхилення / ризики:**
- Seed не змінювався: за design §4.4 і §8 крок 3 це `insertDefaultPipelines` у `default-pipeline.ts` (backend). До цього seed-воркспейси в dev-БД без пайплайна (backfill їх покрив лише якщо існували на момент міграції).
- Перевірка в образі `postgres:17-alpine` не виконувалась (лише локальний PG 16.15); CI підтвердить. Перевірка `U6` (рівність VALUES у migration.sql з `DEFAULT_PIPELINE`) — на backend (крок 3); маркери готові.
- Для backfill-тесту int-spec виконує блок через `$executeRawUnsafe` (один оператор, без параметрів).

**Наступний крок:** @backend-developer, крок 3 (`default-pipeline.ts`, `WorkspacesService.create`, `AuthService.register`, seed).

## [CRM-037] [@backend-developer] [DONE] — 2026-12-14 (кроки 3–13)

**Що зроблено (design §8, кроки 3–13):**
- Крок 3: `src/pipelines/default-pipeline.ts` (`DEFAULT_PIPELINE`, `stageArrays`, `defaultPipelineNestedCreate`, `insertDefaultPipelines`) + U6 (VALUES між маркерами в `migration.sql` = шаблон). `WorkspacesService.create`: CTE розширено `p`/`s` (`unnest … WITH ORDINALITY`), один оператор після `ownedWorkspacesLock`. `AuthService.register`: вкладений `pipelines.create`. Seed: `insertDefaultPipelines` у тій самій транзакції. Тести: U7, U8, I4 (fault injection: `POST /pipelines`, `POST /workspaces`, реєстрація; AC10.13 для 5 шляхів), I5 (+гонка 10 створень при ліміті 3: рівно по одному Sales з 6 стадіями), I6 (seed, ідемпотентність, видалений дефолт не воскресає), e2e (AC10.1/10.2/10.4/10.7).
- Крок 4: `advisory-locks.ts` (+`workspacePipelines` 6037, `pipelineStages` 6137, порядок у коментарі), `isUniqueViolation` приймає P2002 і P2010 (+U1), `UuidField` перенесено в `common/uuid.ts`.
- Кроки 5–6: `pipelines.constants.ts`, `pipelines.schemas.ts` (+U2), `pipeline-statements.ts` (6 чистих `Prisma.sql`-будівників: createPipeline, restorePipeline, createStage, deleteStage, restoreStage, reorderStages; усі значення — параметри) + U5.
- Кроки 7–9: `PipelinesService`, `StagesService`, `pipelines.views.ts` (селекти/мапери), `PipelinesController` + `StagesController` (`PUT order` перед `:stageId`), `PipelinesModule`, `AppModule`, Swagger (409 де треба, опис 400 для reorder). Усі записи конфігурації — batch `$transaction([lock, statement], ReadCommitted)`; жодних інтерактивних транзакцій. U3/U4 під `guardedPrisma` + `expectScopedCalls` (включно зі шляхами помилок і relation-фільтром `pipeline: { is: scoped }`).
- Кроки 10–12: `test/pipelines.e2e-spec.ts` (33), `test/stages.e2e-spec.ts` (~43), `test/pipelines-isolation.e2e-spec.ts` (21, T1–T10, T5 стадія чужого пайплайна/воркспейсу, колишній член, multi), `test/integration/pipelines-concurrency.int-spec.ts` (17 сценаріїв AC12.1–12.15, 10–30 повторів, SQL-інваріанти I1–I6 після кожного раунду; перевірено мутацією: без lock-а падає 12 з 17), `test/integration/default-pipeline.int-spec.ts` (4). Підтримка: `test/support/{pipelines,fault-injection}.ts`, `snapshotPipelines/Stages` у `tenancy.ts`, `resetDatabase` знімає fault-тригер.
- Крок 13: README «Pipelines and stages».

**Перевірки (з кореня):** `build` OK; `typecheck` OK; `lint` OK; `test` 39 файлів, **1041** (було 904, +137); `test:e2e` 35 файлів, **758** passed + 1 todo (було 634, +124); `db:drift` — No difference detected. Нових залежностей немає; схему/міграції/`generated`/`dist` не змінював; гілку не перемикав, не комітив.

**Відхилення від design/spec (для рев'ю):**
1. **AC1.11 (масив як тіло `POST /pipelines`)**: 400 є, але повідомлення загальне Zod («expected object, received array»), не «name…» — так само, як у contacts (CRM-036). Тест перевіряє `/object/`.
2. **Рядок результату `insertDefaultPipelines`** повертає кількість рядків фінального INSERT (6 стадій), а не 7 — тест відповідає цьому.
3. `PIPELINE_SELECT`/`STAGE_SELECT` та мапери винесено в `pipelines.views.ts` (щоб `StagesService` не імпортував `PipelinesService`); `pipelines.constants.ts` містить ще й тексти 409.
4. Відповіді create/restore/reorder будуються з рядків того ж оператора (як у design); `GET`-и стадій — Prisma `findMany` без `json`. Таймстемпи з `row_to_json` нормалізуються `new Date().toISOString()`.
5. Тест 'AC11.19' (OpenAPI) лежить у `pipelines.e2e-spec.ts` (рівно 12 операцій зі статусами 2xx/400/401/403/404/409/413 за застосовністю); E4 `workspace-routes.e2e-spec` перебирає нові маршрути автоматично і зелений без змін.
6. `UuidField` перенесено з `contacts.schemas.ts` у `common/uuid.ts`; тест контактів імпортує звідти (поведінка не змінилась).
7. У юніт-спеках U3/U4 `$queryRaw` дозволений через `allow` сторожа й журналюється як окремий запис; перевірка `workspace_id`/параметрів raw SQL — U5.

**Ризики/примітки для QA і рев'ю:** raw SQL у `pipeline-statements.ts` — обов'язковий пункт рев'ю (R3); лог при fault-injection тестах містить очікувані `AllExceptionsFilter` ERROR; перевірки на `postgres:17-alpine` (CI) не виконувались — лише локальний PG 16. Щільність позицій тримають оператори, не БД (I1 перевіряє `invariantViolations` після кожного e2e/int-сценарію).
**NEEDS-INPUT:** немає.
**Наступний крок:** @qa-engineer (матриця AC↔тести — design §6; рекомендовані прогалини для QA: AC9.x/AC12.x на межах, повторний прогін гонок ≥ 30).

## [CRM-037] [@security-reviewer] [CHANGES-REQUESTED] — 2026-12-14

**Що зроблено:** security review диффу `origin/main...HEAD` (head `3e0b358`): raw SQL `pipeline-statements.ts`, CTE `WorkspacesService.create`, `insertDefaultPipelines`, реєстрація, advisory locks 6037/6137, сервіси/контролери/схеми pipelines і stages, `isUniqueViolation` (P2010), міграція з backfill, seed.

**Артефакти:** `docs/work/CRM-037-deals-pipelines/security-review.md`; PR review (COMMENT): https://github.com/hansmen/crm-duet/pull/13#pullrequestreview-6329103209

**Знахідки:** blocker 0 · major 1 · minor 1 · nit 1.
1. **major**: корзини `GET /pipelines?deleted=only` і `GET .../stages?deleted=only` без пагінації і `take` (`pipelines.service.ts:46-55,147-160`, `stages.service.ts:53-62`). Ліміти 10/20 рахують лише активні записи, тому припущення D5 хибне. Цикл create+delete від будь-якого самозареєстрованого owner без обмежень роздуває корзину. Один GET вантажить усе в пам'ять спільного процесу, тож це DoS для всіх тенантів. Виправлення: `PaginationQuery` (limit ≤ 100) або жорсткий `take`; оновити D5/README.
2. **minor**: ключ `pipelineStagesLock` = `hashtext(pipelineId)` з path до перевірки належності. Колишній член, що знає UUID пайплайна, може зі свого ws тримати чужий lock (затримки; у CRM-040 зачепить і запис угод). Виправлення: ключ від `ws || ':' || pipelineId`.
3. **nit**: немає rate limit на не-auth запис (CRM-035).

**Перевірки:** vitest src — 35 файлів, 910 passed; typecheck 0; lint 0; `pnpm audit --prod` — без вразливостей. e2e/integration/сервер не запускались (паралельно QA).

**Ризики:** висновки щодо гонок і T1–T10 базуються на коді та описі тестів, без запуску int/e2e.

**Наступний крок:** @backend-developer — виправити major #1 (і бажано minor #2), потім повторне security review.

## [CRM-037] [@code-reviewer] [APPROVED] — 2026-12-14

**Що зроблено:** code review диффу `origin/main...HEAD` (head коду 3e0b358): S0 relation-сторож і парсер схеми, міграція add_pipelines_and_stages, `src/pipelines/*` (raw SQL усіх 6 будівників: CTE, гейти фактів, щільність позицій при insert-at/delete/restore/reorder), batch-транзакції й порядок lock-ів, зміни в workspaces/auth/common/seed, тести U/E/I (детермінованість гонок, прибирання fault-тригера), Swagger/README, конвенції.
**Вердикт:** APPROVE — blocker 0, major 0, minor 3, nit 7.
- m1 U5 (`pipeline-statements.spec.ts:37-47`) рахує фільтри `workspace_id` сумарно, а не по таблицях/CTE, тож пропущений фільтр маскується (підтверджено пробою).
- m2 S0-сторож (`prisma-fake.ts:146`) пропускає `select: { _count: true }` (підтверджено), `orderBy` по relation не обходить.
- m3 `stagesDistinct` (`pipeline-statements.ts:112`) рахується в колації БД, а не в `und-x-icu` (як записано в design, уточнення 1): якщо libc і ICU розійдуться, буде 500 замість 400 (ризик низький, у пробах розбіжностей не знайдено).
- Nits: ліміти в Swagger захардкоджені; класовий 404 «pipeline not found» висить і на list/create; спека стадій не перевіряє, що lock іде першим; `seedDeletedStage` мертвий код із неправильним JSDoc; тавтологія в AC12.5; source-hygiene не сканує `prisma/*.ts`; обмеження парсера не описані в JSDoc.
**Артефакти:** `docs/work/CRM-037-deals-pipelines/code-review.md`, PR review https://github.com/hansmen/crm-duet/pull/13#pullrequestreview-6329126685, `docs/team/STATUS.md`.
**Перевірки:** build ✅, typecheck ✅, lint ✅ (0), test ✅ 39 файлів / 1041. e2e/integration і сервер не запускались (QA паралельно). Проби — тимчасовий spec (видалено) і read-only запити до dev-БД. Гілку не перемикав, не комітив; код не змінював.
**Ризики:** знахідки m1/m2 стосуються сторожів тестів, а не продакшн-поведінки; SQL зараз коректний.
**Наступний крок:** @orchestrator. Minor-и можна закрити одним комітом у цьому PR або перенести в борг CRM-040.

## [CRM-037] [@qa-engineer] [APPROVED] — 2026-12-14
**Зроблено:** матриця 171 AC → тест (прочитано реальні асерти E1-E3, I1), прогалини закрито новим `apps/api/test/pipelines-qa.e2e-spec.ts` (31 тест: reorder із застарілим/неповним/дубльованим/чужим списком, щільність після delete/restore, ліміти 10/20 і порядок «ліміт → назва», назви без регістру з кирилицею, остання стадія, дефолтний Sales, ролі, однаковий 404, стадії видаленого пайплайна, формат помилки). Evidence на :3100 проти dev-БД.
**Перевірки:** build ✅, typecheck ✅, lint ✅, test 1041 ✅, test:e2e 789 passed + 1 todo ✅, db:drift ✅, `pipelines-concurrency.int-spec` ×3 17/17 ✅.
**Артефакти:** `docs/work/CRM-037-deals-pipelines/qa-report.md`, `apps/api/test/pipelines-qa.e2e-spec.ts` (не закомічено), evidence `https://github.com/hansmen/crm-duet/tree/evidence/CRM-037` (коміт `71ac8c8`, 12 скріншотів). Дані QA в dev-БД видалено, сервер зупинено.
**Дефекти:** blocker/major/minor — 0; info 4 (різне повідомлення 400 для дубліката в reorder; слабкий асерт E2 AC6.9; очікувані ERROR/WARN у лозі; PG 17 не перевірявся).
**Ризики:** `postgres:17` лише в CI.
**Наступний крок:** @security-reviewer ∥ @code-reviewer; оркестратору закомітити `pipelines-qa.e2e-spec.ts`, `qa-report.md`, `log.md`, `STATUS.md`.

## [CRM-037] [@backend-developer] [DONE] — 2026-12-14 (fix round за security/code/QA рев'ю)

**Що зроблено:**
1. **security major #1 (корзини без меж).** Обрано пагінувати **обидва** списки (активні й корзини) обох ресурсів: `ListPipelinesQuery`/`ListStagesQuery` = `PaginationQuery.extend({ deleted })`, відповідь `pageOf(...)` = `{ items, total, limit, offset }`, `findMany(skip, take)` + `count` з тим самим scoped `where` (паралельно). Порядок корзин `deletedAt desc, id desc`, активних без змін (`createdAt, id` / `position`). `withStages` читає стадії лише сторінки (≤ 100 id). Обґрунтування вибору: тип відповіді не залежить від `deleted`, один конверт/схема/Swagger; сторінка за замовчуванням (20) вміщує всі активні (≤ 10/≤ 20), тому для клієнта нічого не ламається (додались ключі `total/limit/offset`). `PUT order` лишається `{ items }` (нова схема `ReorderedStages`). Оновлено spec (конверт, D5 переглянуто, AC2.1/2.7/5.6/7.1/9.12, нові AC5.6a/9.12a), design, README, Swagger (описи, 400 з межами), `expectDeletedInvisible` викликається з `paginated` за замовчуванням (прибрано `paginated: false`).
2. **security minor #2.** `pipelineStagesLock(prisma, workspaceId, pipelineId)`: `hashtext(ws::uuid::text || ':' || pipeline::uuid::text)`; сервіс передає `ctx.workspaceId`. Unit-тест перевіряє текст SQL і значення `[6137, WS, P]` для всіх 5 записів + лок першим у batch. ADR 0008 (наслідки), design (4.1, P5), JSDoc реєстру оновлено.
3. **code m1.** U5: `pipeline-statements.spec.ts` розбирає оператор на CTE/підзапити (балансування дужок) і для КОЖНОГО `FROM|JOIN|UPDATE` pipelines/stages вимагає власний `workspace_id = ?::uuid` і `deleted_at IS [NOT] NULL`, для `INSERT INTO` — `SELECT ?::uuid,`. **Мутація вручну (скриптом): по черзі прибирав кожен з 19 фільтрів `workspace_id =` і 3 вставки `SELECT ${ws}::uuid` у `pipeline-statements.ts` — усі 22 мутації валять тест**; файл відновлено.
4. **code m2.** `prisma-fake.ts`: `_count: true` / `_count: { select: true }` (у select і include) вимагають `allowRelations` для кожної relation моделі; relation у `orderBy` (поле relation або `_count`, на будь-якій глибині, у т.ч. всередині scoped select) — провал без `allowRelations`; JSDoc `expectScopedCalls`. Самоперевірка в `prisma-fake.spec.ts` (+7 негативних, +2 позитивних, +1 allowRelations).
5. **code m3.** `stagesDistinct`: `count(DISTINCT name::citext COLLATE "und-x-icu")` + SQL-коментар; U5 перевіряє фрагмент.
6. **QA I2.** `stages.e2e AC6.9`: прибрано `.catch(() => undefined)`. Виявлено, що причина мовчазної відмови — «other» пайплайн сидувався з `'Won'`, тож create давав 409; тепер `pipelineWith(['Lead'])` і реальний асерт 201 (`WON` в іншому пайплайні, position 1), після delete+create `Lost` — перевірено position 5.
7. **Нітпіки.** Ліміти Swagger з `MAX_ACTIVE_PIPELINES/STAGES`; класовий 404 пайплайнів — лише «Workspace not found», «pipeline not found» — на методах з `:pipelineId`; видалено мертвий `seedDeletedStage`; AC12.5 — прибрано тавтологію `outcomes.size > 0` (коментар, що обидві гілки допустимі); `source-hygiene` тепер сканує `prisma/*.ts` (+ перевірка, що `seed-data.ts` у списку); JSDoc обмежень парсера схеми. Нітпік 3 (lock першим у stages.service.spec) закрито п. 2. QA I1 (різний текст 400 для дубля) — лишено як є.

**Нові тести:** unit — схеми list-запиту (межі limit/offset), пагінація корзин/списків у обох сервісах (skip/take, count з тим самим where, scoped), lock-ключ, U5 потаблично, S0 `_count`/`orderBy`; e2e — AC5.6a і AC9.2a (101 видалений запис: tie за `id desc`, межі limit 1/100, offset, offset=1000000, 400 для `0/101/1.5/abc/-1/1000001/повтор`, 403 member, незалежність активного списку), AC2.1/AC7.1 з конвертом, isolation `total`.

**Файли (apps/api):** `src/common/advisory-locks.ts`; `src/pipelines/{pipelines.schemas,pipelines.service,stages.service,pipelines.controller,stages.controller,pipeline-statements}.ts` і `*.spec.ts`; `test/support/{prisma-fake,prisma-fake.spec,prisma-schema-relations,pipelines}.ts`; `test/{pipelines,stages,pipelines-isolation}.e2e-spec.ts`; `test/integration/pipelines-concurrency.int-spec.ts`; `test/unit/source-hygiene.spec.ts`. Документи: `README.md`, `docs/adr/0008-*.md`, `docs/work/CRM-037-deals-pipelines/{spec,design,log}.md`, `docs/team/STATUS.md`. Міграції/схему не чіпав; БД не створював/видаляв; гілку не перемикав; не комітив.

**Перевірки (з кореня):** `pnpm build` ✅, `typecheck` ✅, `lint` ✅ (0), `test` ✅ 39 файлів / **1065** passed (було 1041), `test:e2e` ✅ 36 файлів / **791** passed + 1 todo (було 789; включає int-spec гонок), `db:drift` ✅ No difference.

**Ризики:** зміна форми відповіді активних списків (додані `total/limit/offset`) — суміжна, але клієнтів (`apps/web`) ще немає. Трьох `ERROR/WARN` у лозі e2e (injected fault, refresh reuse) очікувані. Rate limit/квота записів — CRM-035.

**Наступний крок:** @security-reviewer + @code-reviewer (повторне рев'ю; оркестратору закомітити).

## [CRM-037] [@security-reviewer] [APPROVED] — 2026-12-14 (re-review, fix round)
**Зроблено:** повторне рев'ю `be38832..0c3bfba`. Major #1 (корзини без меж) закрито: `PaginationQuery` (limit 1..100, offset 0..1e6) для обох режимів, `count` з тим самим scoped `where`, повний порядок корзини `deletedAt desc, id desc`, `withStages` лише для сторінки (≤ 2000 рядків стадій). Minor #2 закрито: `hashtext(ws::uuid::text || ':' || p::uuid::text)`, `ws` з auth-контексту, lock першим у batch у всіх 5 записах (create/update/remove/restore/reorder).
**Нове:** minor 2a (залишок, не блокує) — `pipelineId` у ключі контролює атакувальник, `hashtext` детермінований 32-бітний → колізію з ключем чужого пайплайна можна підібрати офлайн (~2^31); рекомендація — lock лише через `... FROM pipelines WHERE workspace_id = ws AND id = p` або `hashtextextended`, у CRM-040; поправити JSDoc «random collision».
**Перевірки:** vitest 1065 ✅, typecheck ✅, lint ✅; e2e/int не запускались (за інструкцією).
**Артефакти:** `security-review.md` → «Re-review (fix round)»; PR review COMMENT.
**Наступний крок:** @orchestrator.

## [CRM-037] [@code-reviewer] [APPROVED] — 2026-12-14 (re-review, fix round)
**Зроблено:** m1 закрито (U5 по CTE/підзапитах; мутаційні проби 16/16 вбито, вижила лише заміна AND→OR — nit), m2 закрито (`_count: true`, `orderBy` relation; companies/contacts сортують лише скаляри — хибних спрацювань немає), m3 закрито (COLLATE "und-x-icu"), nits 1/2/4/6/7 закрито, 3/5 частково; QA I2 закрито. Пагінація активних списків узгоджена з ADR 0005 (п. 1–3, п. 4 не забороняє) і переглянутим D5; `PUT order` — окрема `ReorderedStages`.
**Нові:** 4 nit — U5 не ловить AND→OR; `_count: true` вимагає allow і для to-one; «lock first» не перевіряє `ops[0]` прямо; застарілий JSDoc `stages.service.ts:44`.
**Перевірки:** vitest 1065 ✅, typecheck ✅, lint ✅.
**Артефакти:** `code-review.md` → «Re-review (fix round)»; PR review COMMENT.
**Наступний крок:** @orchestrator (закомітити артефакти рев'ю, CI, merge).
