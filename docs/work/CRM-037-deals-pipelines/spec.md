# CRM-037: Пайплайни та стадії (третій CRM-зріз M7) — Specification

- **Автор:** @business-analyst, 2026-12-14
- **Вхід:** `docs/work/CRM-037-deals-pipelines/{brief,log}.md`, `docs/team/BACKLOG.md` (CRM-037, CRM-040), `docs/work/CRM-036-contacts/{spec,design,handoff,code-review}.md`, `docs/work/CRM-007-contacts-companies/spec.md`, скіли `tenant-isolation` (T1–T10) і `api-contract`, ADR 0004–0007, код `apps/api/src/{companies,contacts,workspaces,common,auth}`, `apps/api/test/support/prisma-fake.ts`.
- **Наступний етап:** @solution-architect (`design.md`)
- **Скоуп:** (1) S0 — борг CRM-036 (сторож relation + nits); (2) ресурс **пайплайнів** і вкладений ресурс **стадій** (порядок, тип, reorder); (3) дефолтний пайплайн «Sales» у кожному воркспейсі (новому, персональному при реєстрації, наявному — backfill). **Угоди — CRM-040** (окремий spec); тут лише позначено правила, що стануть перевірними з появою таблиці `deals` (S12).

> **Прийняті дефолти PM (brief CRM-037):** конфігурація воронки (create/update/reorder/delete/restore) — admin+, читання — member+; пайплайни й стадії soft-deletable (ADR 0006), без hard delete/purge; тип стадії `open|won|lost`; позиції щільні; дефолтний пайплайн «Sales» з 6 стадіями; ліміти 10 пайплайнів / 20 стадій; reorder повним списком одним оператором; без інтерактивних транзакцій (CRM-027). У цій спеці вони не переглядаються; уточнення BA — розділ «Відкриті питання», D1–D14.
>
> **Позначення маршрутів.** `W` — воркспейс, де викликач член; `P`, `P2` — пайплайни; `S`, `S2` — стадії. База `/v1/workspaces/:workspaceId` (ADR 0004): пайплайни — `/pipelines[/:pipelineId]`, стадії — `/pipelines/:pipelineId/stages[/:stageId]`, reorder — `PUT /pipelines/:pipelineId/stages/order`. Помилки — формат `AllExceptionsFilter` (`{ statusCode, error, message, path, timestamp }`; `message` для 400 — масив рядків, кожен починається з назви поля). **Порядок перевірок** (як у CRM-036): 401 → 404 (воркспейс, guard) → 403 (`@MinRole`, guard) → 404 (невалідний `:pipelineId`/`:stageId`, pipe) → 400 (тіло/query) → 403 за значенням query (`deleted=only`, сервіс) → 404 `Pipeline not found` → 404 `Stage not found` → 409. Для 409 порядок: **ліміт → назва** (BR12).
>
> **Невидимі символи** у цьому документі записано escape-ами (`​`); так само вони мають бути в тестах (S0).

## Глосарій

| Термін | Значення |
| --- | --- |
| **Workspace / Member / Роль** | Як у CRM-006: тенант; членство з роллю `owner` > `admin` > `member`; роль лише з БД на кожному запиті. |
| **Pipeline (пайплайн, воронка)** | Іменований впорядкований набір стадій продажу в межах одного воркспейсу. Воркспейс має 0..10 активних пайплайнів. Прапорця «дефолтний» немає (D1): порядок у списку — `createdAt, id`. |
| **Stage (стадія)** | Крок воронки. Належить рівно одному пайплайну (і його воркспейсу), має `name`, `type`, `position`. |
| **Тип стадії (`type`)** | `open` — в роботі; `won`/`lost` — кінцеві. Статус угоди (CRM-040) похідний від типу її стадії. Кількість стадій кожного типу не обмежена, пайплайн без `won`/`lost` дозволений. |
| **Позиція (`position`)** | Ціле ≥ 0, керується лише сервером. Серед **активних** стадій пайплайна позиції — **щільна унікальна послідовність 0..n-1** (інваріант I1). |
| **Активний пайплайн/стадія** | `deletedAt = null`. Видимий у списках і `GET`; бере участь в унікальності назви, лімітах і в позиціях (стадія). |
| **Видалений (корзина)** | `deletedAt ≠ null`. Невидимий на звичайних read-шляхах; доступний лише в `?deleted=only` (admin+) і через restore; **не** займає назву й не рахується в ліміті. |
| **Стадії видаленого пайплайна** | Soft delete пайплайна не торкається його стадій фізично, але всі шляхи стадій під видаленим пайплайном дають 404 `Pipeline not found`; після restore пайплайна його активні стадії знову доступні з тими самими позиціями. |
| **Дефолтний пайплайн «Sales»** | Пайплайн, що автоматично створюється з воркспейсом: стадії `Lead`, `Qualified`, `Proposal`, `Negotiation` (open), `Won` (won), `Lost` (lost) із позиціями 0..5. Звичайний пайплайн: редагується, видаляється, рахується в ліміті. |
| **Not found (пайплайна)** | Єдине 404 `Pipeline not found` для: невалідного id, неіснуючого, чужого воркспейсу, видаленого (де запис має бути активним), активного (restore). Нерозрізнювані. |
| **Not found (стадії)** | Єдине 404 `Stage not found` для: невалідного id, неіснуючої, стадії іншого пайплайна/воркспейсу, видаленої (де має бути активна), активної (restore). Нерозрізнювані. |
| **Deal** | Поза скоупом (CRM-040). |

## Ролі

`owner`, `admin`, `member` у W; **не-член**; **анонім**. Admin і owner рівні.

| Дія (пайплайни і стадії) | member | admin | owner | не-член / невідомий W | анонім |
| --- | --- | --- | --- | --- | --- |
| list (активні), get | ✓ | ✓ | ✓ | 404 `Workspace not found` | 401 |
| create, update (name/type), reorder | 403 | ✓ | ✓ | 404 `Workspace not found` | 401 |
| delete (soft), restore | 403 | ✓ | ✓ | 404 `Workspace not found` | 401 |
| list `deleted=only` (корзина) | 403 | ✓ | ✓ | 404 `Workspace not found` | 401 |

## Відповіді

**`StageView`** — рівно ключі: `id` (uuid), `pipelineId` (uuid), `name` (string), `type` (`open|won|lost`), `position` (int ≥ 0; для **видаленої** стадії `null`, D9), `createdAt`, `updatedAt` (ISO-8601), `deletedAt` (ISO-8601 | null). Без `workspaceId`.

**`PipelineView`** — рівно ключі: `id`, `name`, `stages` (`StageView[]`: **лише активні** стадії, за `position` asc; для видаленого пайплайна в корзині — його активні стадії), `createdAt`, `updatedAt`, `deletedAt`. Без `workspaceId`.

**Списки** (пайплайнів; стадій; активні й корзини) пагінуються за ADR 0005 (D5): `{ items, total, limit, offset }`, `limit` 1..100 (за замовчуванням 20), `offset` 0..1 000 000; `PUT .../stages/order` повертає `{ items }` (усі активні стадії, не сторінка). Однакова форма для create/get/update/restore і елементів списку. `Cache-Control: no-store` на всіх відповідях (ADR 0004 п. 5).

---

## Stories

### S0. Борг CRM-036 (перший крок PR, окремий коміт «S0», до коду пайплайнів)
Як розробник, я хочу, щоб сторож `expectScopedCalls`/`guardedPrisma` ловив relation `select`/`include` і вкладені relation-фільтри без `workspaceId`, а також дрібні зауваження code review CRM-036 були закриті, щоб пайплайни й угоди (багато relation-читань) мали автоматичного сторожа, а не лише рев'ю очима.

Джерело: `docs/work/CRM-036-contacts/handoff.md` («Відкладено»), `code-review.md` (minor 2, nit 4–7, 9; design H1). Поведінка API **не змінюється**; змінюються `test/support/prisma-fake.ts`, `*.spec.ts`, e2e-хелпери, коментарі/Swagger-декоратори.

