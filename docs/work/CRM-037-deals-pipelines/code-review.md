# CRM-037 — Code review

- **Рецензент:** @code-reviewer, 2026-12-14
- **PR:** #13 (`feature/CRM-037-deals-pipelines`), head коду `3e0b358` (після нього лише docs-коміт `2ae1e72`)
- **Дифф:** `git diff origin/main...HEAD` — 64 файли, +6936/−275 (S0 `2d84008`, DB `f120daa`, API `3e0b358`)
- **Вхід:** `spec.md`, `design.md` (Q1–Q12, §4, §6, §7, R1–R10), `log.md` (7 відхилень бекенду), ADR 0008/0009, скіли `tenant-isolation`, `api-contract`, `docs/work/CRM-036-contacts/code-review.md`
- **Перевірки (з кореня):** `pnpm build` ✅, `pnpm typecheck` ✅, `pnpm lint` ✅ (0 зауважень), `pnpm test` ✅ **39 файлів / 1041 тест**. `test:e2e`/integration і сервер не запускались (QA паралельно). Без `.only`/`.skip`. Нових залежностей немає.
- **Проби рецензента** (тимчасовий spec, видалено; read-only запити до dev-БД): підтвердили m1 (U5 маскує відсутній фільтр) і m2 (`_count: true` проходить сторож); колація `stagesDistinct` (m3) — розбіжностей на `C.UTF-8` у пробах не знайдено.

## Вердикт: **APPROVE**

Blocker — 0, major — 0, minor — 3, nit — 7. Жодне зауваження не блокує злиття. Minor-и стосуються тестових сторожів (U5, S0) і однієї розбіжності з design (колація факту `stagesDistinct`); їх можна закрити в цьому PR одним невеликим комітом або перенести в борг CRM-040 (там ці ж оператори й сторож розширюються).

## Що зроблено добре

- **Raw SQL (design R3) — коректний і читабельний.** Шість будівників у `pipeline-statements.ts` — чисті функції `Prisma.sql`. Усі значення, включно з лімітами, передаються параметрами. Кожен оператор повертає рівно один рядок фактів (`FROM facts f`), тож `rows[0]!` у сервісах безпечний. Сервіс мапить відмову без другого раунду й у порядку зі спеки (404 → ліміт → назва; 404 → 400 для reorder).
- **Щільність позицій перевірена по кожному оператору:**
  - **insert-at:** `at = LEAST(COALESCE(pos, n), n)`; `shifted` зсуває `position >= at` на +1, `ins` вставляє на `at`. Обидва CTE беруть один снапшот, а deferrable unique перевіряється в кінці оператора. Результат — 0..n.
  - **delete:** `position >= t.position` захоплює й ціль (`NULL`, `deleted_at`, `updated_at`), і хвіст (−1). `CHECK` виконується, бо `deleted_at` і `position` змінюються в одному `UPDATE`. Результат — 0..n−2.
  - **restore:** `position = n` (кінець), під гейтами `underLimit`/`nameFree`. Обидві назви в `JOIN` мають ICU-колацію колонки.
  - **reorder:** гейт `count(active) = count(input)` ∧ distinct ∧ `input ⊆ active` еквівалентний «input = множина активних». Позиції стають `ord − 1`, `updated_at` не змінюється, `json_agg` повертає нові позиції.
  - Пайплайн у кожному операторі перевіряється через CTE `pipe`. Для видаленого пайплайна гейт закритий навіть тоді, коли `ok`/`stageFound` істинні.
