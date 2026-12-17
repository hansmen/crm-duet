# CRM-040: Угоди (зріз 3б майлстоуну 7) — Design (+ spec, роль BA)

- **Автор:** [@solution-architect] (також BA цього тікета), 2026-12-17. Режим — економний (ORCHESTRATION §2).
- **Вхід:** brief CRM-037 (розділ «Скоуп CRM-040», рішення PM за замовчуванням), spec CRM-037 S13, design CRM-037 §4,
  handoff CRM-037 «Відкладено», ADR 0005–0009.
- **Розмір:** L, один PR; один виконавець (`backend-developer`): S0 → міграція → код → тести.
- **Нового ADR немає.** Lock угод у shared-режимі вже вирішено в ADR 0008 («Consequences»); S0 лише уточнює там
  спосіб обчислення ключа (§4.1). Посилання на контакт/компанію — ADR 0007 без змін.
- **Spike (2026-12-17, PG 16, scratch-БД `crm_spike_040`, видалена):** `pg_advisory_xact_lock_shared(6137, hashtext('a:' || NULL))`
  повертає `NULL` і **не бере** lock (strict-функції); shared-ключ видно в `pg_locks` як `ShareLock`.

## 0. Рішення (коротко)

| # | Рішення | Чому |
| --- | --- | --- |
| D1 | `deals.pipeline_id` зберігається (денормалізація) і захищений складеним FK `(workspace_id, pipeline_id, stage_id) → stages(workspace_id, pipeline_id, id)` | «Та сама воронка» при move/restore — інваріант БД; фільтр `pipelineId` і факт `noDeals` пайплайна — без join; ключ lock-а береться з рядка угоди. Стадія ніколи не змінює пайплайн ⇒ `pipeline_id` угоди незмінний |
| D2 | Записи, що «кладуть» активну угоду в стадію (create, move, restore), — batch `[pipelineStagesLock(shared), gated CTE]` READ COMMITTED; DELETE стадії й пайплайна — той самий ключ exclusive + факт `noDeals` | Без lock-а CTE видалення стадії не бачить незакоміченої вставки угоди (і навпаки) ⇒ активна угода у видаленій стадії. Shared ↔ shared не конфліктують: угоди одного пайплайна пишуться паралельно |
| D3 | Ключ lock-а обчислюється **в SQL з рядка свого воркспейсу**: `hashtext(ws || ':' || (SELECT pipeline_id FROM <pipelines|stages|deals> WHERE workspace_id = ws AND id = $id))`; чужий/неіснуючий id ⇒ `NULL` ⇒ lock не береться, оператор дає 404 | Закриває security minor 2a CRM-037 (ключ більше не з клієнтського id), без pre-read і без інтерактивної транзакції; той самий ключ для стадій, пайплайнів і угод |
| D4 | PATCH угоди не змінює стадію (`stageId` у PATCH → 400); тому PATCH і DELETE угоди — без lock-а (ADR 0007 п. 2) | Стадію змінює лише move; видалення угоди лише зменшує множину активних угод |
| D5 | `amountMinor` — `bigint`, `0 … 999 999 999 999 999` (10^15 − 1), у JSON — **число** | Межа < 2^53 ⇒ безпечне JSON-число без рядків; запас: 10^13 USD / 10^15 JPY |
| D6 | `amountMinor` і `currency` — **парою**: обидва або жодного (CHECK + Zod); PATCH змінює їх лише разом | Посилення правила brief («валюта обов'язкова, якщо є сума»): валюта без суми не має сенсу, а пара перевіряється Zod-ом без читання збереженого стану |
| D7 | Валюта: `^[A-Z]{3}$` і належність до `Intl.supportedValuesOf('currency')` (Node 22 ICU; без нової залежності); нижній регістр → 400 (без нормалізації) | Перевірка «за списком кодів» без ручного списку |
| D8 | Статус (`open|won|lost`) не зберігається: `status = stage.type`. Зміна типу стадії з угодами дозволена (S13 «рішення CRM-040») і змінює статус її угод | Немає денормалізованого стану, який треба синхронізувати |
| D9 | Проекція `stage`/`pipeline` — **завжди об'єкт** (і в корзині, де стадія/пайплайн можуть бути видалені); `contact`/`company` — `null`, якщо ціль видалена (ADR 0007) | Обов'язкове посилання (NOT NULL) і `status` без стадії неможливі; корзина — лише admin+, а видалені стадії/пайплайни admin і так бачить у їхніх корзинах |
| D10 | `restore` угоди приймає необов'язковий `{ stageId }` (лише стадія того ж пайплайна); без нього — у збережену стадію | Brief: restore у видалену стадію → 409, клієнт або відновлює стадію, або обирає іншу |

## 1. Spec

**Ролі:** member — list/get/create/PATCH/move; admin/owner — + DELETE, restore, корзина (`deleted=only`). Роль — з БД на кожному запиті.
**Помилки:** формат `AllExceptionsFilter`; 400 — масив рядків з префіксом поля; 404/409/403 — рядок. `Cache-Control: no-store`.
**Поза скоупом:** історія переміщень (CRM-039), власник, продукти, ймовірність, агрегати/сума воронки (M9), конвертація
валют, переміщення між пайплайнами, bulk, `moveDealsTo`, purge, rate limit (CRM-035), Kanban/UI, оптимістична конкурентність.

### S0. Борг CRM-037
- **AC0.1** `pipelineStagesLock` будує ключ у SQL із рядка свого воркспейсу (D3). Given id пайплайна іншого воркспейсу / неіснуючий When будь-який запис стадій, DELETE пайплайна Then 404 як раніше **і** advisory-lock 6137 не взято (int: `pg_locks` у тій самій транзакції через fault-injection або прямий виклик helper-а в `$transaction`); усі тести стадій/гонок CRM-037 зелені.
- **AC0.2** Нітпіки: U5 ловить заміну `AND` → `OR`; `_count: true` вимагає allow лише для to-many (to-one — ні) або явно задокументовано; тест «lock first» перевіряє `ops[0]` прямо; JSDoc `stages.service.ts:44` і `advisory-locks.ts` («random 32-bit collision») та ADR 0008 «Consequences» оновлено під D3.

### S1. Створення — `POST /deals`
- **AC1.1** member, `{ title, stageId }` → 201: `pipelineId`/`pipeline` зі стадії, `status` = тип стадії, решта `null`, `deletedAt: null`.
- **AC1.2** Повне тіло → 201; `amountMinor` — число (у т. ч. 999999999999999), `expectedCloseDate` — `YYYY-MM-DD`, `contact {id, firstName, lastName}`, `company {id, name}`.
- **AC1.3** Валідація (400, нічого не створено), повідомлення починається з поля:

| Поле | Невалідні значення |
| --- | --- |
| `title` | відсутнє, `""`/пробіли, 201 code point, Cc/Cf (як `plainText`), не рядок |
| `stageId` | відсутнє, не UUID, `null` |
| `amountMinor` | `-1`, `1.5`, `"100"`, `1e15` (> max), `true` |
| `currency` | `"usd"`, `"US"`, `"ABC"` (не ISO 4217), `123` |
| пара (D6) | лише `amountMinor`, лише `currency` |
| `expectedCloseDate` | `"2026-02-30"`, `"2026-1-5"`, ISO datetime, рік < 1900 або > 2999 |
| `notes` | 5001 code point |
| `contactId`/`companyId` | не UUID |
| тіло | порожнє / не JSON → 400 з `title` |

- **AC1.4** 404 цілі (нічого не створено), порядок Stage → Contact → Company:

| Ціль | Невідома | Іншого воркспейсу (T5) | Видалена | Інше |
| --- | --- | --- | --- | --- |
| `stageId` | 404 `Stage not found` | 404 `Stage not found` | 404 `Stage not found` | стадія видаленого пайплайна → 404 `Stage not found` (AC13.4) |
| `contactId` | 404 `Contact not found` | те саме | те саме | — |
| `companyId` | 404 `Company not found` | те саме | те саме | — |

- **AC1.5** (T6) `id`, `workspaceId`, `pipelineId`, `status`, `stage`, `createdAt`, `deletedAt` у тілі ігноруються (пайплайн — лише зі стадії).

### S2. Читання — `GET /deals`, `GET /deals/:dealId`
- **AC2.1** GET by id → 200 з проекцією; невідомий/чужий/видалений/некоректний id → 404 `Deal not found`.
- **AC2.2** Список: конверт ADR 0005 `{ items, total, limit, offset }`; за замовчуванням `createdAt desc, id desc`; `limit` 1–100, `offset` ≥ 0, інше → 400.
- **AC2.3** Фільтри (AND між собою; повтор параметра → 400 з назвою):

| Параметр | Поведінка |
| --- | --- |
| `q` | підрядок `title` без регістру; `% _ \` — літерали; `q=` = без фільтра; > 200 → 400 |
| `pipelineId`, `stageId` | точний збіг колонки; чужий/невідомий → порожня сторінка; не UUID → 400 |
| `status` | `open|won|lost` за типом стадії; інше → 400 |
| `contactId`, `companyId` | угоди **активної** цілі свого воркспейсу; видалена/чужа/невідома → порожня сторінка; не UUID → 400 |
| `deleted` | `exclude` (default) / `only` (корзина, admin+, інакше 403 після Zod) |

- **AC2.4** Сортування `sort ∈ title|amountMinor|expectedCloseDate|createdAt|updatedAt`, `order ∈ asc|desc`; `NULLS LAST` для `amountMinor`, `expectedCloseDate` в обох напрямках; останній ключ — `id` у тому ж напрямку; інше → 400.
- **AC2.5** Проекція без N+1: на сторінку ≤ 4 запити-посилання (стадії, пайплайни, контакти, компанії; у корзині — ≤ 6), 0 — якщо id немає. Видалений контакт/компанія → `null` (id зберігається), після restore цілі — знову об'єкт.
- **AC2.6** (D8) PATCH типу стадії `open → won` → `status` угод цієї стадії = `won` у GET і фільтрі `status=won`.

### S3. Редагування — `PATCH /deals/:dealId`
- **AC3.1** member; відсутній ключ = без змін, `null` = очистити (крім `title`: `null` → 400); `updatedAt` змінюється; порожнє тіло → 400 `body: must contain at least one of: …`.
- **AC3.2** (D6) `amountMinor` без `currency` або навпаки → 400; `{amountMinor: null, currency: null}` → очищення.
- **AC3.3** `stageId` у тілі → 400 `stageId: use POST /deals/{dealId}/move`; `pipelineId`/`status` ігноруються (T6).
- **AC3.4** `contactId`/`companyId` невідомий/чужий/видалений → 404 цілі, угода без змін; невідома угода + погана компанія → 404 `Deal not found` (порядок ADR 0007 п. 2).

### S4. Переміщення — `POST /deals/:dealId/move` `{ stageId }`
- **AC4.1** member, активна стадія того ж пайплайна → 200; `stageId`, `stage`, `status`, `updatedAt` оновлено.
- **AC4.2** У ту саму стадію → 200, рядок без змін (`updatedAt` той самий).
- **AC4.3** Помилки (рядок без змін), порядок зверху вниз:

| Випадок | Відповідь |
| --- | --- |
| тіло без `stageId` / не UUID | 400 `stageId: …` |
| угода невідома/чужа/видалена | 404 `Deal not found` |
| стадія невідома/чужа (T5)/видалена | 404 `Stage not found` |
| стадія іншого пайплайна свого воркспейсу | 409 `Stage belongs to another pipeline` |

### S5. Видалення, корзина, відновлення
- **AC5.1** admin `DELETE` → 204; далі угода невидима на всіх шляхах (`expectDeletedInvisible`), повтор → 404; контакт/компанія/стадія не змінюються.
- **AC5.2** Корзина `deleted=only` (admin+): ті самі фільтри/сортування; `stage`/`pipeline` — об'єкти навіть якщо видалені (D9).
- **AC5.3** `POST /deals/:dealId/restore` (тіло необов'язкове) → 200, угода активна у збереженій стадії; з `{ stageId }` (активна стадія того ж пайплайна) → активна в ній.
- **AC5.4** Помилки restore (нічого не змінено), порядок: не в корзині/чужа/невідома → 404 `Deal not found`; `stageId` невідома/чужа/видалена → 404 `Stage not found`; `stageId` іншого пайплайна → 409 `Stage belongs to another pipeline`; пайплайн видалений → 409 `Pipeline is deleted`; збережена стадія видалена (без `stageId`) → 409 `Stage is deleted`. Видалений контакт/компанія restore не блокує (`null`).
- **AC5.5** Матриця ролей (T7): member — list/get/create/PATCH/move 2xx, DELETE/restore/`deleted=only` → 403 `Insufficient role` (рядок без змін); admin і owner — усе; пониження ролі діє з наступного запиту.

### S6. Цілісність воронки (S13 CRM-037)
- **AC6.1** (AC13.1) DELETE стадії з ≥ 1 активною угодою → 409 `Stage has deals`, позиції й стадія без змін; лише видалені угоди → 204.
- **AC6.2** (AC13.2) DELETE пайплайна з активною угодою в будь-якій його стадії → 409 `Pipeline has deals`; лише видалені → 204.
- **AC6.3** Порядок DELETE стадії: 404 Pipeline → 404 Stage → 409 `Stage has deals` → 409 «остання стадія». DELETE пайплайна: 404 → 409 `Pipeline has deals`.
- **AC6.4** Інваріант I-D (перевіряється після кожного int-тесту гонок): немає активної угоди, чия стадія або пайплайн видалені.

### S7. Ізоляція (T1–T10, `deals-isolation.e2e-spec.ts`)
- **AC7.1** T1–T4, T6–T10 за скілом `tenant-isolation` для 7 маршрутів угод (обидві осі 404; `expectDeletedInvisible`).
- **AC7.2** T5: `stageId`/`contactId`/`companyId` воркспейсу B у create; `contactId`/`companyId` B у PATCH; `stageId` B у move і restore → 404 цілі, нічого не змінено — також для актора-члена обох воркспейсів. Фільтри `pipelineId/stageId/contactId/companyId` з id B → порожня сторінка (T4).

### S8. Гонки (`deals-concurrency.int-spec.ts`, кожна ×N ітерацій, потім I-D)

| # | Гонка | Допустимі результати |
| --- | --- | --- |
| R1 | DELETE стадії ∥ create угоди в ній | (409 has deals + 201) або (204 + 404 Stage) |
| R2 | DELETE стадії ∥ move угоди в неї | (409 + 200) або (204 + 404 Stage) |
| R3 | DELETE пайплайна ∥ create угоди в його стадію | (409 + 201) або (204 + 404 Stage) |
| R4 | DELETE стадії ∥ restore угоди в неї | (409 + 200) або (204 + 409 Stage is deleted) |
| R5 | 2× create угод у той самий пайплайн; 2× move однієї угоди в різні стадії | обидва 2xx (shared не блокує); фінальна стадія — одна з двох |

- **AC8.1** R1–R5 з таблиці; I-D = 0 рядків.

### S9. Схема й контракт
- **AC9.1** (`schema.int-spec`) складені FK: угода зі стадією/контактом/компанією іншого воркспейсу → 23503; `pipeline_id` ≠ пайплайну стадії → 23503; CHECK-и §3.2 (сума поза межами, `usd`, пара) → 23514; `amount_minor` — `bigint`; `db:drift` зелений.
- **AC9.2** Swagger: 7 маршрутів угод з Zod-схемами, кодами, описом масштабу `amountMinor` (мінорні одиниці валюти; JPY 0, USD 2 знаки — відповідальність клієнта); 409-и стадій/пайплайнів додано до їхніх DELETE.

**Разом: 30 AC.**

## 2. API-контракт

База `/v1/workspaces/:workspaceId/deals`; `:dealId` — `UuidOrNotFoundPipe` (некоректний → 404 `Deal not found`); guard-и як у контактів.

| Метод | Шлях | Роль | Тіло / query | Успіх | Помилки |
| --- | --- | --- | --- | --- | --- |
| GET | `/deals` | member (`only` → admin) | `ListDealsQuery` | 200 `DealList` | 400, 401, 403, 404 ws |
| POST | `/deals` | member | `CreateDealBody` | 201 `DealView` | 400, 404 Stage/Contact/Company |
| GET | `/deals/:dealId` | member | — | 200 | 404 Deal |
| PATCH | `/deals/:dealId` | member | `UpdateDealBody` | 200 | 400, 404 Deal/Contact/Company |
| POST | `/deals/:dealId/move` | member | `MoveDealBody` | 200 | 400, 404 Deal/Stage, 409 other pipeline |
| DELETE | `/deals/:dealId` | admin | — | 204 | 403, 404 |
| POST | `/deals/:dealId/restore` | admin | `RestoreDealBody` | 200 | 400, 403, 404 Deal/Stage, 409 ×3 |

Зміни наявних: `DELETE /pipelines/:id` + 409 `Pipeline has deals`; `DELETE /pipelines/:p/stages/:s` + 409 `Stage has deals`.

### 2.1 Zod (`src/deals/deals.schemas.ts`)
```ts
export const MAX_AMOUNT_MINOR = 999_999_999_999_999; // 10^15 - 1 < 2^53 (D5)
const optional = <T extends z.ZodType>(t: T) => t.nullable().optional();
export const DealTitle = plainText({ max: 200 });
export const AmountMinor = z.int().min(0).max(MAX_AMOUNT_MINOR);
export const Currency = z.string().regex(/^[A-Z]{3}$/, 'must be 3 upper-case letters')
  .refine(isIsoCurrency, 'must be an ISO 4217 currency code');         // src/common/currency.ts, Set з Intl (D7)
export const CloseDate = z.iso.date().refine((d) => d >= '1900-01-01' && d <= '2999-12-31', 'must be between 1900-01-01 and 2999-12-31');
// Notes = plainText({ max: 5000, multiline: true }) — перенести з contacts.schemas у src/common/text.ts і реекспортувати.

const pairOk = (b: { amountMinor?: number | null; currency?: string | null }) =>
  (b.amountMinor ?? null) === null ? (b.currency ?? null) === null : (b.currency ?? null) !== null;

export const CreateDealBody = z.object({
  title: DealTitle, stageId: UuidField,
  amountMinor: optional(AmountMinor), currency: optional(Currency),
  contactId: optional(UuidField), companyId: optional(UuidField),
  expectedCloseDate: optional(CloseDate), notes: optional(Notes),
}).prefault({} as never)
  .refine(pairOk, { message: 'amountMinor and currency must be set together', path: ['currency'] });

export const UPDATABLE = ['title', 'amountMinor', 'currency', 'contactId', 'companyId', 'expectedCloseDate', 'notes'] as const;
export const UpdateDealBody = z.object({
  title: DealTitle.optional(), amountMinor: optional(AmountMinor), currency: optional(Currency),
  contactId: optional(UuidField), companyId: optional(UuidField),
  expectedCloseDate: optional(CloseDate), notes: optional(Notes),
  stageId: z.unknown().optional(),                                      // лише щоб дати 400 нижче (AC3.3)
}).prefault({} as never)
  .refine((b) => b.stageId === undefined, { message: 'use POST /deals/{dealId}/move', path: ['stageId'] })
  .refine((b) => UPDATABLE.some((k) => b[k] !== undefined), { message: `must contain at least one of: ${UPDATABLE.join(', ')}`, path: ['body'] })
  .refine((b) => (b.amountMinor === undefined) === (b.currency === undefined) && pairOk(b),
          { message: 'amountMinor and currency must be set together', path: ['currency'] });

export const MoveDealBody = z.object({ stageId: UuidField }).prefault({} as never);
export const RestoreDealBody = z.object({ stageId: UuidField.optional() }).prefault({} as never);

export const DEAL_SORTS = ['title', 'amountMinor', 'expectedCloseDate', 'createdAt', 'updatedAt'] as const;
export const ListDealsQuery = PaginationQuery.extend({
  q: queryText(200), pipelineId: UuidField.optional(), stageId: UuidField.optional(),
  status: z.enum(['open', 'won', 'lost']).optional(),
  contactId: UuidField.optional(), companyId: UuidField.optional(),
  sort: z.enum(DEAL_SORTS).default('createdAt'), order: z.enum(['asc', 'desc']).default('desc'),
  deleted: z.enum(['exclude', 'only']).default('exclude'),
});

export const DealView = z.object({
  id: z.uuid(), title: z.string(),
  pipelineId: z.uuid(), pipeline: z.object({ id: z.uuid(), name: z.string() }),
  stageId: z.uuid(), stage: z.object({ id: z.uuid(), name: z.string(), type: StageTypeEnum }),
  status: StageTypeEnum,
  amountMinor: z.int().nullable(), currency: z.string().nullable(),
  contactId: z.uuid().nullable(), contact: z.object({ id: z.uuid(), firstName: z.string(), lastName: z.string().nullable() }).nullable(),
  companyId: z.uuid().nullable(), company: CompanyRef.nullable(),
  expectedCloseDate: z.iso.date().nullable(), notes: z.string().nullable(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable(),
});
export const DealList = pageOf(DealView);
```
Приклад відповіді: `{ "id": "…", "title": "ACME renewal", "pipelineId": "…", "pipeline": { "id": "…", "name": "Sales" }, "stageId": "…", "stage": { "id": "…", "name": "Proposal", "type": "open" }, "status": "open", "amountMinor": 1250000, "currency": "USD", "contactId": null, "contact": null, "companyId": "…", "company": { "id": "…", "name": "ACME" }, "expectedCloseDate": "2027-01-31", "notes": null, "createdAt": "…Z", "updatedAt": "…Z", "deletedAt": null }`.

Константи повідомлень (`deals.constants.ts`): `Deal not found`, `Stage belongs to another pipeline`, `Stage is deleted`, `Pipeline is deleted`; у `pipelines.constants.ts`: `STAGE_HAS_DEALS_MESSAGE = 'Stage has deals'`, `PIPELINE_HAS_DEALS_MESSAGE = 'Pipeline has deals'`.

## 3. Модель даних і міграція `add_deals`

### 3.1 `deals`

| Поле | Колонка | Тип | Null | Примітка |
| --- | --- | --- | --- | --- |
| `id` | `id` | `uuid` | ні | `gen_random_uuid()` |
| `workspaceId` | `workspace_id` | `uuid` | ні | FK → workspaces CASCADE; спільне в усіх relation |
| `pipelineId` | `pipeline_id` | `uuid` | ні | частина FK стадії (D1) |
| `stageId` | `stage_id` | `uuid` | ні | |
| `title` | `title` | `text` | ні | |
| `amountMinor` | `amount_minor` | `bigint` (Prisma `BigInt`) | так | |
| `currency` | `currency` | `text` | так | |
| `contactId` / `companyId` | `contact_id` / `company_id` | `uuid` | так | MATCH SIMPLE |
| `expectedCloseDate` | `expected_close_date` | `date` (`@db.Date`) | так | |
| `notes` | `notes` | `text` | так | |
| `createdAt` / `updatedAt` / `deletedAt` | … | `timestamptz(3)` | як у contacts | |

```prisma
stage   Stage    @relation(fields: [workspaceId, pipelineId, stageId], references: [workspaceId, pipelineId, id], onDelete: NoAction, onUpdate: NoAction)
contact Contact? @relation(fields: [workspaceId, contactId], references: [workspaceId, id], onDelete: NoAction, onUpdate: NoAction)
company Company? @relation(fields: [workspaceId, companyId], references: [workspaceId, id], onDelete: NoAction, onUpdate: NoAction)
@@index([workspaceId, createdAt, id])
@@index([workspaceId, updatedAt, id])
@@index([workspaceId, title, id])
@@index([workspaceId, amountMinor, id])
@@index([workspaceId, expectedCloseDate, id])
@@index([workspaceId, pipelineId, stageId])   // фільтри, noDeals стадії/пайплайна, referencing-сторона FK стадії
@@index([workspaceId, contactId])
@@index([workspaceId, companyId])
@@map("deals")
```
Нові цілі FK: `Stage @@unique([workspaceId, pipelineId, id])`, `Contact @@unique([workspaceId, id])` (Company вже має). Згенеровані unique inputs `workspaceId_pipelineId_id`, `workspaceId_id` (contact) — **заборонені**, коментар у схемі (ADR 0007 п. 4). Зворотні поля: `Workspace.deals`, `Stage.deals`, `Contact.deals`, `Company.deals` (лише для Prisma; relation-читання не використовуються — guard S0).

### 3.2 Вручну в міграції (drift сліпий — перевіряє `schema.int-spec`, AC9.1)
```sql
ALTER TABLE "deals" ADD CONSTRAINT "deals_amount_minor_check" CHECK ("amount_minor" BETWEEN 0 AND 999999999999999);
ALTER TABLE "deals" ADD CONSTRAINT "deals_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "deals" ADD CONSTRAINT "deals_amount_currency_check" CHECK (("amount_minor" IS NULL) = ("currency" IS NULL));
```
Backfill немає (нова таблиця; два нові unique-індекси на `stages`/`contacts` тривіально унікальні, бо містять PK). Міграція генерується `prisma migrate dev --create-only`, CHECK-и дописуються в кінець.

## 4. Сервіси, lock-и, оператори

### 4.1 Lock (`src/common/advisory-locks.ts`, S0 + CRM-040)
```ts
export type PipelineLockTarget = { pipelineId: string } | { stageId: string } | { dealId: string };
/** 6137: key = hashtext(ws || ':' || pipeline id READ FROM A ROW OF THIS WORKSPACE); unknown/foreign id → NULL → no lock. */
export function pipelineStagesLock(prisma, workspaceId, target: PipelineLockTarget, mode: 'exclusive' | 'shared' = 'exclusive'): Prisma.PrismaPromise<number>;
```
SQL: `SELECT pg_advisory_xact_lock[_shared](6137, hashtext(${ws}::uuid::text || ':' || (<sub>)::text))`, де `<sub>` —
`SELECT id FROM pipelines WHERE workspace_id = ws AND id = $p` | `SELECT pipeline_id FROM stages WHERE workspace_id = ws AND id = $s` | `SELECT pipeline_id FROM deals WHERE workspace_id = ws AND id = $d`.
Без умови `deleted_at` **навмисно** (restore читає видалені рядки; стан перевіряє наступний оператор) — коментар у коді. Ім'я функції — `Prisma.raw` з двох констант, не з вводу. Текст ключа збігається для всіх трьох джерел (`uuid::text`).

| Операція | Ключ 6137 | Режим |
| --- | --- | --- |
| усі записи стадій (як у CRM-037) | `{ pipelineId }` з path | exclusive |
| DELETE пайплайна (новий batch, раніше без lock-а) | `{ pipelineId }` | exclusive |
| create угоди | `{ stageId }` з тіла | shared |
| move угоди, restore угоди | `{ dealId }` | shared |
| PATCH, DELETE угоди, читання | — | — |

LOCK ORDER не змінюється: жодна операція угоди не бере інших ключів. Усі batch — `$transaction([lock, statement], { isolationLevel: ReadCommitted })`: снапшот оператора береться після lock-а (CRM-006 S1).

### 4.2 Оператори (`src/deals/deal-statements.ts`, чисті builder-и `Prisma.sql`, усі значення — параметри)
Повертають один рядок: факти + `deal` (JSON з camelCase-аліасами, як `StageRow`; `amountMinor` — JSON-число, дата — `YYYY-MM-DD`, timestamptz нормалізуються мапером). Кожна таблиця — з `workspace_id = ws` і явним `deleted_at`.

- **`createDealSql(ws, b, now)`**: `st` = активна стадія `id = $stage` ⨝ активний пайплайн (той самий ws); факти `stageFound`, `contactFound` (`$c IS NULL OR EXISTS активного контакту ws`), `companyFound`; `ins` = `INSERT INTO deals (… pipeline_id = st.pipeline_id …) SELECT … FROM st, facts WHERE усі факти RETURNING …`. Сервіс: Stage → Contact → Company 404.
- **`moveDealSql(ws, dealId, stageId, now)`**: `d` = активна угода; `st` = активна стадія ⨝ активний пайплайн; факти `dealFound`, `stageFound`, `samePipeline` (`d.pipeline_id = st.pipeline_id`); `upd` = `UPDATE deals SET stage_id = st.id, updated_at = now FROM d, st, facts WHERE deals.workspace_id = ws AND deals.id = d.id AND deals.deleted_at IS NULL AND gate AND deals.stage_id <> st.id RETURNING …`; `deal = COALESCE((SELECT row_to_json FROM upd), <рядок d як є>)` — ідемпотентний no-op теж повертає рядок (AC4.2).
- **`restoreDealSql(ws, dealId, stageId | null, now)`**: `d` = угода в корзині; `tgt` = `COALESCE($stage, d.stage_id)`; `st` = стадія `tgt` ws (будь-якого стану) + стан її пайплайна; факти `dealFound`, `stageFound` (якщо `$stage` задано: активна), `samePipeline`, `pipelineActive`, `stageActive`; `UPDATE deals SET deleted_at = NULL, stage_id = tgt, updated_at = now … WHERE gate`. Порядок помилок — AC5.4.
- **`deleteStageSql`** (наявний) + факт `"noDeals" = NOT EXISTS (SELECT 1 FROM deals WHERE workspace_id = ws AND pipeline_id = $p AND stage_id = t.id AND deleted_at IS NULL)` у gate.
- **`deletePipelineSql(ws, id, now)`** (новий, замінює `updateMany`): `target` = активний пайплайн; факти `found`, `noDeals` (`deals WHERE workspace_id = ws AND pipeline_id = $id AND deleted_at IS NULL`); `UPDATE pipelines SET deleted_at = now, updated_at = now WHERE gate`. Стадії не чіпаються (BR10 CRM-037).

### 4.3 `DealsService` (`src/deals/`, Controller → Service → Prisma)

| Метод | Реалізація |
| --- | --- |
| `list` | 403 для `only`/member до БД; `where` = `scoped(ws, state)` + `title contains escapeLike(q) insensitive` + колонки `pipelineId`, `stageId` + `status` → `stage: { is: { ...scoped(ws), type } }` (корзина: `OR` активної і видаленої стадії) + `contactId, contact: { is: scoped(ws) }`, те саме для компанії; `findMany` (flat `SELECT`) ∥ `count`; `withRefs` |
| `get` | `findFirst({ ...scoped(ws), id })` → 404 → `withRefs` |
| `create` | batch `[pipelineStagesLock(ws, { stageId }, 'shared'), createDealSql]` → факти → 404 → `withRefs` |
| `update` | як `ContactsService.update`: паралельні pre-check-и активних контакту/компанії (ADR 0007 п. 2), на шляху 404 цілі — перевірка існування угоди; `updateManyAndReturn({ where: scoped, data: whitelist UPDATABLE, amountMinor → BigInt })` → `[]` → 404 |
| `move` | batch `[lock(ws, { dealId }, 'shared'), moveDealSql]` |
| `remove` | `updateMany({ where: scoped, data: { deletedAt } })` → `count !== 1` → 404 |
| `restore` | batch `[lock(ws, { dealId }, 'shared'), restoreDealSql]` |

**`withRefs(ctx, rows, state)` — проекція без N+1** (ADR 0007 п. 3): distinct id → один `Promise.all` з до 4 запитів:
`stage.findMany({ where: { ...scoped(ws), id: { in } }, select: { id, name, type } })`, `pipeline.findMany(… { id, name })`,
`contact.findMany(… { id, firstName, lastName })`, `company.findMany(… { id, name })`; для корзини стадії й пайплайни —
ще по одному `scoped(ws, 'deleted')`-запиту (D9). Порожній набір id — без запиту. Стадія/пайплайн не знайдені для
рядка → `Error('deal reference invariant')` (500; можливо лише при порушенні I-D). `BigInt` → `Number` у мапері
(безпечно за D5), дата → `toISOString().slice(0, 10)`.

### 4.4 Зміни в `pipelines`
- `StagesService` — новий виклик `pipelineStagesLock(this.prisma, ws, { pipelineId })`; `remove` мапить `noDeals = false` → 409 `Stage has deals` (після 404-х, до «остання»).
- `PipelinesService.remove` — batch `[pipelineStagesLock(ws, { pipelineId: id }), deletePipelineSql]`: `!found` → 404, `!noDeals` → 409.
- Swagger обох DELETE — новий 409.

## 5. Ізоляція
Як CRM-036/037 §5. T5: (1) ціль у SQL-операторах — лише через `workspace_id = ws` + стан; у Prisma — `scoped()`;
(2) складені FK — інваріант БД для стадії (з пайплайном), контакту, компанії; (3) чужий id у lock-у не бере lock (D3) і
дає той самий 404, що й невідомий; (4) фільтри з чужими id — порожня сторінка; (5) 409 `Stage belongs to another
pipeline` можливий лише для стадії свого воркспейсу (для чужої — 404), тож не є оракулом.

## 6. План для одного виконавця (`backend-developer`)
1. **S0** (AC0.1–0.2): новий `pipelineStagesLock` (D3) + оновити 5 викликів стадій; unit на SQL helper-а (shared/exclusive, три джерела, `Prisma.raw` лише константи); int: чужий id → 0 рядків 6137 у `pg_locks`; нітпіки; JSDoc + ADR 0008 «Consequences». Запустити лише unit + `pipelines-concurrency`.
2. **Міграція** `add_deals` (§3) + `schema.int-spec` (AC9.1) + `db:drift`.
3. **Код**: `src/common/currency.ts` (+spec), перенесення `Notes`; `src/deals/*` (schemas, constants, deal-statements, service, controller, module; `app.module`); зміни `pipelines` (§4.4).
4. **Тести** (TDD у межах кроку 3): unit — `deals.schemas.spec` (таблиця AC1.3/3.2/3.3), `deal-statements.spec` (кожна таблиця з `workspace_id` і `deleted_at`, параметри, U5-мутації gate), `deals.service.spec` (`guardedPrisma`: факти → помилки в порядку, `withRefs` ≤ 4/6 запитів, `BigInt`), доповнити `pipeline-statements.spec` (`noDeals`, `deletePipelineSql`); e2e — `deals.e2e-spec`, `deals-isolation.e2e-spec`, доповнення `pipelines.e2e-spec`/`stages.e2e-spec`; int — `deals-concurrency.int-spec` (R1–R5 + I-D). Хелпер `test/support/deals.ts` (`createDeal`, `invariantID`).
5. **Один раз перед handoff:** build, typecheck, lint, test, test:e2e, db:drift.

## 7. Матриця AC ↔ тести

| AC | Unit | E2E | Int |
| --- | --- | --- | --- |
| 0.1 | `advisory-locks.spec` | — | `pipelines-concurrency` (pg_locks + наявні гонки) |
| 0.2 | `prisma-fake.spec`, `pipeline-statements.spec`, `stages.service.spec` | — | — |
| 1.1–1.2, 1.5 | — | `deals.e2e` | — |
| 1.3, 3.2, 3.3 | `deals.schemas.spec` | `deals.e2e` (по 1 кейсу на поле) | — |
| 1.4, 3.4, 4.3, 5.4 | `deals.service.spec` (порядок) | `deals.e2e` | — |
| 2.1–2.4, 2.6 | `deals.service.spec` (`orderOf`, where) | `deals.e2e` | — |
| 2.5 | `deals.service.spec` (кількість запитів) | `deals.e2e` (null/restore цілі) | — |
| 3.1, 4.1–4.2, 5.1–5.3 | — | `deals.e2e` | — |
| 5.5, 7.1, 7.2 | — | `deals-isolation.e2e` | — |
| 6.1–6.3 | `pipeline-statements.spec`, `pipelines/stages.service.spec` | `stages.e2e`, `pipelines.e2e` | — |
| 6.4, 8.1 | — | — | `deals-concurrency.int` |
| 9.1 | — | — | `schema.int` |
| 9.2 | — | `deals.e2e` (Swagger JSON містить маршрути) | — |

## 8. Ризики
- **Lock-контенція:** будь-який запис стадій (exclusive) на мілісекунди блокує записи угод пайплайна; прийнятно (запис стадій рідкий).
- **S0 змінює семантику lock-а** для чужого id (lock не береться) — оператори вже повертають 404 за `pipe`; захищено наявними тестами гонок і AC0.1.
- **3-польовий складений FK + `workspaceId` у 4 relation** — Prisma це підтримує (ADR 0007 spike — 2 поля); парсер relation у `test/support/prisma-schema-relations.ts` може не знати 3 полів — перевірити першим у кроці 2.
- **BigInt:** `JSON.stringify(BigInt)` кидає — мапер обов'язково `Number(...)`; unit-тест на 999999999999999.
- **ICU-список валют** залежить від Node; unit фіксує `USD/EUR/UAH/JPY` ✓ і `ABC` ✗. Заміна на статичний список — за потреби.
- **Сортування `title`** — колація БД за замовчуванням (як `companies.name`), не ICU.

## 9. Питання до користувача
NEEDS-INPUT немає (видалення лише soft, платних сервісів немає, скоуп = brief). Прийняті дефолти, які можна змінити до
реалізації: D5 (межа 10^15 − 1, JSON-число), D6 (сума й валюта лише парою), D9 (видалені стадія/пайплайн у корзині угод показуються).