**Acceptance criteria**
- AC0.1 (relation `select`/`include` без scope) Given запис виклику, де `args.select` або `args.include` на будь-якому рівні вкладеності містить relation-поле моделі (напр. `select: { company: { select: { name: true } } }`, `include: { company: true }`, `include: { stages: true }`, `select: { _count: { select: { stages: true } } }`) When `expectScopedCalls(...)` Then провал із повідомленням, що називає модель, метод і relation-поле (`prisma.pipeline.findMany: relation "stages" in include is not scoped`). Relation-поле розпізнається за метаданими схеми Prisma (не за іменем-евристикою); невідоме поле — не relation.
- AC0.2 (дозволений relation select/include) Given to-many relation із власним `where`, що є **scoped** (AC0.3), напр. `include: { stages: { where: { workspaceId, deletedAt: null }, orderBy: … } }`, або relation, явно дозволений викликом `expectScopedCalls(calls, ws, label, { allowRelations: ['<model>.<field>'] })` з обов'язковим текстовим обґрунтуванням (ADR 0006 п. 7: to-one relation не фільтрується) Then сторож **не** падає. Дозвіл без обґрунтування → провал самого хелпера. Дозвіл діє лише на вказане поле.
- AC0.3 (вкладені relation-фільтри в `where`) Given `where` (на будь-якій глибині `AND`/`OR`/`NOT`, а також у `some`/`none`/`every`/`is`/`isNot` і прямий вкладений об'єкт), що фільтрує за relation-полем без `workspaceId` (напр. `company: { is: { deletedAt: null } }`, `stages: { some: { name: 'x' } }`) When `expectScopedCalls` Then провал. Relation-фільтр, що містить `workspaceId === workspaceId` **і** (для soft-delete моделі) ключ `deletedAt` зі значенням `null` або `{ not: null }`, проходить.
- AC0.4 (вкладені записи в `data`) Given виклик `create`/`update*`, де `data` містить вкладений relation-запис (`connect`, `connectOrCreate`, `create`, `createMany`, `update`, `upsert`, `set`, `disconnect` для relation-поля) When `expectScopedCalls` Then провал: посилання задаються скалярним FK під перевіркою ADR 0007, а не вкладеним записом; винятки — лише через `allowRelations` із обґрунтуванням (AC0.2). Виняток-приклад `auth.service` (nested create користувача/воркспейсу) цим сторожем не перевіряється й не змінюється, бо `guardedPrisma` у його тестах не застосовується (див. Q1).
- AC0.5 (самоперевірка) Given `test/support/prisma-fake.spec.ts` (або наявний файл самоперевірки) Then є тести-ловці для **кожного** порушення AC0.1, AC0.3, AC0.4 (щонайменше: `include: true` на to-one; `select` на глибині 2; `_count`; `some` без `workspaceId`; `OR: [{ company: … }]`; `NOT`; `connect` у `data`) і тести-пропуски для легальних форм AC0.2/AC0.3; кожне порушення → `expect(() => …).toThrow(/relation/)` із читабельним повідомленням. Попередні перевірки CRM-036 (AC0.2–AC0.4 тієї спеки: відсутній `workspaceId`, `deletedAt`, `findUnique`, незаявлений делегат тощо) лишаються й проходять.
- AC0.6 (наявні сервіс-спеки) Given `companies.service.spec.ts`, `contacts.service.spec.ts`, `workspaces.service.spec.ts` Then після посилення сторожа всі вони проходять без зміни продакшн-коду; зміни в спеках — лише там, де сторож справедливо вимагає `allowRelations` (кожен — з обґрунтуванням) або де виправляються nits AC0.8.
- AC0.7 (пагінація не обходить сторож) Given виклики `count`, `aggregate`, `groupBy`, `updateMany`, `updateManyAndReturn`, `deleteMany`-заборона Then вони перевіряються тим самим правилом `where` (workspaceId + deletedAt), а `$queryRaw`/`$executeRaw` у сервісах із сторожем вимагають явного `allow` у `guardedPrisma` (незмінна поведінка CRM-036 AC0.3, зафіксована тестом).
- AC0.8 (nits code review CRM-036) Given nit 4, 5, 6, 7, 9 Then: (nit 4) JSDoc `recordingDelegate` містить речення, що набір методів фіксується `Object.keys(results)` при створенні, ключ, доданий пізніше, дасть `Unexpected … call`; (nit 5) у `contacts.service.spec.ts` таблиця сторожа не виставляє невикористаний `updateManyAndReturn` для `list`, а `create with companyId` повертає рядок із `companyId`, тож `withCompanies` проходить під сторожем у create; (nit 6) `companies-isolation.e2e-spec.ts` використовує спільний `snapshotContacts` замість двох пар `prisma.contact.findMany`; (nit 7) класовий `@ApiNotFoundResponse` у `contacts.controller.ts` — «Workspace/contact not found», а «company not found» — лише на POST/PATCH; (nit 9) `test/unit/source-hygiene.spec.ts` сканує також `*.sql` у `prisma/migrations` і `schema.prisma` (нова міграція CRM-037 містить SQL із літералами). Nit 3 (форсування гонки) і nit 8 (історія комітів) **не** входять (squash-merge із заголовком `feat(api): pipelines and stages … [CRM-037]`).
- AC0.9 (S0 першим) Given історія PR Then S0 — перший коміт (або окремий PR перед пайплайнами, Q10); `pnpm test` після S0 зелений, кількість unit-тестів не менша за базову (856 на мерджі CRM-036 для всього набору); API-поведінка й OpenAPI не змінилися, крім опису 404 (nit 7).

### S1. Створення пайплайна
Як admin/owner, я хочу створити воронку під процес команди, щоб угоди вели за власними стадіями.

**Acceptance criteria** (`POST /v1/workspaces/W/pipelines`, тіло `{ name, stages? }`)
- AC1.1 (happy, без `stages`) Given admin/owner, у W 1 активний пайплайн (Sales) When `{ "name": "Support" }` Then 201, `PipelineView`: `name: "Support"`, `deletedAt: null`, `stages` = **6 стадій за замовчуванням** (ті самі назви/типи/позиції, що в «Sales», BR14), кожна стадія з `pipelineId = id` і власним `id`; `createdAt = updatedAt`; відповідь не містить `workspaceId`. Наступний `GET /pipelines/<id>` повертає те саме. Пайплайн є в списку після «Sales» (порядок `createdAt, id`).
- AC1.2 (happy, власні стадії) Given admin When `{ "name": "Hiring", "stages": [{ "name": "Applied" }, { "name": "Interview", "type": "open" }, { "name": "Hired", "type": "won" }, { "name": "Rejected", "type": "lost" }] }` Then 201, `stages` рівно ці 4 у вказаному порядку, `position` 0..3, `type` за замовчуванням `open` (для першої). Решта дефолтів не додається.
- AC1.3 (назва: trim, межі) Given `name` = `"  Sales 2  "` Then 201, `name: "Sales 2"`. Given 1 code point і 100 code points (напр. 100 × `"😀"`) Then 201; 101 code points → 400 `name`; `""`, лише пробіли, відсутнє, не рядок (`123`, `null`, `[]`, `{}`) → 400 `name`.
- AC1.4 (заборонені символи) Given `name` з Cc (`\u0000`, `\n`, `\t`) або Cf крім ZWNJ/ZWJ (`​`, `‮`, `﻿`) Then 400 `name`; ZWNJ/ZWJ усередині дозволені (BR1).
- AC1.5 (унікальність назви, 409) Given активний «Sales» When `{ "name": "Sales" }`, `"sales"`, `"SALES"`, `"  Sales  "` Then 409 `Pipeline name already exists`; нових рядків немає. Кирилиця: активний «Продажі» і `"продажі"` → 409.
- AC1.6 (назва видаленого пайплайна вільна) Given «Sales» видалено When `POST { "name": "Sales" }` Then 201 (активних дублів немає).
- AC1.7 (назва в іншому воркспейсі) Given у B є «Support» When admin A створює «Support» Then 201 (унікальність у межах воркспейсу; у відповіді нічого з B).
- AC1.8 (ліміт 10, 409) Given W має 10 активних пайплайнів When create з новою назвою Then 409 `Pipeline limit reached: at most 10 active pipelines`; нових рядків немає. Given 9 активних + 1 видалений → 201 (видалені не рахуються). Ліміт рахується незалежно в кожному воркспейсі.
- AC1.9 (порядок 409: ліміт перед назвою) Given 10 активних і назва, що вже зайнята When create Then 409 з повідомленням про **ліміт** (BR12).
- AC1.10 (валідація `stages`) Given `stages` ∈ {`[]`, 21 елемент, не масив, елемент не об'єкт, елемент без `name`, `name` порожній/101, `type: "done"`, `type: 1`, дві стадії з назвами, що збігаються без урахування регістру (`"Won"`, `"won"`)} Then 400 з `message`, де кожен рядок починається з `stages`; жодного рядка не створено (пайплайн теж). 20 елементів → 201.
- AC1.11 (відсутнє/невалідне тіло) Given `{}`, порожнє, не-JSON, масив замість об'єкта Then 400 `name`; перелік полів — усі невалідні разом (BR19).
- AC1.12 (mass assignment) Given у body `id`, `workspaceId` (іншого воркспейсу), `deletedAt`, `createdAt`, `updatedAt`, `position`, `isDefault`, `foo`; у query/заголовку `workspaceId` Then вони ігноруються: id згенеровано, `workspaceId` зі шляху, `deletedAt: null` (BR17); ключі стадій у `stages[]` (`id`, `position`, `pipelineId`, `deletedAt`) також ігноруються, позиції призначає сервер за порядком масиву.
- AC1.13 (ролі й автентифікація) Given member When create Then 403 `Insufficient role`, нічого не створено; не-член → 404 `Workspace not found`; анонім → 401. 403 виникає раніше за 400/409 (member із невалідним тілом теж 403).
- AC1.14 (атомарність) Given збій під час створення стадій (fault injection, Q1) Then пайплайн теж не існує: немає «порожніх» пайплайнів і напівстворених наборів стадій.
- AC1.15 (інваріанти нового пайплайна) Given успішний create Then пайплайн має ≥ 1 активну стадію і позиції 0..n-1 без дір (I1, I2).

### S2. Перегляд пайплайнів (список і за id)
Як member, я хочу бачити воронки й їхні стадії, щоб знати, на яких етапах можуть бути угоди.

**Acceptance criteria** (`GET /v1/workspaces/W/pipelines`, `GET .../pipelines/:pipelineId`)
- AC2.1 (список, happy) Given W має «Sales» і «Support» When member `GET /pipelines` Then 200 `{ items: [PipelineView, PipelineView] }` у порядку `createdAt asc, id asc`; кожен елемент містить `stages` (активні, за `position`); конверт `{ items, total: 2, limit: 20, offset: 0 }` (активних ≤ 10, тож сторінка за замовчуванням містить усі); `limit`/`offset` пагінують (`?limit=1&offset=1` → лише другий, `total` 2); `sort`/`q` ігноруються (D5).
- AC2.2 (список без видалених) Given видалений пайплайн і видалена стадія в активному пайплайні Then жодне з них не в списку; `stages` активного пайплайна не містить видаленої стадії, позиції без дір.
- AC2.3 (get) Given активний P When `GET /pipelines/P` Then 200 `PipelineView` зі стадіями за `position`.
- AC2.4 (get: 404) Given `:pipelineId` ∈ {неіснуючий `randomUUID()`, `MALFORMED_IDS` (`abc`, `123`, `%00`, uuid із зайвим символом, порожній), пайплайн B, видалений P} When `GET` Then 404 `Pipeline not found` (однакове тіло, без `path`-специфічних відмінностей між випадками).
- AC2.5 (видалені стадії видаленого пайплайна) Given P видалено When `GET /pipelines/P` Then 404 `Pipeline not found` (стадії теж недоступні, AC7.4).
- AC2.6 (регістр uuid) Given `:pipelineId` у верхньому регістрі Then 200 (id нормалізується pipe-ом) — як у CRM-036.
- AC2.7 (порожній воркспейс) Given W без пайплайнів (усі видалені) Then `GET /pipelines` → 200 `{ items: [], total: 0, limit: 20, offset: 0 }`.
- AC2.8 (ролі) Given member/admin/owner Then всі 200; не-член → 404 `Workspace not found`; анонім → 401.
- AC2.9 (відсутність побічних ефектів) Given `GET` list/get Then `updatedAt` не змінюється, нічого не пишеться (BR20).

### S3. Перейменування пайплайна
Як admin/owner, я хочу перейменувати воронку, щоб назва відповідала процесу.

**Acceptance criteria** (`PATCH /v1/workspaces/W/pipelines/:pipelineId`, тіло `{ name }`)
- AC3.1 (happy) Given активний P When `{ "name": "Enterprise" }` Then 200, `PipelineView` з новою назвою, `updatedAt` змінено, `createdAt`, `id`, `stages` без змін.
- AC3.2 (та сама назва / лише регістр) Given P «Sales» When `{ "name": "Sales" }` або `{ "name": "SALES" }` Then 200 (назва не конфліктує сама з собою); збережено надіслане після trim.
- AC3.3 (409) Given активні «Sales» (P) і «Support» (P2) When `PATCH P { "name": "support" }` Then 409 `Pipeline name already exists`; P без змін (знімок). Назва **видаленого** пайплайна не конфліктує (200).
- AC3.4 (валідація) Given тіло `{}`, лише невідомі/службові ключі (`id`, `workspaceId`, `deletedAt`, `stages`, `foo`), `name` ∈ {`null`, `""`, пробіли, 101 code point, число, Cc/Cf} Then 400 `name`; P без змін. `stages` у PATCH пайплайна ігнорується (стадії змінюються лише власним ресурсом).
- AC3.5 (404) Given `:pipelineId` неіснуючий/невалідний/чужий/видалений Then 404 `Pipeline not found` для валідного тіла; 404 перед 409.
- AC3.6 (ролі) Given member Then 403 `Insufficient role`, P без змін; admin/owner — 200.
- AC3.7 (`updatedAt` пайплайна) Given зміна/створення/reorder/видалення його стадій Then `updatedAt` пайплайна **не** змінюється (BR16).

### S4. Видалення пайплайна (soft delete)
Як admin/owner, я хочу прибрати непотрібну воронку без втрати налаштувань, щоб її можна було відновити.

**Acceptance criteria** (`DELETE /v1/workspaces/W/pipelines/:pipelineId`)
- AC4.1 (happy) Given активний P зі стадіями When admin `DELETE` Then 204 без тіла; `GET /pipelines/P` → 404; P немає у списку; `GET .../pipelines?deleted=only` (admin) містить P з `deletedAt ≠ null` і його активними стадіями; рядки стадій не змінено (`deletedAt`, `position`, `updatedAt` без змін, перевірка знімком).
- AC4.2 (останній пайплайн) Given P — єдиний активний Then 204 (видалити всі пайплайни дозволено, D6); `GET /pipelines` → `{ items: [] }`.
- AC4.3 (звільнення назви й ліміту) Given 10 активних When видалено один Then створення нового 201; назву видаленого можна використати.
- AC4.4 (стадії недоступні) Given P видалено Then будь-який шлях стадій під P (list, create, patch, delete, restore, reorder, корзина) → 404 `Pipeline not found` (S7–S9).
- AC4.5 (повторне видалення) Given P уже видалений When `DELETE` Then 404 `Pipeline not found` (не 204, не 409; BR18).
- AC4.6 (404) Given неіснуючий/невалідний/чужий id Then 404 `Pipeline not found`, нічого не змінено.
- AC4.7 (ролі) Given member Then 403, P активний (знімок); не-член → 404 `Workspace not found`; анонім → 401.
- AC4.8 (майбутнє, не в цьому зрізі) Given пайплайн з активними угодами When `DELETE` Then 409 — **перевіряється в CRM-040** (S12); у CRM-037 стадії не мають угод, перевірка відсутня й не тестується.

### S5. Відновлення пайплайна і корзина
Як admin/owner, я хочу переглянути видалені воронки й відновити помилково видалену разом зі стадіями.

**Acceptance criteria** (`POST /v1/workspaces/W/pipelines/:pipelineId/restore` без тіла; `GET .../pipelines?deleted=only`)
- AC5.1 (happy) Given видалений P (стадії S0..S5 на позиціях 0..5, одна стадія видалена **до** видалення P) When admin `restore` Then 200 `PipelineView` з `deletedAt: null`, активні стадії на тих самих позиціях і з тими самими `id`; раніше видалена стадія лишається видаленою; P знову в списку й `GET`.
- AC5.2 (409: назва зайнята) Given видалений P «Sales» і новий активний «Sales» When restore Then 409 `Pipeline name already exists`; P лишається видаленим (знімок). Порівняння — без урахування регістру.
- AC5.3 (409: ліміт) Given 10 активних When restore видаленого Then 409 `Pipeline limit reached: at most 10 active pipelines`; P лишається видаленим. Ліміт перед назвою (BR12).
- AC5.4 (restore активного → 404) Given активний P When restore Then 404 `Pipeline not found`; P без змін (`updatedAt` теж).
- AC5.5 (restore неіснуючого/чужого/невалідного) Then 404 `Pipeline not found`.
- AC5.6 (корзина) Given видалені P1 (раніше) і P2 (пізніше), активні Q When admin/owner `GET /pipelines?deleted=only` Then 200 `{ items, total, limit, offset }` лише видалені, за `deletedAt desc, id desc` (P2, P1; повний порядок, ADR 0005 п. 3); кожен з `deletedAt ≠ null`; активних немає; `total` — кількість видалених воркспейсу.
- AC5.6a (корзина: пагінація, security #1) Given 101 видалений пайплайн (100 з однаковим `deletedAt`, один старіший) When admin `?deleted=only&limit=100` Then 200 `{ total: 101, limit: 100, offset: 0 }`, 100 елементів у порядку `deletedAt desc, id desc`; `&offset=100` → 1 елемент (найстарший); `&limit=2&offset=98` → елементи 98–99; `offset=1000000` → `items: []`, `total` 101; без `limit` — 20. `limit` `0`, `101`, `1.5`, `abc`, повторений, `offset` `-1`, `1000001` → 400 (текст називає `limit`/`offset`); ті самі межі діють і для активного списку; member `?deleted=only` → 403. `withStages` читає стадії лише сторінки (один запит, ≤ 100 id).
- AC5.7 (корзина: ролі) Given member `?deleted=only` Then 403; не-член → 404 `Workspace not found`; анонім → 401.
- AC5.8 (`deleted` значення) Given `?deleted=only` — корзина; відсутній параметр — активні; `?deleted=` порожній, `all`, `true`, `ONLY`, масив (`deleted=only&deleted=only`) Then 400 `deleted` (як у CRM-036, ADR 0006).
- AC5.9 (`updatedAt`) Given restore Then `updatedAt` P оновлено, `createdAt` не змінено.
- AC5.10 (ролі restore) Given member Then 403; P лишається видаленим.
- AC5.11 (round-trip) Given delete → restore Then `PipelineView` (крім `updatedAt`) дорівнює знімку до видалення, включно зі `stages` (I-цикл, BR15).

### S6. Створення стадії
Як admin/owner, я хочу додати стадію у воронку (в кінець або на потрібне місце), щоб налаштувати процес.

**Acceptance criteria** (`POST /v1/workspaces/W/pipelines/:pipelineId/stages`, тіло `{ name, type?, position? }`)
- AC6.1 (happy: у кінець) Given P зі стадіями на позиціях 0..5 When `{ "name": "Contract" }` Then 201 `StageView`: `name: "Contract"`, `type: "open"` (за замовчуванням), `position: 6`, `pipelineId = P`, `deletedAt: null`; решта стадій без змін; `GET /pipelines/P` показує 7 стадій, позиції 0..6.
- AC6.2 (вставка на позицію) Given стадії A0, B1, C2 When `{ "name": "X", "position": 1 }` Then 201, `X.position = 1`; B стає 2, C — 3; усі активні позиції 0..3 без дір і дублів; відповіді `GET` узгоджені.
- AC6.3 (position = 0) Given Then X на 0, усі інші зсунуті на +1.
- AC6.4 (position = кількості) Given 3 активні стадії When `position: 3` Then X в кінці (3), решта без змін.
- AC6.5 (position більше за кількість, clamp) Given 3 активні стадії When `position: 15` (≤ 19) Then 201, `X.position = 3` (у кінець; реальна позиція — у відповіді; D7).
- AC6.6 (валідація position) Given `position` ∈ {`-1`, `1.5`, `"1"`, `null`, `20`, `100`, `true`, `[]`} Then 400 `position`; `position: 19` → 201 (clamp). Відсутній — у кінець.
- AC6.7 (тип) Given `type` ∈ {`open`, `won`, `lost`} Then 201 із цим типом; `type` ∈ {`done`, `OPEN`, `""`, `null`, `1`} → 400 `type`. Відсутній → `open`.
- AC6.8 (назва: межі) Given `name` після trim 1…100 code points, Cc/Cf (крім ZWNJ/ZWJ) заборонено, trim, відсутнє/порожнє/не рядок Then як AC1.3/AC1.4 з полем `name`.
- AC6.9 (унікальність у пайплайні) Given активна стадія «Won» у P When `{ "name": "won" }` Then 409 `Stage name already exists`; нічого не створено, позиції без змін. У P2 тієї ж назви немає конфлікту (201). Назва **видаленої** стадії вільна.
- AC6.10 (ліміт 20) Given P має 20 активних стадій When create Then 409 `Stage limit reached: at most 20 active stages per pipeline`; нічого не змінено (позиції теж). 19 активних + 1 видалена → 201. Ліміт на кожен пайплайн окремо.
- AC6.11 (порядок 409: ліміт перед назвою) Given 20 активних і зайнята назва Then 409 з повідомленням про ліміт (BR12).
- AC6.12 (404 пайплайна) Given `:pipelineId` неіснуючий/невалідний/чужий/видалений Then 404 `Pipeline not found` для валідного тіла; жодного рядка не створено; невалідний path-id → 404 раніше за 400 тіла; для валідного, але неіснуючого path-id невалідне тіло → 400 (BR19).
- AC6.13 (ролі) Given member Then 403, нічого не створено.
- AC6.14 (mass assignment) Given у body `id`, `pipelineId` (іншого P/воркспейсу), `workspaceId`, `deletedAt`, `createdAt`, `updatedAt`, `foo` Then ігноруються; стадія створена в пайплайні зі шляху, `workspaceId` зі шляху.
- AC6.15 (`updatedAt` сусідів) Given вставка на позицію Then `updatedAt` зсунутих стадій **не** змінюється (BR16).
- AC6.16 (інваріант після create) Given будь-який успішний create Then активні позиції P — рівно {0..n-1} (I1).

### S7. Перегляд і оновлення стадій
Як member — бачити стадії; як admin/owner — перейменувати стадію і змінити її тип.

**Acceptance criteria** (`GET .../pipelines/:pipelineId/stages`, `PATCH .../stages/:stageId`, тіло `{ name?, type? }`)
- AC7.1 (список стадій) Given P з 6 стадіями When member `GET .../stages` Then 200 `{ items: [StageView × 6], total: 6, limit: 20, offset: 0 }` за `position` asc (0..5); видалених немає; `limit`/`offset` пагінують (`?limit=2&offset=3` → стадії 3–4, `total` 6); `sort` ігнорується. Активних ≤ 20, тож сторінка за замовчуванням містить усі.
- AC7.2 (PATCH name/type) Given стадія S «Lead» (open) When `{ "name": "Inbound", "type": "open" }` Then 200 `StageView`, `updatedAt` змінено, `position`, `id`, `pipelineId` без змін. `{ "type": "won" }` → 200 (змінюється лише тип). Перехід між усіма типами дозволено (D8).
- AC7.3 (позиція не змінюється PATCH-ем) Given `{ "position": 0 }` (разом із `name` або самостійно) Then `position` ігнорується: з `name` — 200 і позиція без змін; лише `position` (після відкидання ключів тіло порожнє) → 400 (AC7.5). Зміна порядку — тільки reorder (S8).
- AC7.4 (стадії видаленого пайплайна) Given P видалений When `GET .../stages` або `PATCH .../stages/S` Then 404 `Pipeline not found` (BR13).
- AC7.5 (порожнє тіло) Given `{}`, не-JSON, лише невідомі/службові ключі (`id`, `pipelineId`, `workspaceId`, `position`, `deletedAt`, `foo`) Then 400 (`message` називає `name`/`type`); S без змін.
- AC7.6 (валідація) Given `name` ∈ {`null`, `""`, пробіли, 101 code point, число, Cc/Cf}, `type` ∈ {`null`, `"done"`, `1`} Then 400 `name`/`type` (усі невалідні разом); S без змін.
- AC7.7 (409 назви) Given «Lead» (S) і «Won» (S2) в одному P When `PATCH S { "name": "won" }` Then 409 `Stage name already exists`; S без змін. Своя ж назва (інший регістр) → 200. Назва видаленої стадії → 200.
- AC7.8 (404 стадії) Given `:stageId` ∈ {неіснуючий, `MALFORMED_IDS`, стадія **іншого** пайплайна цього ж воркспейсу, стадія B, видалена стадія} Then 404 `Stage not found` (однакове тіло); `:pipelineId` валідний.
- AC7.9 (`order` як stageId) Given `PATCH .../stages/order` Then 404 `Stage not found` (`order` не uuid; маршрут reorder — лише `PUT`, S8).
- AC7.10 (ролі) Given member `GET .../stages` Then 200; member `PATCH` → 403 і S без змін; не-член → 404; анонім → 401.
- AC7.11 (get однієї стадії) Given окремого `GET .../stages/:stageId` у скоупі немає (стадію читають зі списку/пайплайна; D10) Then `GET .../stages/S` → 404 (немає такого маршруту/обробника); у Swagger не описується.

### S8. Переупорядкування стадій
Як admin/owner, я хочу задати новий порядок стадій одним запитом, щоб воронка відображала актуальний процес.

**Acceptance criteria** (`PUT /v1/workspaces/W/pipelines/:pipelineId/stages/order`, тіло `{ "stageIds": [uuid, …] }`)
- AC8.1 (happy) Given P зі стадіями A0, B1, C2, D3 When `{ "stageIds": [C, A, D, B] }` Then 200 `{ items: [C0, A1, D2, B3] }` (`StageView` з новими `position`); `GET /pipelines/P` і `GET .../stages` показують той самий порядок; `id`, `name`, `type` без змін; позиції 0..3 без дір і дублів.
- AC8.2 (той самий порядок) Given `stageIds` = поточний порядок When PUT Then 200, нічого не змінено (ідемпотентно).
- AC8.3 (одна стадія) Given P з однією стадією When `{ "stageIds": [S] }` Then 200, позиція 0.
- AC8.4 (неповний список, 400) Given 4 активні стадії When `stageIds` містить 3 Then 400 `stageIds`; порядок не змінився (знімок).
- AC8.5 (зайвий елемент, 400) Given `stageIds` містить усі активні + ще одну (стадію іншого пайплайна цього воркспейсу; стадію B; видалену стадію цього P; неіснуючий `randomUUID()`) Then 400 `stageIds` — **однакове повідомлення** для всіх чотирьох випадків (не розкриває існування, не 404; D11); порядок і стадії іншого пайплайна/воркспейсу не змінено (знімок обох).
- AC8.6 (дублікат, 400) Given `[A, A, B, C]` або `[A, a-у-верхньому-регістрі, …]` (той самий uuid в іншому регістрі) Then 400 `stageIds`.
- AC8.7 (форма списку, 400) Given `stageIds` ∈ {відсутнє, `null`, `[]`, не масив, масив із не-uuid (`"abc"`, `1`, `null`), > 20 елементів, тіло `{}`/не-JSON} Then 400 `stageIds`. `[]` — 400 (пайплайн завжди має ≥ 1 стадію).
- AC8.8 (великі літери uuid) Given `stageIds` з uuid у верхньому регістрі Then 200 (нормалізація; збіг без урахування регістру).
- AC8.9 (404 пайплайна) Given `:pipelineId` неіснуючий/невалідний/чужий/видалений Then 404 `Pipeline not found` (для будь-якого валідного тіла); нічого не змінено.
- AC8.10 (застарілий список) Given клієнт прочитав 4 стадії, потім хтось додав 5-ту When клієнт надсилає список із 4 Then 400 `stageIds` (список не відповідає поточному набору); клієнт перечитує й повторює (документувати в Swagger, D11).
- AC8.11 (`updatedAt`) Given успішний reorder Then `updatedAt` стадій і пайплайна **не** змінюється (BR16).
- AC8.12 (ролі) Given member Then 403, порядок без змін; не-член → 404; анонім → 401.
- AC8.13 (атомарність) Given reorder, що не пройшов перевірку (AC8.4–8.7) Then жодна позиція не змінена, жодного проміжного стану (одна команда БД; Q2). Після будь-якого 200 — I1.
- AC8.14 (ліміт кількості) Given P з 20 стадіями When PUT із 20 id у новому порядку Then 200.

### S9. Видалення і відновлення стадії, корзина стадій
Як admin/owner, я хочу прибрати зайву стадію й за потреби повернути її.

**Acceptance criteria** (`DELETE .../stages/:stageId`, `POST .../stages/:stageId/restore`, `GET .../stages?deleted=only`)
- AC9.1 (delete, ущільнення) Given стадії A0, B1, C2, D3 When admin `DELETE B` Then 204; `GET .../stages` → A0, C1, D2 (позиції без дір); `B` у корзині (`?deleted=only`) з `deletedAt ≠ null`, `position: null`.
- AC9.2 (delete першої/останньої) Given Then видалення A (0) зсуває всі на −1; видалення останньої — решта без змін; I1 після кожного.
- AC9.3 (останню стадію видалити не можна) Given P має рівно 1 активну стадію When `DELETE` Then 409 `Pipeline must keep at least one stage`; стадія активна (знімок). Якщо є видалені — не враховуються.
- AC9.4 (звільнення назви й ліміту) Given 20 активних When видалено одну Then create 201; назву видаленої можна використати.
- AC9.5 (повторне видалення) Given стадія вже видалена When `DELETE` Then 404 `Stage not found`.
- AC9.6 (404) Given `:stageId` неіснуючий/невалідний/іншого P/чужий Then 404 `Stage not found`; P видалений/чужий → 404 `Pipeline not found`; нічого не змінено.
- AC9.7 (restore: у кінець) Given P зі стадіями A0, C1, D2 і видалена B When admin `POST .../stages/B/restore` Then 200 `StageView` з `deletedAt: null`, `position: 3` (у кінець; D4), `name`/`type` збережено; A, C, D без змін.
- AC9.8 (restore: 409 назви) Given видалена B «Qualified» і нова активна «qualified» Then 409 `Stage name already exists`; B лишається видаленою.
- AC9.9 (restore: 409 ліміту) Given 20 активних When restore видаленої Then 409 `Stage limit reached: at most 20 active stages per pipeline`; ліміт перед назвою (BR12).
- AC9.10 (restore активної → 404) Given активна S When restore Then 404 `Stage not found`; S без змін.
- AC9.11 (restore у видаленому пайплайні) Given P видалений Then restore стадії → 404 `Pipeline not found`.
- AC9.12 (корзина стадій) Given видалені B (раніше) і D (пізніше) When admin/owner `GET .../stages?deleted=only` Then 200 `{ items: [D, B], total: 2, limit: 20, offset: 0 }` за `deletedAt desc, id desc`, `position: null`, `deletedAt ≠ null`; активних немає. Member → 403; `deleted` невалідний → 400 `deleted`.
- AC9.12a (корзина стадій: пагінація, security #1) Given 101 видалена стадія P (100 з однаковим `deletedAt`) Then ті самі перевірки меж, `total`, `offset`, порядку й 400, що в AC5.6a; корзина іншого пайплайна окрема; невідомий пайплайн → 404 `Pipeline not found`.
- AC9.13 (ролі) Given member `DELETE`/restore → 403, стан без змін; не-член → 404 `Workspace not found`; анонім → 401.
- AC9.14 (round-trip) Given delete → restore Then `id`, `name`, `type`, `createdAt` збережено; позиція — у кінець (не початкова); `updatedAt` змінено.
- AC9.15 (майбутнє, не в цьому зрізі) Given стадія з активними угодами When `DELETE` Then 409 `Stage has deals` — **перевіряється в CRM-040** (S12). Видалення стадії **без** угод у CRM-037 — AC9.1.

### S10. Дефолтний пайплайн «Sales» (новий воркспейс, реєстрація, backfill)
Як користувач, я хочу, щоб кожен воркспейс одразу мав робочу воронку, щоб почати вести угоди без налаштування.

**Acceptance criteria**
- AC10.1 (`POST /v1/workspaces`) Given користувач When створює воркспейс Then 201 (відповідь воркспейсу незмінна: `{ id, name, role, createdAt }`); `GET /v1/workspaces/<id>/pipelines` (owner) → рівно один пайплайн «Sales» зі стадіями (за порядком): `Lead` open 0, `Qualified` open 1, `Proposal` open 2, `Negotiation` open 3, `Won` won 4, `Lost` lost 5.
- AC10.2 (реєстрація) Given `POST /v1/auth/register` з валідними даними Then персональний воркспейс («Personal workspace») має той самий пайплайн «Sales» (AC10.1); відповідь реєстрації незмінна.
- AC10.3 (атомарність створення) Given збій при створенні пайплайна/стадій (fault injection, Q1) Then не існує воркспейсу, членства (при `POST /workspaces`) / користувача, сесії й воркспейсу (при реєстрації); користувач отримує 5xx/відповідну помилку, а не воркспейс без воронки. І навпаки: немає пайплайнів без воркспейсу.
- AC10.4 (ліміт воркспейсів) Given користувач уже володіє `MAX_OWNED_WORKSPACES` When `POST /workspaces` Then 409 (як раніше, повідомлення незмінне); у БД не з'явилось нового воркспейсу, пайплайна чи стадії (кількість рядків `pipelines`, `stages` до/після однакова).
- AC10.5 (гонка створення воркспейсів) Given існуючий тест гонки ліміту (`workspace-limit.int-spec`) Then проходить без змін очікувань (рівно `limit` успіхів); кожен створений воркспейс має рівно один «Sales» з 6 стадіями; ніяких «осиротілих» пайплайнів.
- AC10.6 (дефолт — звичайний пайплайн) Given «Sales» воркспейсу When admin перейменовує, змінює стадії, видаляє пайплайн Then працює як у S3–S9; нових авто-створень немає (дефолт створюється лише при створенні воркспейсу).
- AC10.7 (ліміт пайплайнів враховує дефолт) Given новий воркспейс Then в ньому 1 активний пайплайн; до ліміту 10 ще 9 створень.
- AC10.8 (backfill) Given БД на схемі **до** міграції CRM-037 з воркспейсами W1, W2, W3 (різні користувачі, одна з ролей — лише owner) When застосовано міграцію Then кожен з W1–W3 має рівно один пайплайн «Sales» зі стадіями AC10.1; `createdAt` пайплайна не раніше застосування міграції; воркспейс без членів теж отримує (backfill за воркспейсом, не за користувачем).
- AC10.9 (backfill ідемпотентний) Given backfill-запит виконано вдруге (повторний прогін SQL міграції/скрипта на вже заповненій БД) Then кількість рядків `pipelines`/`stages` не змінюється; воркспейс, що має **будь-який** рядок у `pipelines` (активний чи видалений), не отримує нового «Sales» (відповідно, воркспейс, де «Sales» видалили, не отримує його знову).
- AC10.10 (backfill не чіпає дані) Given наявні компанії/контакти Then вони не змінюються (знімок до/після).
- AC10.11 (seed) Given `prisma/seed.ts` Then воркспейси сідів мають «Sales» (`seed.int-spec` перевіряє; seed ідемпотентний при повторі).
- AC10.12 (міграція: `db:drift`) Given нова міграція Then `pnpm db:drift` зелений; міграція не містить `deals`.
- AC10.13 (один шаблон дефолтів) Given create пайплайна без `stages` (AC1.1), створення воркспейсу (AC10.1) і backfill (AC10.8) Then набір стадій ідентичний (BR14); розбіжність шаблонів — провал тесту, що порівнює результати трьох шляхів.

### S11. Ізоляція воркспейсів (T1–T10)
Як член воркспейсу A, я хочу, щоб пайплайни й стадії воркспейсу B були недоступні й невидимі, а стадію чужого пайплайна не можна було ні прочитати, ні змінити, ні включити в порядок, щоб воронки різних воркспейсів не змішувалися.

Фікстура `createTenantFixture` (A: ownerA, adminA, memberA, multi=owner; B: ownerB, multi=member; outsider). `pA`, `pA2` — активні пайплайни A; `sA` (у `pA`), `sA2` (у `pA2`) — стадії A; `pB`, `sB` — пайплайн і стадія B; `pBdel`, `sBdel` — видалені. Дві осі 404: чужий/невідомий/невалідний `workspaceId` → `Workspace not found` (guard); чужий/невідомий/невалідний/видалений `pipelineId` при власному `workspaceId` → `Pipeline not found`; чужа/невідома/невалідна/видалена/іншого-пайплайна `stageId` → `Stage not found`.

**Acceptance criteria**
- AC11.1 (T1, GET) Given outsider і ownerA When `GET /A/pipelines/<pA>` outsider-ом → 404 `Workspace not found`; `GET /A/pipelines/<pB>` ownerA-м → 404 `Pipeline not found`; `GET /B/pipelines/<pB>` ownerA-м (не член B) → 404 `Workspace not found`; `GET /A/pipelines/<pB>/stages` → 404 `Pipeline not found`; у тілах жодних даних B (назви, id стадій).
- AC11.2 (T2, PATCH) Given `PATCH /A/pipelines/<pB>`, `/B/pipelines/<pB>` (ownerA), `/A/pipelines/<pA>` (outsider), `/A/pipelines/<pA>/stages/<sB>` (ownerA), `/A/pipelines/<pB>/stages/<sB>` (ownerA), `/B/pipelines/<pB>/stages/<sB>` (ownerA) з валідним тілом Then 404 (`Pipeline`/`Workspace`/`Stage not found` відповідно); знімок усіх рядків `pipelines` і `stages` A і B (усі колонки, включно з `updatedAt`, `deletedAt`, `position`) без змін.
- AC11.3 (T3, DELETE і restore) Given `DELETE /A/pipelines/<pB>`, `/B/pipelines/<pB>` (ownerA), `POST /A/pipelines/<pBdel>/restore`, `DELETE /A/pipelines/<pA>/stages/<sB>`, `POST /A/pipelines/<pA>/stages/<sBdel>/restore`, `DELETE`/restore стадії цілого B через `/B/…` (ownerA) Then 404; `pB`/`sB` активні, `pBdel`/`sBdel` видалені; жоден рядок не змінено.
- AC11.4 (T4, список і корзина) Given у A і B є пайплайни й стадії з однаковими назвами (за замовчуванням у обох «Sales») When ownerA `GET /A/pipelines`, `?deleted=only`, `GET /A/pipelines/<pA>/stages`, `?deleted=only` Then лише записи A; жодного `id` з B; `GET /B/pipelines` ownerA-м → 404 `Workspace not found`.
- AC11.5 (T5, стадія чужого пайплайна під моїм шляхом) Given sA2 належить pA2 (той самий воркспейс A) When `PATCH /A/pipelines/<pA>/stages/<sA2>`, `DELETE …/<sA2>`, `POST …/<sA2>/restore` Then 404 `Stage not found`; `sA2` без змін (знімок); так само для стадії B під шляхом `/A/pipelines/<pA>/…`.
- AC11.6 (T5, стадія чужого воркспейсу в reorder) Given ownerA When `PUT /A/pipelines/<pA>/stages/order` зі списком, що містить усі активні стадії `pA` **плюс** `sB` (або `sA2`) і/або замінює одну з них на `sB` Then 400 `stageIds` (AC8.5); позиції в `pA`, `pA2`, `pB` без змін (знімок); `sB` не потрапляє у відповідь і не змінює свою позицію.
- AC11.7 (T5, створення стадії в чужому пайплайні) Given ownerA When `POST /A/pipelines/<pB>/stages {name}` Then 404 `Pipeline not found`; `POST /B/pipelines/<pB>/stages` (ownerA, не член B) → 404 `Workspace not found`; у `stages` немає нових рядків.
- AC11.8 (T5, multi і підміна контексту) Given `multi` (owner A, member B) When `POST /B/pipelines/<pA>/stages` (пайплайн іншого воркспейсу, хоча викликач член обох), `PATCH /A/pipelines/<pB>/stages/<sB>`, reorder `/A/pipelines/<pA>/stages/order` зі стадіями B Then 404 `Pipeline not found`/`Stage not found`/400 відповідно; перехресних зв'язків немає.
- AC11.9 (T5, БД: тільки свій воркспейс) Given після всіх e2e-сценаріїв SQL-перевірка: для кожної стадії `stages.workspace_id = pipelines.workspace_id` її пайплайна (складений FK, ADR 0007); спроба прямої вставки стадії з `pipeline_id` пайплайна іншого воркспейсу відхилена БД (`P2003`/23503) — int-тест схеми.
- AC11.10 (T6, mass assignment) Given AC1.12, AC6.14, AC7.3 Then `workspaceId`, `id`, `pipelineId`, `deletedAt`, `position`, `createdAt`, `updatedAt` у body/query/заголовку не впливають на воркспейс, ідентифікатор, стан, зв'язок, позицію.
- AC11.11 (T7, ролі) Given memberA When `POST /A/pipelines`, `PATCH`, `DELETE`, restore, `GET ?deleted=only`, `POST …/stages`, `PATCH …/stages/<sA>`, `DELETE …/<sA>`, restore, `PUT …/order`, `GET …/stages?deleted=only` Then 403 `Insufficient role`, жодного рядка не змінено (знімок); adminA/ownerA — дозволено; member на list/get — 200.
- AC11.12 (T8, анонім) Given немає cookie / сміттєва cookie When кожен із 12 маршрутів (S11-таблиця нижче) Then 401 (навіть для неіснуючих/чужих id).
- AC11.13 (T9, відкликана сесія) Given логаут, access cookie ще не сплила When кожен із 12 маршрутів Then 401.
- AC11.14 (T10, неіснуючі та невалідні id) Given `workspaceId` ∈ {`randomUUID()`, `MALFORMED_IDS`} Then усі 12 маршрутів дають той самий 404 `Workspace not found`, що й для чужого B. `pipelineId` ∈ {`randomUUID()`, `MALFORMED_IDS`, `pB`, видалений `pA`} на всіх маршрутах із `:pipelineId` → 404 `Pipeline not found` (в т.ч. для `PUT …/order` і для `POST …/stages` з валідним тілом); `stageId` ∈ {`randomUUID()`, `MALFORMED_IDS`, `sB`, `sA2`, видалена стадія A} на маршрутах `PATCH`/`DELETE`/restore стадії → 404 `Stage not found`; тіла 404 між випадками ідентичні.
- AC11.15 (колишній член) Given користувач був членом A, членство видалено When викликає будь-який із 12 маршрутів A із ще дійсною сесією Then 404 `Workspace not found`; його раніше створені пайплайни лишились у A.
- AC11.16 (multi: роль залежить від воркспейсу) Given `multi` — owner A, member B When `POST /B/pipelines` Then 403; `POST /A/pipelines` → 201.
- AC11.17 (унікальність і ліміти не протікають) Given і A, і B мають «Sales» (S10) When admin A створює «Sales 2»/перейменовує на назву, що є лише в B Then 200/201 (конфлікту немає); 409 лише за активним записом того самого воркспейсу/пайплайна; ліміт 10 пайплайнів (AC1.8) не залежить від кількості пайплайнів B; ліміт 20 стадій — від стадій того ж пайплайна.
- AC11.18 (видалення пайплайна B не торкається A) Given A і B мають «Sales» When ownerB видаляє свій «Sales» Then пайплайн A, його стадії та їхні позиції не змінюються (знімок).
- AC11.19 (сторож маршрутів) Given `test/workspace-routes.e2e-spec.ts` Then 12 нових маршрутів автоматично перебираються: не-член отримує 404 на кожному; параметр називається `workspaceId`; усі є в OpenAPI (`/docs-json`) зі статусами 2xx, 400 (де є тіло/query), 401, 403 (де є `@MinRole`), 404, 409 (create/patch/restore/delete стадії) за застосовністю.
- AC11.20 (сторож soft-delete на кожен read/write-шлях) Given `expectDeletedInvisible` (`test/support/soft-delete.ts`) Then його варіант для `/pipelines` (без `searchText`/`sorts`, бо їх немає; `patchBody = { name: "x" }`, `notFound: "Pipeline not found"`) і для `/pipelines/P/stages` (`notFound: "Stage not found"`) проходить; хелпер адаптується, якщо вимагає `q`/`sort` (Q9). Крім того видалена стадія відсутня в `stages` пайплайна, у відповіді reorder і не займає позицію.
- AC11.21 (сторож Prisma-викликів) Given `pipelines.service.spec.ts`, `stages.service.spec.ts` Then кожна операція під `guardedPrisma` + `expectScopedCalls` (S0, зокрема relation `stages` у пайплайні), включно зі шляхами помилок (404, 409, ліміти); `$queryRaw`/`$executeRaw`/`$transaction` явно дозволені лише там, де Q1/Q2 цього потребують, і кожен такий виклик має власний тест на `workspace_id`/`pipeline_id` у SQL (параметри, а не інтерполяція).
- AC11.22 (видалення воркспейсу — не в цьому зрізі) Given `pipelines`/`stages` мають FK на воркспейс із каскадом Then видалення воркспейсу (CRM-034) видалить їх (включно з видаленими); не перевіряється в CRM-037 (немає ендпойнта), але FK `ON DELETE CASCADE` перевіряється int-тестом схеми.

**Маршрути (12):** `GET|POST /pipelines`, `GET|PATCH|DELETE /pipelines/:pipelineId`, `POST /pipelines/:pipelineId/restore`, `GET|POST /pipelines/:pipelineId/stages`, `PATCH|DELETE /pipelines/:pipelineId/stages/:stageId`, `POST /pipelines/:pipelineId/stages/:stageId/restore`, `PUT /pipelines/:pipelineId/stages/order`: 6 для пайплайнів і 6 для стадій (кожна пара метод+шлях — окремий маршрут).

### S12. Конкурентність (int-тести, реальна БД, ≥ 10 повторів кожен)
Як система, я хочу, щоб паралельні запити не порушували інваріанти порядку, ліміти й унікальність назв, щоб воронка завжди була цілісною.

**Інваріанти:** (I1) серед активних стадій пайплайна `position` = {0..n-1} без дір і дублів; (I2) ≥ 1 активна стадія в кожному активному пайплайні, створеному через API; (I3) ≤ 10 активних пайплайнів у воркспейсі; (I4) ≤ 20 активних стадій у пайплайні; (I5) назви унікальні без урахування регістру серед активних (пайплайни — у воркспейсі, стадії — у пайплайні). Після кожного сценарію виконується перевірка I1–I5 SQL-запитом і відсутність 500.

**Acceptance criteria**
- AC12.1 (паралельне створення стадій у кінець) Given P із 5 стадіями When 10 паралельних `POST .../stages` з різними назвами без `position` Then усі 201 (5+10 ≤ 20); позиції відповідей — 10 різних значень з {5..14}; I1 після завершення; кожна стадія з рівно одним значенням позиції.
- AC12.2 (паралельне створення на межі ліміту стадій) Given P із 17 активними When 10 паралельних create різних назв Then рівно 3 → 201, 7 → 409 `Stage limit reached…`; ніколи 21 стадії; I1, I4.
- AC12.3 (паралельне створення на ту саму позицію) Given P з 3 стадіями When 8 паралельних create з `position: 0` Then усі 201; I1 (позиції 0..10 унікальні); вимагається лише I1 після завершення (позиції у відповідях можуть бути застарілими).
- AC12.4 (паралельне створення стадій з однаковою назвою) Given 6 паралельних create з однаковою назвою (різний регістр) Then рівно одна 201, решта 409 `Stage name already exists`; I5, I1.
- AC12.5 (reorder vs create) Given P із 4 стадіями, список L = поточний порядок When паралельно `PUT order(L')` і `POST stage` Then допустимі лише два результати: (a) reorder першим → 200, потім create 201 (нова стадія в кінці, або на заданій позиції); (b) create першим → reorder 400 `stageIds` (список неповний); у жодному випадку 500, I1, нова стадія існує рівно в одному екземплярі; якщо reorder 200, порядок перших 4 = L'.
- AC12.6 (два паралельні reorder) Given P з 5 стадіями When паралельно `PUT order(L1)` і `PUT order(L2)` (різні перестановки) Then обидва 200 (серіалізація; жоден не бачить проміжного стану), фінальний порядок точно дорівнює L1 **або** L2 (не мікс); I1.
- AC12.7 (reorder vs delete стадії) Given P із 5 стадіями When паралельно `PUT order(усі 5)` і `DELETE S` Then reorder 200 і delete 204 (у будь-якому порядку) або reorder 400 (delete першим); I1; жодного 500; не існує стану з дірою.
- AC12.8 (delete vs create) Given P When паралельно `DELETE` стадії і `POST` стадії Then обидва успішні; I1.
- AC12.9 (два паралельні delete різних стадій) Given стадії 0..5 When паралельно видаляються S1 і S4 Then обидва 204; решта — 0..3 без дір; I1. Паралельне видалення двох **останніх** активних стадій (P із 2 стадіями) → рівно один 204, другий 409 `Pipeline must keep at least one stage`; I2.
- AC12.10 (restore vs create на ліміті) Given P із 19 активними і видаленою S When паралельно `restore S` і `POST` нової стадії Then рівно один успіх, інший 409 `Stage limit reached…`; I1, I4.
- AC12.11 (паралельне створення пайплайнів на межі ліміту) Given W із 9 активними пайплайнами When 6 паралельних create з різними назвами Then рівно один 201, п'ять 409 `Pipeline limit reached…`; ніколи 11 активних; I3. Те саме для 8 активних і 5 паралельних (рівно два 201).
- AC12.12 (паралельне створення пайплайнів з однаковою назвою) Given 6 паралельних create `"Support"`/`"support"` Then рівно один 201, решта 409 `Pipeline name already exists`; I5; без залишкових стадій «осиротілих» пайплайнів (кожен пайплайн має ≥ 1 стадію, I2).
- AC12.13 (restore vs create пайплайна на ліміті) Given 9 активних і видалений P When паралельно restore P і create нового Then рівно один успіх; I3.
- AC12.14 (паралельне перейменування) Given P1 і P2 When паралельно `PATCH P1 {name:"X"}` і `PATCH P2 {name:"x"}` Then рівно один 200, інший 409; I5. Паралельний create «X» і rename до «X» — так само.
- AC12.15 (delete пайплайна vs create стадії) Given P When паралельно `DELETE P` і `POST P/stages` Then (a) create 201, потім delete 204, або (b) delete першим → create 404 `Pipeline not found`; жодного 500; після restore P його активні стадії мають I1 і уніфіковані позиції.
- AC12.16 (дефолтний пайплайн під навантаженням) Given 10 паралельних `POST /workspaces` одного користувача з лімітом 3 Then рівно 3 → 201, інші 409; у кожного з 3 воркспейсів рівно один «Sales» із 6 стадіями; нових «осиротілих» рядків `pipelines`/`stages` немає (AC10.4, AC10.5).
- AC12.17 (повторюваність) Кожен сценарій AC12.1–12.16 повторюється ≥ 10 разів у циклі; тест не покладається на «щасливий» інтерлівінг: допустимі результати перелічено в AC, перевіряються інваріанти I1–I5.

### S13. Правила, що стануть перевірними з CRM-040 (не тестуються в CRM-037)
Як власник продукту, я хочу, щоб цілісність воронки відносно угод була зафіксована заздалегідь, щоб CRM-040 лише додав перевірку, а не змінював контракт.

**Acceptance criteria (відкладені, виконує CRM-040)**
- AC13.1 (F1) Given стадія з ≥ 1 активною угодою When `DELETE .../stages/:stageId` Then 409 `Stage has deals`; позиції не ущільнено, стадія активна. Видалені (soft) угоди не блокують.
- AC13.2 (F2) Given пайплайн, у стадіях якого є активні угоди When `DELETE /pipelines/:pipelineId` Then 409 `Pipeline has deals`.
- AC13.3 (F3) Given видалення стадії і перевірка угод Then вони в **одному атомарному операторі** (стадія не видаляється, якщо між перевіркою й записом з'явилась угода; Q11).
- AC13.4 (F4) Given стадія видалена/пайплайн видалений When створення/переміщення угоди в неї Then 404 стадії (CRM-040).
- Рішення зараз: у CRM-037 ні таблиці `deals`, ні заглушок не створюється (brief); тип стадії можна змінювати без обмежень (D8), поки немає угод; обмеження на зміну типу стадії з угодами — рішення CRM-040.

---

## Бізнес-правила

**BR1. Назви (пайплайна й стадії).** Рядок; перед валідацією `trim()` (усі ECMAScript-пробіли); після trim довжина **1…100 Unicode code points**; Cc заборонені; Cf заборонені крім ZWNJ/ZWJ (як `WorkspaceName`/CRM-007 BR1); внутрішні пробіли не схлопуються; збереження дослівно після trim. Повторно використовуються текстові схеми `src/common/text.ts`.

**BR2. Унікальність назви пайплайна.** Серед **активних** пайплайнів воркспейсу, **без урахування регістру** (Unicode, кирилиця: «Продажі» = «продажі»). Дублікат при create/PATCH/restore → 409 `Pipeline name already exists`. Між воркспейсами й серед видалених конфлікту немає.

**BR3. Унікальність назви стадії.** Серед **активних** стадій одного пайплайна, без урахування регістру. Дублікат при create/PATCH/restore → 409 `Stage name already exists`. Між пайплайнами й серед видалених конфлікту немає. Дублікати у вхідному `stages[]` при створенні пайплайна → 400 `stages`.

**BR4. Тип стадії.** `type` ∈ {`open`, `won`, `lost`}; за замовчуванням `open` (create); змінюється PATCH-ем без обмежень (D8). Кількість `won`/`lost` стадій у пайплайні не обмежена; пайплайн без `won`/`lost` дозволений.

**BR5. Позиції (I1).** Серед активних стадій пайплайна `position` — щільна унікальна послідовність 0..n-1 **після кожної** операції: create (вставка зсуває наступні на +1), delete (наступні на −1), restore (у кінець), reorder (за списком). Клієнт позицію не задає, окрім `position` при create (BR6) і порядку в reorder. Видалена стадія позиції не має (`null` у відповіді, D9).

**BR6. Create стадії: позиція.** `position` необов'язкова, ціле 0..19; відсутня → у кінець (= n); значення ≥ n → у кінець (clamp, у відповіді реальна позиція); 0 ≤ значення < n → вставка з посуванням решти. Відповідь повертає фактичну позицію.

**BR7. Reorder.** `PUT .../stages/order` з `stageIds` — **рівно** множина активних стадій пайплайна (без пропусків, зайвих, дублів), 1…20 елементів (case-insensitive uuid). Будь-яка розбіжність (неповний/зайвий/дублікат/стадія іншого пайплайна, воркспейсу, видалена, неіснуюча/застарілий список) → один і той самий 400 `stageIds` (не 404, щоб не розкривати існування, D11). Успіх: 200 `{ items }` у новому порядку; операція атомарна (одна команда БД, Q2), без проміжних станів.

**BR8. Ліміти.** ≤ 10 активних пайплайнів на воркспейс (AC1.8), ≤ 20 активних стадій на пайплайн (AC6.10); видалені не рахуються; перевищення при create і restore → 409 з окремим повідомленням (`Pipeline limit reached: at most 10 active pipelines`; `Stage limit reached: at most 20 active stages per pipeline`). Ліміт перевіряється атомарно з записом (S12). Значення — константи коду (не env) у цьому зрізі; загальна квота записів — CRM-035.

**BR9. Мінімум стадій (I2).** Пайплайн, створений через API, має ≥ 1 стадію (за замовчуванням 6, або передані `stages` 1…20). Остання активна стадія не видаляється: 409 `Pipeline must keep at least one stage`.

**BR10. Soft delete пайплайна (ADR 0006).** `DELETE` ставить `deletedAt`, рядок і стадії не знищуються; пайплайн і його стадії невидимі на всіх read/write-шляхах (включно з доступом до стадій за id) → 404; видаляти можна й останній пайплайн (D6); немає hard delete/purge.

**BR11. Soft delete стадії.** `DELETE` ставить `deletedAt`, ущільнює позиції наступних; стадія невидима на звичайних шляхах; доступна в `?deleted=only` (admin+) і через restore; `position` видаленої = `null` у відповіді.

**BR12. Порядок помилок 409.** Для create і restore: спершу **ліміт**, потім **назва** (ліміт — умова вставки, що спрацьовує раніше за унікальний індекс); обидва — 409, відрізняються `message`. Для PATCH — лише назва.

**BR13. Стадії видаленого пайплайна.** Усі шляхи стадій (list, create, patch, delete, restore, reorder, корзина) під видаленим/чужим/невалідним пайплайном → 404 `Pipeline not found` (404 пайплайна перед 404 стадії).

**BR14. Дефолтний шаблон (єдине джерело).** Назва `Sales`; стадії за порядком: `Lead` open, `Qualified` open, `Proposal` open, `Negotiation` open, `Won` won, `Lost` lost. Той самий набір стадій — у create пайплайна без `stages`, при створенні воркспейсу, при реєстрації й у backfill (AC10.13). Це не інваріант: усе редагується й видаляється.

**BR15. Restore пайплайна.** Повертає пайплайн разом з активними стадіями на тих самих позиціях (стадії при delete пайплайна не змінювались); стадії, видалені раніше окремо, лишаються видаленими. Restore активного → 404; конфлікти — BR12. Restore стадії — у **кінець** (D4); restore не відтворює старої позиції.

**BR16. `updatedAt`.** Змінюється: PATCH (пайплайн/стадія), delete, restore того запису, якого вони стосуються. **Не** змінюється: зсув/ущільнення позицій сусідніх стадій, reorder, зміни стадій для `updatedAt` пайплайна, `GET`. Позиція — похідна величина порядку, а не редагування запису (D12).

**BR17. Службові й чужі поля (mass assignment).** `id`, `workspaceId`, `pipelineId`, `position` (у PATCH, у `stages[]`), `createdAt`, `updatedAt`, `deletedAt` та невідомі ключі в body (create, PATCH, restore, reorder) і `workspaceId` у query/заголовку ігноруються; воркспейс — лише зі шляху через `@CurrentWorkspace()`. Тіло PATCH, що після відкидання порожнє → 400.

**BR18. Повторні операції (не ідемпотентні, однаково 404).** Повторний `DELETE` видаленого → 404; `restore` активного → 404 (`Pipeline not found`/`Stage not found`). Виняток: reorder у той самий порядок і PATCH тими самими значеннями — 200.

**BR19. 404-правила й порядок.** Невалідний uuid у path (`:pipelineId`, `:stageId`) → 404 (не 400), раніше за валідацію тіла (pipe перед `@Body()`). Для валідного path-id невалідне тіло → 400 раніше за 404 відсутнього запису (як CRM-036). 404 пайплайна — перед 404 стадії. 403 — перед усім, окрім 401 і 404 воркспейсу. Помилка на будь-якому кроці лишає БД без змін (атомарно).

**BR20. Читання без побічних ефектів.** `GET` нічого не змінює й не оновлює `updatedAt`.

**BR21. Ізоляція.** Кожен запит сервісу фільтрується за `workspaceId` з `@CurrentWorkspace()` (T1–T10); `findUnique`/`upsert`/`delete`/`deleteMany` заборонені; усі запити будуються з `scoped()` (ADR 0006); read-запити стадій — додатково за `pipelineId` і активністю пайплайна; посилання стадія→пайплайн за ADR 0007 (складений FK, активна ціль до запису). Raw SQL (Q1, Q2) обов'язково містить `workspace_id` і `deleted_at` умови параметрами.

**BR22. Відповіді й помилки.** Форми `PipelineView`/`StageView` — розділ «Відповіді»; відсутні ключі не допускаються (optional → `null`); `message` 400 — масив рядків, кожен починається з назви поля (`name`, `type`, `position`, `stages`, `stageIds`, `deleted`); 409/404/403 — рядок. `Cache-Control: no-store`.

**BR23. Ролі.** Матриця вище; admin і owner рівні; member — лише читання. Роль береться з БД на кожному запиті; `@MinRole('admin')` на всіх записувальних маршрутах і на корзині (403 до перевірки значення query — для корзини: сервіс, `deleted=only`).

**BR24. Тестова інфраструктура (S0).** Сторож `expectScopedCalls` перевіряє relation `select`/`include`/вкладені фільтри/вкладені записи (AC0.1–0.4); кожен сервіс soft-delete-ресурсу має сторож-тест; самоперевірка сторожа доводить, що він ловить порушення.

## Доменна модель

```mermaid
erDiagram
  WORKSPACE ||--o{ PIPELINE : owns
  WORKSPACE ||--o{ STAGE : owns
  PIPELINE ||--|{ STAGE : "has (ordered by position, same workspace)"
  STAGE |o--o{ DEAL : "holds (CRM-040, не в цьому зрізі)"
  PIPELINE {
    uuid id PK
    uuid workspaceId FK "обов'язкове, незмінне"
    string name "1..100, унікальна серед активних у воркспейсі без урахування регістру"
    datetime createdAt
    datetime updatedAt
    datetime deletedAt "null = активний"
  }
  STAGE {
    uuid id PK
    uuid workspaceId FK "обов'язкове, незмінне; = pipeline.workspaceId (складений FK)"
    uuid pipelineId FK "обов'язкове, незмінне"
    string name "1..100, унікальна серед активних у пайплайні без урахування регістру"
    enum type "open | won | lost"
    int position "активна: щільна унікальна 0..n-1; видалена: немає значення"
    datetime createdAt
    datetime updatedAt
    datetime deletedAt "null = активна"
  }
```

| Сутність | Атрибут | Обов'язковість | Правило |
| --- | --- | --- | --- |
| Pipeline | `id` | авто | uuid, сервер |
| Pipeline | `workspaceId` | так | зі шляху; незмінний; FK, cascade |
| Pipeline | `name` | так | BR1, BR2 |
| Pipeline | `createdAt` / `updatedAt` | авто | `updatedAt`: PATCH, delete, restore (BR16) |
| Pipeline | `deletedAt` | ні (`null`) | `null` = активний (BR10) |
| Stage | `id` | авто | uuid, сервер |
| Stage | `workspaceId` | так | зі шляху; складений FK `(workspaceId, pipelineId)` → пайплайн (ADR 0007) |
| Stage | `pipelineId` | так | зі шляху; незмінний (стадію не можна перенести в інший пайплайн) |
| Stage | `name` | так | BR1, BR3 |
| Stage | `type` | так | BR4, за замовчуванням `open` |
| Stage | `position` | так для активної | BR5, BR6; керується сервером |
| Stage | `createdAt` / `updatedAt` | авто | `updatedAt`: PATCH, delete, restore (BR16) |
| Stage | `deletedAt` | ні (`null`) | BR11 |

**Кардинальність:** Workspace 1 — 0..10 активних Pipeline; Pipeline 1 — 1..20 активних Stage; Stage 0..N — Deal (CRM-040).

**Інваріанти:** (1) пайплайн і стадія належать рівно одному воркспейсу, стадія — рівно одному пайплайну того ж воркспейсу, `workspaceId`/`pipelineId` не змінюються; (2) I1 — позиції активних стадій щільні 0..n-1; (3) I2 — активний пайплайн, створений через API, має ≥ 1 активну стадію; (4) I3, I4 — ліміти; (5) I5 — унікальність назв серед активних; (6) видалений запис невидимий ніде, крім корзини (admin+) і restore; (7) `deletedAt` змінюється лише delete/restore; (8) стадії видаленого пайплайна недоступні; (9) після delete→restore пайплайна його активні стадії й позиції ті самі; (10) кожен воркспейс має «Sales» від створення (або backfill), якщо його не видалили.

## Нефункціональні вимоги

- Пагінація за ADR 0005 (D5): `PaginationQuery`, `pageOf`. `UuidOrNotFoundPipe`, `plainText`, `scoped`, `isUniqueViolation`, спільні хелпери `src/common` перевикористовуються.
- Кожен AC покривається щонайменше одним тестом; unit — валідація (BR1–BR7, межі, Cc/Cf, регістр назв), мапінг помилок сервісів (404/409/ліміти), шаблон дефолтів (BR14); e2e — S1–S11; int — S12, backfill (AC10.8–10.10, на схемі до міграції), атомарність (AC1.14, AC10.3), складений FK (AC11.9).
- Без інтерактивних транзакцій (CRM-027): кілька-рядкові операції — один SQL-оператор або batch без залежних кроків (Q1–Q4).
- Swagger: схеми запитів/відповідей, приклади для 12 операцій, 409 (create/patch/restore/delete стадії), 400 для reorder з поясненням (що саме означає розбіжність), опис дефолтного пайплайна і правил позицій; короткий розділ README.
- Міграція: таблиці `pipelines`, `stages` (обидві з `workspace_id` cascade, `deleted_at`), складений FK, частковi унікальні індекси назв/позицій, backfill; `db:drift` зелений. Нових залежностей пакетів не потрібно.

## Відкриті питання

**Блокуючих для користувача (NEEDS-INPUT) немає.** Дані користувача не видаляються назавжди (лише soft), платних сервісів і зміни скоупу немає.

Рішення BA за замовчуванням (для затвердження архітектором/PM; не блокують розробку):
- **D1.** Прапорця «дефолтний» немає; перший за `createdAt` — дефолтний для клієнта (brief). Якщо «Sales» видалено, дефолтним стає наступний.
- **D2.** Створення пайплайна з необов'язковим `stages` (1…20); без нього — 6 стадій шаблону (BR14), щоб I2 діяв без обмежувальних «порожніх» пайплайнів. Якщо архітектор вважатиме `stages` у create надто дорогим — залишити лише шаблон (AC1.2, AC1.10 випадуть, решта не змінюється).
- **D3.** Назви унікальні без урахування регістру (пайплайн у воркспейсі; стадія в пайплайні); 409; restore теж перевіряє (BR2, BR3).
- **D4.** Restore стадії — у кінець (BR15); відновлення на стару позицію не підтримується (стару позицію після ущільнення могла зайняти інша стадія).
- **D5 (переглянуто після security review #1).** Усі чотири списки (пайплайни й стадії, активні й корзини) пагінуються за ADR 0005: `{ items, total, limit, offset }`, `PaginationQuery` (limit ≤ 100, default 20), порядок повний: активні — `createdAt asc, id asc` / `position asc`, корзини — `deletedAt desc, id desc`; `sort`/`q` ігноруються. Початково (без пагінації, «обмежено лімітами 10/20») було хибним для корзини: ліміти рахують лише активні записи, видалених необмежено багато (DoS спільного процесу). Обрано пагінувати **обидва** списки, а не лише корзину: один конверт і одна схема запиту на маршрут (тип відповіді не залежить від `deleted`), ті самі Swagger/клієнт; сторінка за замовчуванням (20) містить усі активні (≤ 10 / ≤ 20), тож клієнту нічого не треба робити. `PUT .../stages/order` лишається `{ items }` (усі ≤ 20 активних стадій). Ліміти 10/20 — константи коду.
- **D6.** Видалити можна всі пайплайни (навіть останній); дефолт не створюється повторно (AC4.2, AC10.9). Створення угоди без пайплайна — 404 стадії (CRM-040).
- **D7.** `position` при create понад кількість — clamp у кінець (стійко до гонок), не 400; відсутній — у кінець.
- **D8.** Зміна `type` стадії дозволена завжди; обмеження за наявності угод — CRM-040.
- **D9.** `position` видаленої стадії в API = `null`; як зберігати — рішення архітектора (Q7).
- **D10.** Окремого `GET .../stages/:stageId` немає (стадії читають зі списку); можна додати в CRM-040 за потреби.
- **D11.** Будь-яка розбіжність списку reorder з множиною активних стадій → 400 `stageIds` (в т.ч. чужа/видалена/неіснуюча стадія; застарілий список) — без 404 і без розкриття, яка саме id помилкова; клієнт перечитує список і повторює.
- **D12.** `updatedAt` не змінюється побічними ефектами позиції (reorder, зсув, ущільнення); змінюється лише явним PATCH/delete/restore запису (BR16).
- **D13.** Backfill — за відсутністю **будь-яких** рядків `pipelines` у воркспейсі (активних або видалених), тому ідемпотентний і не воскрешає видалений «Sales» (AC10.9). `createdAt` backfill-пайплайна — момент міграції.
- **D14.** Корзина і restore стадій/пайплайнів лишаються в скоупі (малий об'єм, шаблон CRM-036); якщо зріз роздувається, виокремлюються (Q10).

Для @solution-architect (деталі реалізації, не блокують):
- **Q1.** Як створювати воркспейс + «Sales» + 6 стадій **без інтерактивної транзакції**: розширення CTE у `WorkspacesService.create` (workspace + membership + pipeline + stages `unnest`/`VALUES`, усе одним оператором після advisory lock користувача) і спосіб для реєстрації (`auth.service` зараз — вкладений Prisma create user/membership/workspace/session: чи вкладений `pipelines: { create: { stages: { create: [...] } } }` (атомарність Prisma), чи окремий batch, чи спільна SQL-функція/хелпер `createDefaultPipeline`); єдине джерело шаблону (BR14) для TS і SQL міграції; fault injection для AC1.14/AC10.3. Також як створювати пайплайн + `stages` у S1 одним оператором (CTE + `unnest ... WITH ORDINALITY`).
- **Q2.** Механізм reorder **одним оператором**: `UPDATE stages SET position = v.ord - 1 FROM unnest($ids::uuid[]) WITH ORDINALITY ...` із WHERE за `workspace_id`, `pipeline_id`, `deleted_at IS NULL` і **gate** «множина вхідних id = множина активних стадій» (кількість збігів = `array_length` = `count(*)` активних, без дублів) → 0 рядків ⇒ 400. Як уникнути тимчасових порушень часткового унікального індексу `(pipeline_id, position) WHERE deleted_at IS NULL` усередині одного `UPDATE` (індекс не відкладається): зміщення в діапазон поза 0..n (напр. два проходи в одному CTE), відмова від унікального індексу позицій на користь advisory lock + `CHECK`/тест I1, exclusion constraint DEFERRABLE, або інше; spike на PG 16.
- **Q3.** Гонки позицій: serialization point на пайплайн — advisory lock (новий namespace у `advisory-locks.ts`, місце в порядку блокувань, що документований там: ключ пайплайна після `workspaceMembers`/`ownedWorkspaces`?) як перший statement batch + другий statement із свіжим знімком (патерн spike S1 `WorkspacesService`); одним локом покрити create/insert at position, delete/ущільнення, restore, reorder, rename-не потрібен; або `SELECT … FOR UPDATE` пайплайна в CTE. Ліміт 20 і вставка/зсув у тому самому оператор-gate. Узгодити з AC12.1–12.10.
- **Q4.** Ліміт 10 пайплайнів і унікальність назви пайплайна при create/restore: lock на воркспейс (новий namespace) + gated insert, як `ownedWorkspaces`; чи достатньо лише унікального індексу + count у тому ж операторі; порядок «ліміт → назва» (BR12) і розрізнення двох 409 (повідомлення) та 404 «restore активного» в одному операторі restore.
- **Q5.** Backfill у міграції: чистий SQL (`INSERT INTO pipelines … SELECT … FROM workspaces w WHERE NOT EXISTS (SELECT 1 FROM pipelines p WHERE p.workspace_id = w.id)`, потім стадії від щойно вставлених, у **одному** операторі або з незалежними кроками), `gen_random_uuid()`, ідемпотентність (AC10.9) і тест на БД «до міграції» (`migrations.int-spec`), поведінка на великій кількості воркспейсів, блокування таблиць; чи виносити шаблон у SQL-функцію/VALUES, спільні з AC10.13.
- **Q6.** Унікальність назв без урахування регістру: `citext` (як `industry`/`email`) чи частковий унікальний індекс на `lower(name)` / ICU-колація; Unicode (кирилиця); імена часткових індексів і мапінг `P2002` (`isUniqueViolation`) на `Pipeline name already exists` / `Stage name already exists`; ICU-колація для сортування (як `name` компаній).
- **Q7.** Зберігання `position` видаленої стадії (nullable vs зберігати старе значення й не показувати); як гарантувати I1 на рівні БД (унікальний частковий індекс, `CHECK`, тест), реалізація `PipelineView.stages` без N+1 (один пакетний scoped-запит на сторінку пайплайнів, ADR 0006 п. 7), узгодженість знімка пайплайн+стадії при читанні.
- **Q8.** ADR 0007 для `stages → pipelines`: складений FK `(workspace_id, pipeline_id) → pipelines(workspace_id, id) ON DELETE NO ACTION`, `@@unique([workspaceId, id])` на `pipelines`; перевірка «пайплайн активний» **атомарно з записом** стадії (create/restore/reorder/patch/delete) — підзапит у тому ж операторі проти окремого pre-read (на відміну від ADR 0007 п. 2, де вікно безпечне, тут воно змінює позиції). Розрізнення 404 пайплайна й 404 стадії без другого раунду або з мінімальним.
- **Q9.** S0: джерело метаданих relation-полів для сторожа (Prisma DMMF/`Prisma.dmmf` vs ручна карта), рекурсивний обхід `AND/OR/NOT`/`some/none/every/is/isNot`, API `allowRelations` з обґрунтуванням, місце файлів (`test/support/`), адаптація `expectDeletedInvisible` до ресурсів без `q`/`sort` і до вкладених ресурсів (стадії), `source-hygiene` для `.sql`/`.prisma`.
- **Q10.** Розбиття PR, якщо зашкодить розмір: S0 окремим PR **перед** пайплайнами (AC0.9); restore/корзина стадій і пайплайнів (S5, S9) — окремим.
- **Q11.** Закласти зараз форму DELETE стадії/пайплайна так, щоб CRM-040 додав лише предикат «немає активних угод» в **той самий** оператор (ущільнення позицій + gate), без переписування; складений FK `deals(workspace_id, stage_id)`; чи потрібен для цього в CRM-037 щось, окрім дизайну (таблицю `deals` у цьому PR не створюємо, brief).
- **Q12.** Місце констант (ліміти 10/20, шаблон) — `src/pipelines/pipelines.constants.ts` vs env (BA: константи); чи одна NestJS-модуль `pipelines` із двома контролерами (пайплайни, стадії) чи два модулі; структура маршрутів `PUT …/stages/order` проти `:stageId` (порядок декларації, щоб `order` не потрапляв у `:stageId`).

## Definition of Ready (ORCHESTRATION §4)

- [x] У `brief.md` є проблема, цінність, скоуп, out-of-scope (CRM-037; угоди — CRM-040).
- [x] У `spec.md` кожна story (S0–S13) має AC Given/When/Then, включно з негативними кейсами (400/401/403/404/409), ізоляцією (S11, T1–T10, T5 для стадії чужого пайплайна/воркспейсу), гонками (S12) і межами лімітів.
- [x] Відкриті питання розв'язані або винесені: блокуючих для користувача немає; Q1–Q12 архітектору не блокують.
- [x] Завдання вміщується в один вертикальний зріз (M/L); S0 і restore/корзина — запасні варіанти виокремлення (Q10).