- **Batch-транзакції й порядок lock-ів.** Кожен запис має форму `[lock, statement]` з явним `ReadCommitted` і коментарем, чому саме RC. Жодна транзакція не бере двох ключів (стадії — лише 6137, пайплайни — лише 6037), тож цикл очікування неможливий. Реєстр і порядок задокументовано в `advisory-locks.ts`. Ключі хешуються з `::uuid::text`, тому регістр не дає різних ключів. `PipelinesService.remove` без lock-а обґрунтований: він лише зменшує множину.
- **Повторне використання.** Шаблон `DEFAULT_PIPELINE` зберігається в одному місці й ним користуються workspaces CTE, вкладений create реєстрації, `POST /pipelines`, seed і тести. Рівність із `VALUES` міграції доводить U6. `UuidField` перенесено в `common/uuid.ts`, `isUniqueViolation` розширено на P2010 одним рядком і покрито U1. Селекти й мапери винесено в `pipelines.views.ts`, тож `StagesService` не залежить від `PipelinesService`.
- **Відповідь будується з рядків того ж оператора** (create/restore/reorder, design уточнення 5), а таймстемпи нормалізуються в одному місці (`iso()`).
- **Міграція.** Ручні правки (ICU, `DEFERRABLE INITIALLY IMMEDIATE`, `CHECK`) прокоментовано й перевірено в I2. Backfill ідемпотентний (`NOT EXISTS` будь-якого рядка, тож видалений «Sales» не воскресає), стоїть між маркерами й виконується int-тестом. Жодних DROP.
- **Тести гонок детерміновані за результатом.** `Promise.allSettled` + SQL-інваріанти I1–I6 після кожного раунду. Будь-яка відмова, крім 400/404/409, валить тест (`onlyHttp`). Альтернативні допустимі результати (AC12.5/12.7/12.15) розгалужено явно. За log.md мутація без lock-а валить 12 з 17 сценаріїв — переконливо.
- **Fault injection прибирається тричі:** `finally` у кожному тесті, `afterEach`/`afterAll` і `resetDatabase` (на випадок вбитого прогону). Тригер `DEFERRABLE INITIALLY DEFERRED` ловить і рядки, вставлені після стадій (membership у реєстрації). Маркери не перетинаються з даними інших тестів, а `fileParallelism: false` виключає вплив на сусідні файли.
- **S0.** Сторож тепер рекурсивно обходить `select`/`include`/`_count.select`, `where` (AND/OR/NOT будь-якої глибини, is/isNot/some/none/every, прямий об'єкт) і `data`. `allowRelations` вимагає обґрунтування й перевіряє, що ключ справді relation. Невідома модель — провал. Самоперевірка — ~29 ловців і 11 пропусків. Сервіс-спеки companies/contacts/pipelines/stages проходять його без послаблень.
- **Swagger і README.** 12 операцій, 409 там, де треба, опис 400 для застарілого списку reorder, `Stage not found` лише на методах з `:stageId` (урок nit 7 CRM-036 враховано для стадій). README коротко й точно описує маршрути, ролі, ліміти, позиції, конкурентність і дефолтний «Sales».

## Знахідки

### Minor

**m1. U5 перевіряє фільтр `workspace_id` не потаблично, тому відсутній фільтр в одному CTE маскується** — `apps/api/src/pipelines/pipeline-statements.spec.ts:37-47`.
Тест рахує всі `FROM|UPDATE|JOIN <table>`, але порівнює їх із **загальною** кількістю `workspace_id = ?::uuid` в операторі, незалежно від таблиці. Регулярний вираз `${table}?\.?workspace_id` робить `s` необов'язковою й матчить будь-яку таблицю. Проба: у `createStageSql` прибрати `workspace_id = ?` з CTE `active` — тест лишається зеленим (2 фільтри ≥ 2 звертання до `stages`, 2 ≥ 1 до `pipelines`). Перевірка `deleted_at IS (NOT) NULL` так само вимагає лише одного входження на оператор. Design R3 і AC11.21 спираються саме на U5 як сторож raw SQL. Зараз SQL коректний (перевірено вручну, і E3/I1 ганяють його проти БД), але регресію U5 не зловить.
*Пропозиція:* розбити текст на CTE (`/(\w+) AS \(/`) і для кожного CTE/підзапиту, що звертається до `pipelines|stages`, вимагати `workspace_id = ?::uuid` і `deleted_at IS` у тому ж фрагменті. Або дешевше: `toMatchInlineSnapshot()` нормалізованого тексту кожного будівника, щоб будь-яка зміна SQL явно потрапляла в рев'ю.

**m2. S0-сторож пропускає `select: { _count: true }`, а relation в `orderBy` не обходить зовсім** — `apps/api/test/support/prisma-fake.ts:146-152`.
`_count: true` рахує **всі** relation моделі без `workspaceId`/`deletedAt`: наприклад, `company.findMany({ select: { _count: true } })` порахує й видалені контакти. Код перевіряє лише `_count.select`, а для `true` бере `{}` і мовчки пропускає (проба підтверджує). `orderBy: { company: { name: 'asc' } }` теж проходить: це не витік даних, але сортування за видаленим чи чужим рядком (обмеження вже зазначене в log.md S0). Зараз жоден продакшн-виклик цих форм не використовує, тож це прогалина сторожа, а не баг.
*Пропозиція:* `_count: true` (і `_count: { select: true }`) — провал без `allowRelations`, плюс кейс у H1. Обмеження `orderBy` — одним рядком у JSDoc `expectScopedCalls` або обхід `orderBy` з тією ж вимогою, що для `where`.

**m3. Факт `stagesDistinct` рахується в колації за замовчуванням, а не в ICU, як записано в design (уточнення 1)** — `apps/api/src/pipelines/pipeline-statements.ts:112`.
`count(DISTINCT name::citext) FROM input`: `input.name` — це `text` з `unnest` параметра, тому порівняння citext іде в колації БД (`C.UTF-8`, у CI — musl в `postgres:17-alpine`). Унікальний індекс назв стадій використовує `und-x-icu`. Якщо libc і ICU для якогось символу дадуть різний `lower()`, факт пропустить дублікат, індекс спрацює вже в `INSERT` того ж оператора, і вийде P2010 `stages_workspace_id_pipeline_id_name_active_key`. `PipelinesService.writeWithNameConflict` мапить лише `PIPELINE_NAME_UNIQUE`, тож відповідь буде 500 замість 400 `stages`. У пробах на `C.UTF-8` (`İ/i`, `Σ/σ/ς`, `ǅ/ǆ`) розбіжностей не знайдено, тому ризик низький. Але design прямо обіцяє «суддя БД (ICU)», а це не так.
*Пропозиція:* `count(DISTINCT name::citext COLLATE "und-x-icu")`. Додатково в `create` можна мапити `isUniqueViolation(err, STAGE_NAME_UNIQUE)` на 400 `stages: must not contain duplicate names`.

### Nit

1. **Ліміти в Swagger захардкоджені**: `pipelines.controller.ts:34` («At most 10»), `stages.controller.ts:38` («At most 20»). Краще брати їх із `MAX_ACTIVE_PIPELINES`/`MAX_ACTIVE_STAGES`, як уже зроблено в `pipelines.constants.ts` для повідомлень 409.
2. **Класовий `@ApiNotFoundResponse` `PipelinesController`** («…or pipeline not found», `pipelines.controller.ts:43`) потрапляє і на `GET /pipelines`/`POST /pipelines`, де 404 буває лише для воркспейсу. Варто зробити той самий поділ, що для стадій і контактів (урок nit 7 CRM-036): клас — «Workspace not found», «pipeline not found» — лише на методах з `:pipelineId`.
3. **`stages.service.spec.ts:86`** перевіряє лише `ops.length === 2` і RC, але не те, що першим у batch стоїть саме `pipelineStagesLock` (у `pipelines.service.spec.ts` «lock first» є). Варто додати перевірку першого елемента (виклик `$executeRaw` з 6137).
4. **`test/support/pipelines.ts:29-32`**: `seedDeletedStage` ніде не використовується, а його JSDoc («later positions closed up») не відповідає коду. Видалити.
5. **`pipelines-concurrency.int-spec.ts:144`**: `expect(outcomes.size).toBeGreaterThan(0)` — тавтологія (кожен раунд додає один результат). Або прибрати, або прямо написати, що обидві гілки допустимі й не гарантуються. AC12.13 (`:256`) перевіряє клас 409, але не текст ліміту, на відміну від AC12.11.
6. **`source-hygiene.spec.ts`** тепер сканує `.sql` і `schema.prisma`, але не `prisma/*.ts` (`seed-data.ts`, `seed.ts`), які змінено в цьому PR.
7. **Обмеження парсера `prisma-schema-relations.ts`** (regex: `model X {` з одним пробілом, `}` у колонці 0, поле в один рядок, блоки `type`/`view` ігноруються) варто описати в JSDoc `parseSchema`. Зараз їх видно лише з log.md. Захист від тихого пропуску вже є (невідома модель — провал), тож ризик низький.

## Відповідність design/AC (вибірково)

| Пункт | Стан |
| --- | --- |
| 12 маршрутів, коди, порядок помилок (design §2.1) | ✅ `PUT order` оголошено перед `:stageId`; `@Param` перед `@Body`; 204/200 де треба |
| Q1 атомарність дефолтного пайплайна (CTE / вкладений create / seed) | ✅ + I4 fault injection для 3 шляхів, AC10.13 для 5 шляхів |
| Q2/Q3 deferrable unique + lock 6137 на всі записи стадій | ✅ (PATCH стадії — теж під lock-ом) |
| Q4 lock 6037 на create/rename/restore пайплайна, факти в порядку 404 → ліміт → назва | ✅ |
| Q6 citext + ICU, мапінг 409 через `isUniqueViolation` (P2002/P2010) | ✅, крім m3 |
| Q8 `pipeline: { is: scoped }` у PATCH стадії, 404 Pipeline перед Stage лише на шляху помилки | ✅ |
| Q11 `@@unique([workspaceId, id])` на `Stage` під FK угод | ✅ |
| Уточнення 4: `updated_at` пишеться лише для цільового рядка | ✅ (U5 + E2 AC6.15, AC8.11) |
| Відхилення 1–7 з log.md | Прийнятні: (1) як у contacts; (2) задокументовано в тесті; (3)–(7) — покращення структури |

## Що лишається на потім (не блокує)
- CRM-040: факт `noDeals` у `deleteStageSql` і shared-lock 6137 для угод (design Q11). Під час розширення операторів варто одразу закрити m1 (U5 потаблично).
- CRM-027 (батч-транзакції) — без змін; клас ризику R2 прийнято.

## Re-review (fix round)

- Рецензент: `[@code-reviewer]`, 2026-12-14; head `0c3bfba167ed1a6d5033ea53244dc2909439f206`, дифф `be38832..0c3bfba` (26 файлів, +425/−112).
- Перевірки: `pnpm --filter @crm/api exec vitest run` — 39 файлів, **1065 passed**; `pnpm typecheck` — 0; `pnpm lint` — 0. e2e/int не запускались (за інструкцією); нові e2e (AC2.1, AC5.6a, AC7.1, AC9.2a, AC6.9) прочитано.
- **Мутаційні проби U5** (тимчасові правки `pipeline-statements.ts` через `sed`, файл відновлено, `git status` чистий): прибрано `workspace_id = ws` у CTE `active`/`pipeline` createStage, у підзапиті `stages` restorePipeline, у вкладеному `notLast` deleteStage, в `UPDATE stages` createStage і reorder, у `active` createPipeline; прибрано `deleted_at IS [NOT] NULL` у трьох місцях; `ws` → `pipelineId`/`id` у WHERE (3 місця); `SELECT ws` → інший параметр в обох `INSERT` — **16/16 мутацій валять U5**. Вижила лише структурна мутація `workspace_id = ? AND` → `OR` (див. n1).

### Статус попередніх знахідок

| Знахідка | Стан | Коментар |
| --- | --- | --- |
| m1 U5 не потаблично | **закрито** | `fragments`/`tableUses` розбирають оператор на CTE і підзапити з балансуванням дужок; кожне `FROM/JOIN/UPDATE pipelines\|stages` вимагає власний `workspace_id = ?::uuid` і `deleted_at IS [NOT] NULL` у своєму фрагменті (`topLevel` відрізає вкладені групи), `INSERT` — `SELECT ?::uuid,` + кількість `WS` ≥ кількості звертань. Проби вище підтверджують. |
| m2 `_count: true`, `orderBy` | **закрито** | `_count: true` і `_count: { select: true }` вимагають `allowRelations` для кожної relation; `walkOrderBy` обходить масив/об'єкт, рекурсивно, також усередині scoped select. Хибних спрацювань немає: companies/contacts сортують лише скаляри (`{ [sort]: order }`, `{ [sort]: { sort, nulls } }`, `id`) — ключі не є relation, тож `walkOrderBy` їх пропускає; усі спеки companies/contacts зелені. Див. n2. |
| m3 COLLATE | **закрито** | `count(DISTINCT name::citext COLLATE "und-x-icu")` + U5-асерт. Додатковий мапінг `STAGE_NAME_UNIQUE` → 400 не зроблено — опційно, з ICU-колацією гейт і індекс тепер узгоджені. |
| nit 1 ліміти у Swagger | закрито | з `MAX_ACTIVE_PIPELINES/STAGES`. |
| nit 2 класовий 404 | закрито | клас — «Workspace not found», `PIPELINE_NOT_FOUND` — на 4 методах з `:pipelineId`. |
| nit 3 lock першим | частково | Перевіряються 5 викликів `$executeRaw` з `[6137, WS, P]` і `ops.length === 2`, але не те, що `ops[0]` — саме lock (порядок у коді правильний для всіх 5 шляхів, прочитано). Див. n3. |
| nit 4 `seedDeletedStage` | закрито | видалено. |
| nit 5 тавтологія AC12.5 | закрито частково | тавтологію прибрано з коментарем; AC12.13 досі не перевіряє текст ліміту — дрібниця. |
| nit 6 source-hygiene | закрито | `prisma/**/*.ts` + перевірка наявності `seed-data.ts`. |
| nit 7 JSDoc парсера | закрито | |
| QA I2 (E2 AC6.9) | **закрито** | причину знайдено (інший пайплайн мав `Won` → мовчазний 409), тепер реальний асерт 201 `WON`/position 1 і `Lost`/position 5. |

### Пагінація активних списків і ADR 0005 / spec D5

Узгоджено. ADR 0005 п. 4 дозволяв лишити обмежені списки `{ items }`, але й прямо називає додавання `total/limit/offset` нерозривною зміною; рішення пагінувати обидва режими дає один тип відповіді незалежно від `deleted` (Swagger `standardSchema` один на маршрут) — це простіше, ніж умовний конверт. Межі, конверт і `count` з тим самим `where` — через спільні `PaginationQuery`/`pageOf` (без дублювання). Порядок повний (п. 3): активні `createdAt, id` / `position` (унікальна серед активних), корзини `deletedAt desc, id desc` (раніше `id asc` — зміна узгоджена в spec/design/README і тестах). `PUT order` свідомо лишився `{ items }` з окремою схемою `ReorderedStages` — правильно, це не список із запиту. Spec D5 переглянуто з обґрунтуванням, AC2.1/7.1/9.x оновлено, README/design/ADR 0008 синхронні. `withStages` викликається лише для сторінки. `apps/web` не існує — споживачів старого конверта немає; `pipelines-qa.e2e-spec.ts` використовує лише `.items` і малі списки — сумісний.

### Нові знахідки

Blocker — 0, major — 0, minor — 0.

- **n1** (nit) `pipeline-statements.spec.ts` U5: перевірка шукає входження `workspace_id = ?::uuid` у фрагменті, тож заміна `AND` на `OR` у тому ж WHERE (проба: deleteStage, CTE `target`) лишається зеленою. Від цього захищає хіба `toMatchInlineSnapshot` нормалізованого SQL; для навчального проєкту достатньо поточного рівня, можна в CRM-040.
- **n2** (nit) `test/support/prisma-fake.ts:147-152`: `_count: true` вимагає `allowRelations` і для to-one relation (`company.workspace`), яку Prisma не рахує (`_count` — лише to-many). Пересторога, не пропуск; хибних спрацювань у поточному коді немає. Можна фільтрувати `relations` за `rel.list`.
- **n3** (nit) `stages.service.spec.ts:86-95`: «lock first» перевірено опосередковано; точніше — `expect(ops[0]).toBe(h.executeRaw.mock.results[i]!.value)` для кожного batch.
- **n4** (nit) `stages.service.ts:44` JSDoc класу досі пише `[pipelineStagesLock(pipelineId), statement]` — оновити на `(workspaceId, pipelineId)`.
- Про ключ lock-у див. security re-review, minor 2a (детермінований `hashtext` дозволяє підібрати колізію) — рекомендація закрити в CRM-040.

### Що зроблено добре

- Пагінація на спільних примітивах ADR 0005 без нових абстракцій; unit-тести фіксують саме контракт (`count.args == { where: find.args.where }`), а e2e AC9.2a — tie-break на 100 рядках з однаковим `deletedAt` і всі межі.
- U5 тепер справжній сторож raw SQL (16/16 мутацій), і розробник сам прогнав мутації.
- I2: знайдено справжню причину слабкого асерта, а не просто прибрано `catch`.

### Вердикт (fix round): **APPROVE**
