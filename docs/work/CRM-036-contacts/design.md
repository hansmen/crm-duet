# CRM-036: Контакти (другий CRM-зріз M7) — Design

- **Автор:** @solution-architect, 2026-12-14
- **Вхід:** `spec.md` (S0–S8, 157 AC, BR1–BR22, D1–D12, Q1–Q7), `log.md`, `docs/work/CRM-007-contacts-companies/{design,handoff}.md`, ADR 0002–0006, `apps/api/src/{companies,common}/*`, `src/auth/auth.schemas.ts`, `prisma/schema.prisma` і міграції, `test/support/*`.
- **ADR:** [`0007-tenant-safe-references-between-resources.md`](../../adr/0007-tenant-safe-references-between-resources.md) — **accepted** (посилання між ресурсами воркспейсу: складений FK, перевірка активного батька, читання to-one, частковий unique + 409). [`0006`](../../adr/0006-soft-delete-pattern.md) — доповнено розділом *Amendments* (п. 6 перевірено spike-ом, п. 7 уточнено через 0007).
- **Міграція є** (§3) → наступний етап **@database-engineer**, потім **@backend-developer**.
- **NEEDS-INPUT:** немає. Усі варіанти нижче нерівноцінні (обґрунтовано spike-ами); дефолти BA D1–D12 приймаю без змін.

### Spike-и (2026-12-14, PostgreSQL 16.15 локально, scratch-БД `crm_spike_036` — видалена; Prisma 7.10.1 + `@prisma/adapter-pg`, клієнт згенеровано в scratchpad зі схемою = поточна + `Contact`)

| # | Що перевіряли | Результат |
| --- | --- | --- |
| S1 | `previewFeatures += "partialIndexes"`, `@@unique([workspaceId, email], where: { deletedAt: null }, map: "contacts_workspace_id_email_active_key")` | `prisma validate` OK; `migrate diff` генерує `CREATE UNIQUE INDEX "contacts_workspace_id_email_active_key" ON "contacts"("workspace_id", "email") WHERE ("deleted_at" IS NULL)`; після застосування **`db:drift` порожній** (exit 0). Якщо в БД той самий індекс **без** `WHERE` — diff показує `DROP` + `CREATE … WHERE` → drift ловить втрату предиката |
| S2 | Помилка унікальності через adapter-pg | `create`, `updateManyAndReturn` (PATCH email) і `updateManyAndReturn` (restore, `deletedAt: null`) → `PrismaClientKnownRequestError` **`P2002`**, `meta.driverAdapterError.cause = { originalCode: "23505", kind: "UniqueConstraintViolation", constraint: { index: "contacts_workspace_id_email_active_key" }, table: "contacts" }`. **`meta.target` відсутній.** `DUP@x.test` проти `dup@x.test` → конфлікт (citext) |
| S3 | Складений FK `(workspace_id, company_id) → companies(workspace_id, id)` у Prisma (поле `workspaceId` спільне для `workspace` і `company`) | Валідно; потрібен `@@unique([workspaceId, id])` на `Company` (→ `companies_workspace_id_id_key`). Контакт W із компанією W2 (через `create` і `updateManyAndReturn`) → **`P2003`** (`contacts_workspace_id_company_id_fkey`). `companyId: null` у `updateManyAndReturn` → `company_id = NULL` (MATCH SIMPLE, FK не перевіряється) |
| S4 | `onDelete: NoAction` складеного FK + видалення воркспейсу | `workspace.delete` → каскад видаляє і компанії, і контакти (NO ACTION перевіряється в кінці оператора) — OK. Prisma-дефолт для optional relation (`SetNull`) обнулив би й `workspace_id` (NOT NULL) — неприйнятний |
| S5 | Relation `select` (`company: { select: { id, name, deletedAt } }`) | `findMany(take 100)` → **2 запити** (`contacts` + `companies WHERE id IN (…)`), без транзакції — не N+1. Але `create`/`updateManyAndReturn` з relation select → Prisma виконує **неявну транзакцію** (`INSERT`/`UPDATE` + `SELECT` + `COMMIT`) — транзакційний шлях adapter-pg, клас ризику CRM-027. Видалена компанія приходить з `name` (фільтра на to-one немає) |
| S6 | Relation-фільтр у `where`: `company: { is: { workspaceId, deletedAt: null } }` | Один SQL: `LEFT JOIN companies j0 ON (j0.workspace_id, j0.id) = (contacts.workspace_id, contacts.company_id) WHERE … j0.deleted_at IS NULL AND j0.id IS NOT NULL` |
| S7 | `orderBy: { lastName: { sort, nulls: 'last' } }` + індекси (`EXPLAIN`, 40 000 рядків / 20 воркспейсів, `enable_seqscan=off`) | SQL: `ORDER BY last_name ASC NULLS LAST, id ASC` / `DESC NULLS LAST, id DESC`. Індекс `(workspace_id, last_name, id)` дає `Index Scan` + `LIMIT` для **asc** (NULLS LAST — дефолт b-tree ASC). Для **desc NULLS LAST** — `Sort` (top-N) по активних контактах воркспейсу (backward scan дає NULLS FIRST). Ручний індекс `(workspace_id, last_name DESC NULLS LAST, id DESC)` прибирає `Sort`, але **`migrate diff` NULLS-порядок не бачить** (як колацію) |
| S8 | Колація `und-x-icu` на `first_name`, `last_name`, `email` (`CITEXT COLLATE "und-x-icu"`) | Працює; `db:drift` колацію не бачить (як CRM-007 S5). Унікальність citext+ICU (S2) і `ILIKE` по citext працюють |
| S9 | Генерована колонка `full_name … GENERATED ALWAYS AS (first_name \|\| COALESCE(' ' \|\| last_name, '')) STORED` | Prisma бачить її як `DEFAULT` → `db:drift` хоче `DROP DEFAULT`; «лікується» лише хаком `@default(dbgenerated("…"))` + ручною правкою міграції. **Відкинуто** (§3.3) |
| S10 | `q` по повному імені без нової колонки: `OR` з `firstName/lastName/email contains q` + для кожного пробілу `i` у `q`: `firstName endsWith q[0..i) AND lastName startsWith q(i..]` (усе `mode: 'insensitive'`, ILIKE) | `олена ков`, `Олена Коваль`, `а к` → «Олена Коваль»; `zed` → «Zed»; `zed x` → нічого; `anna  maria x` → «Anna  Maria X»; `a m` → нічого (у «Anna  Maria» два пробіли). Еквівалентно `(first_name \|\| ' ' \|\| last_name) ILIKE '%q%'` (§3.3) |
| S11 | Prisma-клієнт для часткового unique | Генерує `ContactWhereUniqueInput.workspaceId_email` — **без** предиката `deleted_at IS NULL`: `findUnique/upsert/connect` за ним може повернути видалений рядок. Заборонено (R3) |

## Відповіді на питання BA (Q1–Q7)

| # | Рішення |
| --- | --- |
| **Q1** частковий unique email + 409 | `previewFeatures = ["postgresqlExtensions", "partialIndexes"]`; у `Contact`: `@@unique([workspaceId, email], where: { deletedAt: null }, map: "contacts_workspace_id_email_active_key")` — **Prisma-декларація, не ручна SQL**: `db:drift` бачить індекс і втрату `WHERE` (S1). Ім'я індексу задано явно (`map`), бо від нього залежить мапінг. Новий `src/common/prisma-errors.ts`: `isUniqueViolation(err, index)` = `P2002` **і** `meta.driverAdapterError.cause.constraint.index === index` (S2; `meta.target` в adapter-pg немає). Сервіс контактів мапить на `ConflictException('Contact with this email already exists')` **лише** для `CONTACT_EMAIL_UNIQUE`; будь-яка інша помилка (інший P2002, P2003) — rethrow → 500 (сигнал бага). Точки мапінгу: `create`, `update` (`updateManyAndReturn`), `restore` (`updateManyAndReturn`). Жодного `SELECT` перед записом — інваріант дає індекс (AC1.32, AC3.22, AC6.12, AC6.13) |
| **Q2** «компанія — активна, того ж воркспейсу» | **Складений FK** `contacts(workspace_id, company_id) → companies(workspace_id, id)` `ON DELETE NO ACTION ON UPDATE NO ACTION` + `@@unique([workspaceId, id])` на `Company` (S3/S4) — крос-воркспейсний зв'язок неможливий на рівні БД (AC7.6, AC8.10 — інваріант, а не дисципліна). **Активність** — перевірка в сервісі `company.findFirst({ where: { ...scoped(ws), id }, select: { id: true } })` перед записом; `null` → 404 `Company not found`. **Advisory lock / умовний INSERT … SELECT / транзакція — не потрібні**, див. §4.3: soft delete не прибирає рядок, тож FK лишається валідним; гонка «create/PATCH vs soft delete компанії» дає лише один із двох допустимих результатів AC8.9/AC3.23 (201/200 з `company` об'єктом або `null`, або 404), **ніколи 500**; hard delete компанії не існує (лише каскад воркспейсу, який забирає й контакт) |
| **Q3** `notes` у списку | **Лишаємо** (D9, як CRM-007 Q3): одна схема `ContactView`, BR13/AC4.1 без змін. Найгірший випадок ≈ 2 МБ на сторінку 100×5000; оптимізація (`fields=`/легкий view) — окремим тікетом після заміру, спільно для companies і contacts |
| **Q4** індекси, колація, NULLS LAST, `q` | `first_name`, `last_name` — `TEXT COLLATE "und-x-icu"`; `email` — `CITEXT COLLATE "und-x-icu"` (той самий детермінований порядок у dev/CI/prod, BR10; S8). Індекси `(workspace_id, <sort>, id)` для п'яти ключів + `(workspace_id, company_id)` (§3.2). NULLS LAST — Prisma `orderBy: { [sort]: { sort: order, nulls: 'last' } }` для `lastName`/`email` (S7); `desc` по цих двох — top-N `Sort` (прийнято, R6). `q` — `OR` по `firstName`/`lastName`/`email` + розбиття по пробілах для повного імені (S10), **без** генерованої колонки (S9) |
| **Q5** `company { id, name }` без N+1 і витоку | **Пакетний scoped-lookup** `withCompanies(ctx, rows)`: один `company.findMany({ where: { ...scoped(ws), id: { in: distinctIds } }, select: { id: true, name: true } })` на будь-яку кількість рядків (0 id → без запиту) і мапа `id → {id,name}`. Видалені компанії **не завантажуються взагалі**, кожен виклик проходить через `scoped()` і видимий сторож-тесту (AC0.9: делегати `contact` + `company`). Relation `select` відкинуто: на записах дає неявну транзакцію (CRM-027, S5), на читаннях тягне `name` видаленої компанії й ховає виклик від сторожа. Для фільтра `companyId` (D8) — relation-фільтр у `where` (S6) |
| **Q6** розбиття PR | **Один PR**, S0 — **першими комітами** гілки (як AC0.8/D12), без коду контактів; після S0-коміту всі гейти зелені з тією ж кількістю тестів. Restore/корзину не виносимо (патерн ADR 0006 має з'явитися цілісно). Обґрунтування — §8 |
| **Q7** хелпери S0 і `\uXXXX` | Хелпери — **`test/support/prisma-fake.ts`** (+ самоперевірка `test/support/prisma-fake.spec.ts`, її підхоплює unit-конфіг `**/*.spec.ts`); імпорт зі `src/**/*.spec.ts` відносним шляхом `../../test/support/prisma-fake.js`. Не в `src/`: `tsconfig.build.json` збирає `src` (не-spec файл потрапив би в `dist`). `\uXXXX` — **unit-тест `test/unit/source-hygiene.spec.ts`** (без залежностей), а не правило лінтера: `oxlint` `no-irregular-whitespace` за замовчуванням пропускає рядки і не покриває `\p{Cf}` (ZWJ, bidi, BOM усередині) — саме те, що треба ловити (§7) |

### Уточнення спеки (архітектурні, не рішення користувача)
1. **AC4.16 `companyId=` (порожній) → 400**, на відміну від `q=`/`email=` (порожні — без фільтра). Так і в спеці; фіксую явно, бо схема відрізняється від `queryText`.
2. **Формат uuid у тілі/query** перевіряється тим самим правилом, що й у pipe (`isUuidShaped`: 8-4-4-4-12 hex, будь-яка версія), а не `z.uuid()` (Zod 4 перевіряє RFC-варіант/версію; розбіжність з pipe дала б 400 на id, які шлях приймає). Значення канонізується в нижній регістр (AC1.23, AC4.15).
3. **AC3.14/BR18 для PATCH з невалідною компанією і неіснуючим контактом** → 404 `Contact not found` (контакт перевіряється лише на шляху помилки компанії, §4.2). Для `create` контакта немає, тож 404 компанії → 409 (AC1.26) природно.

## 1. Огляд

```
src/common/prisma-errors.ts          NEW  isUniqueViolation(err, index)                       (Q1)
src/common/email.ts                  NEW  Email (перенесено з auth.schemas.ts без змін)        (BR2: «той самий валідатор, не копія»)
src/auth/auth.schemas.ts             CHANGE  import { Email } from '../common/email.js'
src/contacts/contacts.module.ts      NEW  controllers: [ContactsController], providers: [ContactsService, WorkspaceMembershipGuard]
src/contacts/contacts.controller.ts  NEW  @Controller('workspaces/:workspaceId/contacts') + @WorkspaceScoped()
src/contacts/contacts.service.ts     NEW  бізнес-логіка; Prisma-делегати contact і company, лише через scoped()
src/contacts/contacts.schemas.ts     NEW  Zod: body/query/view/list
src/app.module.ts                    CHANGE  imports += ContactsModule
prisma/schema.prisma + migrations/<ts>_add_contacts   NEW/CHANGE (database-engineer)

S0 (перші коміти):
test/support/prisma-fake.ts          NEW  recordingDelegate, guardedPrisma, expectScopedCalls
test/support/prisma-fake.spec.ts     NEW  самоперевірка (AC0.4)
test/unit/source-hygiene.spec.ts     NEW  заборона буквальних невидимих символів (AC0.5)
src/companies/companies.service.spec.ts  CHANGE  сторож на хелперах (AC0.6)
5 файлів тестів                      CHANGE  буквальні символи → \uXXXX (AC0.5)
docs/work/CRM-007-contacts-companies/design.md  CHANGE  фрагмент UpdateCompanyBody (AC0.7)
```

Залежності: `ContactsController` → `ContactsService` → `PrismaService` (`prisma.contact`, `prisma.company` — лише читання компаній). Модуль компаній **не** імпортується: сервіс контактів читає `company` напряму через `scoped()` (як і будь-який сервіс через `PrismaService`; зв'язок «за даними», не «за сервісом» — уникаємо циклу, коли CRM-037 додасть угоди). Guard-и/pipes — як CRM-007: `AccessTokenGuard` (401) → `WorkspaceMembershipGuard` (404 W / 403 `@MinRole`) → `UuidOrNotFoundPipe('Contact not found')` → Zod (400) → сервіс (403 `deleted=only`, 404 контакта/компанії, 409). Жодних interactive-транзакцій, batch-транзакцій, advisory lock-ів і raw SQL у цьому зрізі.

## 2. API-контракт

База `/v1/workspaces/:workspaceId/contacts`, усі маршрути `@WorkspaceScoped()`, `workspaceId` лише з `@CurrentWorkspace()`. Помилки — `AllExceptionsFilter` (`{ statusCode, error, message, path, timestamp }`), `Cache-Control: no-store` глобально.

### 2.1 Ендпойнти

| Метод | Шлях | `@MinRole` | Запит | Успіх | Помилки |
| --- | --- | --- | --- | --- | --- |
| GET | `/contacts` | member (`deleted=only` — admin, сервіс) | query `ListContactsQuery` | 200 `ContactList` | 400, 401, 403, 404 W |
| POST | `/contacts` | member | body `CreateContactBody` | 201 `ContactView` | 400, 401, 403 (CSRF), 404 W / `Company not found`, **409**, 413 |
| GET | `/contacts/:contactId` | member | — | 200 `ContactView` | 401, 404 W / `Contact not found` |
| PATCH | `/contacts/:contactId` | member | body `UpdateContactBody` | 200 `ContactView` | 400, 401, 403 (CSRF), 404 W / Contact / Company, **409**, 413 |
| DELETE | `/contacts/:contactId` | **admin** | — | 204 | 401, 403, 404 W / Contact |
| POST | `/contacts/:contactId/restore` | **admin** | тіло ігнорується (немає `@Body`) | 200 `ContactView` | 401, 403, 404 W / Contact, **409** |

Порядок: 401 → 404 W → 403 `@MinRole` → 404 malformed `:contactId` (pipe, **перед** `@Body`) → 400 body/query → 403 `deleted=only` → 404 `Contact not found` → 404 `Company not found` → 409.

### 2.2 Zod-схеми

```ts
// src/common/email.ts — перенесено з auth.schemas.ts дослівно (BR2; регрес — auth e2e/unit без змін)
export const Email = z.string().max(320).transform(normalizeEmail).pipe(z.email().max(254));

// src/contacts/contacts.schemas.ts
export const PersonName = plainText({ max: 100 });                  // firstName, lastName (BR1)
export const JobTitle = plainText({ max: 100 });                    // BR5
export const Phone = plainText({ max: 50 });                        // BR4 (окрема константа, не імпорт з companies)
export const Notes = plainText({ max: 5000, multiline: true });     // BR6
/** Same rule as UuidOrNotFoundPipe (any version, any case), canonical lower case; a body/query field → 400 (D6). */
export const UuidField = z.string().refine(isUuidShaped, 'must be a UUID').transform((s) => s.toLowerCase());

const optional = <T extends z.ZodType>(t: T) => t.nullable().optional();   // absent = no change; null = clear

export const CreateContactBody = z.object({
  firstName: PersonName,
  lastName: optional(PersonName), email: optional(Email), phone: optional(Phone),
  jobTitle: optional(JobTitle), notes: optional(Notes), companyId: optional(UuidField),
}).prefault({} as never);   // {} / порожнє / не-JSON → 400 з firstName; z.object відкидає id, workspaceId, company, deletedAt, … (BR15)

export const UPDATABLE = ['firstName', 'lastName', 'email', 'phone', 'jobTitle', 'notes', 'companyId'] as const;
export const UpdateContactBody = z.object({
  firstName: PersonName.optional(),                                 // null / "" → 400 (AC3.5)
  lastName: optional(PersonName), email: optional(Email), phone: optional(Phone),
  jobTitle: optional(JobTitle), notes: optional(Notes), companyId: optional(UuidField),
}).prefault({} as never)
  .refine((b) => UPDATABLE.some((k) => b[k] !== undefined), {
    message: `must contain at least one of: ${UPDATABLE.join(', ')}`, path: ['body'],
  });

export const CONTACT_SORTS = ['firstName', 'lastName', 'email', 'createdAt', 'updatedAt'] as const;
export const ListContactsQuery = PaginationQuery.extend({
  q: queryText(100).meta({ description: 'Case-insensitive substring of first name, last name, "first last" or email; % _ \\ are literal' }),
  companyId: UuidField.optional().meta({ description: 'Contacts of this ACTIVE company; unknown/foreign/deleted → empty page' }),
  email: queryText(320).transform((v) => (v === undefined ? undefined : normalizeEmail(v)))
    .meta({ description: 'Exact email after trim + lower case; format not checked' }),
  sort: z.enum(CONTACT_SORTS).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  deleted: z.enum(['exclude', 'only']).default('exclude').meta({ description: '`only` = trash (admin or owner)' }),
});
// Повтори параметрів → масив → 400 з назвою поля (як CRM-007). `companyId=` → 400 (UuidField на "").

export const CompanyRef = z.object({ id: z.uuid(), name: z.string() });
export const ContactView = z.object({
  id: z.uuid(), firstName: z.string(), lastName: z.string().nullable(), email: z.string().nullable(),
  phone: z.string().nullable(), jobTitle: z.string().nullable(), notes: z.string().nullable(),
  companyId: z.uuid().nullable(), company: CompanyRef.nullable(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable(),
});
export const ContactList = pageOf(ContactView);
```

PATCH-семантика (BR14): як CRM-007 — `data` будується з `UPDATABLE` лише для присутніх ключів (не spread); `null` очищує, `companyId: null` відв'язує; повтор значень → 200. `updatedAt` — `@updatedAt`.

### 2.3 Приклади

```http
POST /v1/workspaces/7d0c…/contacts
{ "firstName": " Олена ", "lastName": "Коваль", "email": "Olena.Koval+crm@Acme.TEST", "companyId": "9B1E…" }
→ 201 { "id": "4f2a…", "firstName": "Олена", "lastName": "Коваль", "email": "olena.koval+crm@acme.test", "phone": null,
        "jobTitle": null, "notes": null, "companyId": "9b1e…", "company": { "id": "9b1e…", "name": "Acme" },
        "createdAt": "2026-12-14T10:00:00.000Z", "updatedAt": "2026-12-14T10:00:00.000Z", "deletedAt": null }

POST …/contacts  { "firstName": "Іван", "email": "OLENA.KOVAL+crm@acme.test" }
→ 409 { "statusCode": 409, "error": "CONFLICT", "message": "Contact with this email already exists", "path": "…", "timestamp": "…" }

PATCH …/contacts/4f2a…  { "companyId": "<видалена компанія>" }   → 404 "Company not found"
GET …/contacts?q=олена%20ков&sort=lastName&order=asc&limit=20     → 200 { "items": [ … ], "total": 1, "limit": 20, "offset": 0 }
POST …/contacts/4f2a…/restore  (email зайнятий активним контактом) → 409, контакт лишається видаленим
```

### 2.4 Контролер
Як CRM-007 §2.4: `const CONTACT_ID = new UuidOrNotFoundPipe('Contact not found')`; `@Param('contactId', CONTACT_ID)` **перед** `@Body`; `@MinRole('admin')` на `remove`/`restore`; `@HttpCode(204)`/`@HttpCode(200)`; Swagger — `@ApiConflictResponse` для create/patch/restore (AC7.16), решта як у компаній; `@ApiParam({ name: 'contactId', format: 'uuid' })` на методах з `:contactId`.

## 3. Модель даних (ТЗ для @database-engineer)

### 3.1 Таблиця `contacts`

| Поле (Prisma) | Колонка | Тип | Null | Default | Примітка |
| --- | --- | --- | --- | --- | --- |
| `id` | `id` | `uuid` | ні | `gen_random_uuid()` | PK |
| `workspaceId` | `workspace_id` | `uuid` | ні | — | FK → `workspaces(id)` ON DELETE CASCADE; **спільне** для relation `workspace` і `company` |
| `firstName` | `first_name` | `text` **`COLLATE "und-x-icu"`** | ні | — | колація — ручна правка міграції (S8) |
| `lastName` | `last_name` | `text` **`COLLATE "und-x-icu"`** | так | — | те саме |
| `email` | `email` | `citext` **`COLLATE "und-x-icu"`** | так | — | `@db.Citext`; нормалізоване значення (сервіс через Zod); колація вручну |
| `phone` | `phone` | `text` | так | — | |
| `jobTitle` | `job_title` | `text` | так | — | |
| `notes` | `notes` | `text` | так | — | |
| `companyId` | `company_id` | `uuid` | так | — | складений FK (нижче) |
| `createdAt` / `updatedAt` | `created_at` / `updated_at` | `timestamptz(3)` | ні | `now()` (+ `@updatedAt`) | |
| `deletedAt` | `deleted_at` | `timestamptz(3)` | так | — | `NULL` = активний (ADR 0006) |

Relations: `workspace Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)`; **`company Company? @relation(fields: [workspaceId, companyId], references: [workspaceId, id], onDelete: NoAction, onUpdate: NoAction)`**. Зворотні поля: `Workspace.contacts Contact[]`, `Company.contacts Contact[]`. На `Company` додається **`@@unique([workspaceId, id])`** (ціль складеного FK; новий індекс `companies_workspace_id_id_key` створюється в цій самій міграції). Чому `NoAction`, а не `SetNull`/`Cascade`/`Restrict` — S4 і ADR 0007. Довжини — у Zod (без `CHECK`).

### 3.2 Індекси

```prisma
// Uniqueness among ACTIVE contacts (BR3). The service maps P2002 to 409 by this exact name (CONTACT_EMAIL_UNIQUE).
// Never use the generated `workspaceId_email` unique input: it has no deleted_at predicate (findUnique/upsert/connect banned).
@@unique([workspaceId, email], where: { deletedAt: null }, map: "contacts_workspace_id_email_active_key")
@@index([workspaceId, createdAt, id])
@@index([workspaceId, updatedAt, id])
@@index([workspaceId, firstName, id])     // ICU-колація колонки
@@index([workspaceId, lastName, id])      // asc NULLS LAST = порядок b-tree за замовчуванням (S7)
@@index([workspaceId, email, id])
@@index([workspaceId, companyId])         // фільтр companyId і перевірки складеного FK з боку companies
@@map("contacts")
```
- `desc` для `lastName`/`email` (NULLS LAST) — top-N `Sort` по активних контактах воркспейсу (S7). Відомий фікс — ручний `(workspace_id, <col> DESC NULLS LAST, id DESC)`, який `db:drift` не бачить; **не** додаємо без заміру (R6).
- `q` без індексу (ILIKE `%q%`); trigram/FTS — M9.

### 3.3 Повне ім'я для `q` (Q4) — чому без генерованої колонки
`full_name GENERATED ALWAYS AS (…) STORED` Prisma не описує: `db:drift` вимагає `DROP DEFAULT` (S9), обхід — фальшивий `@default(dbgenerated(…))` і ручна правка `CREATE TABLE`, плюс поле стає «записуваним» у клієнті (запис → помилка PG → 500). Ту саму семантику дає чистий Prisma-`where` (S10): `full ILIKE '%q%'` ⇔ `firstName ILIKE '%q%'` ∨ `lastName ILIKE '%q%'` ∨ ∃ пробіл у `q` на позиції `i`: `firstName ILIKE '%'‖q[0..i)` ∧ `lastName ILIKE q(i..]‖'%'` (повне ім'я склеюється рівно одним U+0020; без `lastName` — лише `firstName`). Розгалужень ≤ кількість пробілів у `q` (≤ 99 при `q` ≤ 100 code points; типово 0–1). Кожен фрагмент — через `escapeLike`.

### 3.4 Міграція
1. `schema.prisma`: `previewFeatures = ["postgresqlExtensions", "partialIndexes"]`; модель `Contact`; `Company.contacts`, `Company @@unique([workspaceId, id])`; `Workspace.contacts`. Коментар над `Contact` (як у `Company`): колації вручну, частковий unique + ім'я для 409, складений FK і `NoAction`, заборона `workspaceId_email`.
2. `pnpm --filter @crm/api db:migrate:dev --name add_contacts`; у `migration.sql` вручну: `"first_name" TEXT COLLATE "und-x-icu" NOT NULL`, `"last_name" TEXT COLLATE "und-x-icu"`, `"email" CITEXT COLLATE "und-x-icu"`. Переконатися: є `CREATE UNIQUE INDEX "companies_workspace_id_id_key"` **до** `ADD CONSTRAINT "contacts_workspace_id_company_id_fkey" … ON DELETE NO ACTION ON UPDATE NO ACTION`; є `… WHERE ("deleted_at" IS NULL)`; жодних DROP/перейменувань.
3. `db:drift` → порожній; `prisma generate` з preview-фічею → `build`/`typecheck` зелені.
4. `test/support/db.ts`: `TRUNCATE … contacts, companies, …` (contacts явно).
5. `test/integration/schema.int-spec.ts` (+ `describe('contacts (CRM-036)')`) — те, чого не бачить drift: колація `und-x-icu` на 3 колонках (`pg_attribute`/`pg_collation`), `email` — `citext`; `pg_indexes.indexdef` унікального індексу містить `WHERE (deleted_at IS NULL)` і `UNIQUE`; FK `contacts_workspace_id_company_id_fkey` з `confdeltype = 'a'` (NO ACTION) на `(workspace_id, company_id)`; унікальний `companies_workspace_id_id_key`; дубль email у різному регістрі серед активних → 23505, серед видалених/в іншому воркспейсі/`NULL` → OK; контакт з компанією іншого воркспейсу → 23503; видалення воркспейсу видаляє його контакти (включно з видаленими) і не чіпає інших (AC7.18 — тут, бо ендпойнта немає).
6. Перевірити в CI-образі (`postgres:17-alpine`) — як CRM-007; якщо щось із ICU/partial не так — стоп і до архітектора.

## 4. Сервіс `ContactsService`

### 4.1 Методи

```ts
export const CONTACT_EMAIL_UNIQUE = 'contacts_workspace_id_email_active_key';   // = map у schema.prisma
const SELECT = { id, firstName, lastName, email, phone, jobTitle, notes, companyId, createdAt, updatedAt, deletedAt }  // flat, без relation і workspaceId
```

| Метод | Prisma (усі `where` — з `scoped(…)`) | Відповідь / помилки |
| --- | --- | --- |
| `list(ctx, q)` | 403 якщо `deleted=only` і не admin (до БД); `where = { ...scoped(ws, state), ...(q.q && nameOrEmailMatches(q.q)), ...(q.email && { email: q.email }), ...(q.companyId && { companyId: q.companyId, company: { is: scoped(ws) } }) }`; `Promise.all([contact.findMany({ where, orderBy: orderOf(q), skip, take, select }), contact.count({ where })])` → `withCompanies` | `Page<ContactView>` |
| `create(ctx, b)` | якщо `b.companyId`: `assertActiveCompany` (404 `Company not found`); `contact.create({ data: { workspaceId, firstName, lastName ?? null, …, companyId ?? null }, select })` — P2002 на `CONTACT_EMAIL_UNIQUE` → 409 → `withCompanies` | 201 |
| `get(ctx, id)` | `contact.findFirst({ where: { ...scoped(ws), id }, select })` → null → 404 → `withCompanies` | 200 |
| `update(ctx, id, b)` | §4.2 | 200 / 404 / 404 / 409 |
| `remove(ctx, id)` | `contact.updateMany({ where: { ...scoped(ws), id }, data: { deletedAt: new Date() } })` → `count !== 1` → 404 | 204 |
| `restore(ctx, id)` | `contact.updateManyAndReturn({ where: { ...scoped(ws, 'deleted'), id }, data: { deletedAt: null }, select })` → P2002 → 409 (рядок лишився видаленим: оператор не відбувся); `[]` → 404 → `withCompanies` | 200 / 404 / 409 |

Допоміжне (приватне або модульне, з unit-тестами):
- `orderOf(q)` = `[NULLABLE.has(q.sort) ? { [q.sort]: { sort: q.order, nulls: 'last' } } : { [q.sort]: q.order }, { id: q.order }]`, `NULLABLE = {lastName, email}`.
- `nameOrEmailMatches(q)` — §3.3; `const like = (s) => ({ contains: escapeLike(s), mode: 'insensitive' })`.
- `assertActiveCompany(ctx, companyId)` = `company.findFirst({ where: { ...scoped(ws), id: companyId }, select: { id: true } })` → `null` → `NotFoundException('Company not found')` (той самий текст, що в ресурсі компаній).
- `withCompanies(ctx, rows)` — distinct непорожні `companyId` → (якщо є) `company.findMany({ where: { ...scoped(ws), id: { in } }, select: { id: true, name: true } })` → `toView(row, map.get(row.companyId) ?? null)`. Інваріант BR13 тримається конструкцією: об'єкт `company` з'являється лише з результату `scoped(ws, 'active')`.
- `mapEmailConflict(err)` — `isUniqueViolation(err, CONTACT_EMAIL_UNIQUE)` → `ConflictException('Contact with this email already exists')`, інакше rethrow.

### 4.2 `update` — порядок помилок без транзакції
```ts
if (typeof b.companyId === 'string' && !(await activeCompany(ctx, b.companyId))) {
  // Error path only: BR18 wants "Contact not found" before "Company not found".
  const exists = await contact.findFirst({ where: { ...scoped(ws), id }, select: { id: true } });
  throw exists ? companyNotFound() : contactNotFound();
}
rows = await contact.updateManyAndReturn({ where: { ...scoped(ws), id }, data: pick(b, UPDATABLE), select })   // P2002 → 409
if (rows.length !== 1) throw contactNotFound();
return (await withCompanies(ctx, rows))[0];
```
Атомарність (BR14, AC3.7/3.10/3.15): єдиний запис — один `UPDATE`; 400 — до сервісу; 404 компанії — до запису; 409 — оператор відкочується цілком (інші поля в тому ж тілі не застосовуються). Неіснуючий контакт + конфліктний email → `UPDATE` 0 рядків, unique не перевіряється → 404 (порядок 404 → 409 природний). D7: `companyId`, що збігається зі збереженим видаленим, перевіряється так само → 404.

### 4.3 Гонки (без транзакцій і lock-ів)

| Гонка | Чому коректно |
| --- | --- |
| AC1.32, AC3.22, AC6.12, AC6.13 (email) | Частковий unique: другий `INSERT/UPDATE` чекає на перший і отримує 23505 → P2002 → 409. Рівно один переможець |
| AC3.21 PATCH vs DELETE, AC5.10, AC6.11 | ADR 0006 п. 3 (CRM-007 S7): умовні `UPDATE … WHERE deleted_at …` |
| AC8.9 create vs soft delete компанії; AC3.23 PATCH vs delete компанії | Між `assertActiveCompany` і записом компанія може стати видаленою. Рядок компанії лишається → складений FK валідний → 201/200; відповідь показує `company: null`, якщо `withCompanies` вже не бачить її активною, або об'єкт, якщо видалення закомітилось пізніше — обидва варіанти дозволені AC8.9/AC3.23 і рівні «спершу контакт, потім видалення компанії». Якщо видалення раніше перевірки — 404. 500 неможливий: P2003 виникає лише при неіснуючому рядку компанії (hard delete немає) або іншому воркспейсі (перевірка `scoped(ws)` цього не пропускає) |
| create vs restore компанії | Перевірка бачить видалену → 404 або вже відновлену → 201; обидва коректні |
| Будь-що vs видалення воркспейсу (CRM-034) | Каскад; запис після каскаду → P2003 по `workspace_id` → 500 — та сама поведінка, що в companies; закриває CRM-034 (R7) |

**Відкинуті альтернативи для Q2:** (a) `INSERT … SELECT … WHERE EXISTS (… deleted_at IS NULL)` через `$queryRaw` — те саме вікно між снапшотом і комітом сусіда (видалення після снапшоту дає той самий результат), але втрата типізації, ручний динамічний `SET` для PATCH і виклик поза сторожем; (b) `FOR KEY SHARE`/advisory lock на компанію в batch-транзакції — серіалізує, але множина результатів та сама, плюс транзакційний шлях adapter-pg (CRM-027); (c) простий FK `company_id → companies(id)` — без складеного FK крос-воркспейсний зв'язок тримався б лише на дисципліні сервісу (тенантний інваріант має бути в БД; для CRM-037..039 — шаблон, ADR 0007).

### 4.4 Сторож-тест (ADR 0006 п. 9, S0)
`guardedPrisma({ contact: {...}, company: {...} })` — рівно два делегати (AC0.9); `expectScopedCalls` для list (×3 варіанти: default, `deleted=only`, з `q`+`email`+`companyId`), create (з і без `companyId`), get, update (з `companyId` і шлях помилки компанії), remove, restore. Аудит-grep: `grep -rn "prisma\.\(contact\|company\)\." apps/api/src/contacts | grep -v scoped` — порожньо, крім `contact.create`.

## 5. Авторизація та ізоляція
Як CRM-007 §5. Додатково T5: (1) `assertActiveCompany` з `scoped(ctx.workspaceId)` — чужа/неіснуюча/видалена компанія дають однакову 404 `Company not found`; (2) складений FK — БД-інваріант `contacts.workspace_id = companies.workspace_id`; (3) фільтр `companyId` для чужої компанії → порожньо (relation-фільтр з `scoped(ws)`), не оракул; (4) `withCompanies` читає лише `scoped(ws)`. 409 email — лише в межах воркспейсу (індекс включає `workspace_id`), тіло без id/даних конфліктного контакта.

## 6. Мапінг AC → тести

Файли: **H1** `test/support/prisma-fake.spec.ts`, **H2** `test/unit/source-hygiene.spec.ts`, **U0** `src/companies/companies.service.spec.ts` (перероблений), **U1** `src/common/prisma-errors.spec.ts`, **U2** `src/common/email.spec.ts` (або наявні auth-тести як регрес), **U3** `src/contacts/contacts.schemas.spec.ts`, **U4** `src/contacts/contacts.service.spec.ts`, **E1** `test/contacts.e2e-spec.ts`, **E2** `test/contacts-isolation.e2e-spec.ts`, **E3** `test/workspace-routes.e2e-spec.ts` (наявний, автоматично), **I1** `test/integration/contacts-concurrency.int-spec.ts`, **I2** `test/integration/schema.int-spec.ts` (розширити).

| AC | Рівень | Де |
| --- | --- | --- |
| AC0.1–0.4 хелпери і самоперевірка | unit | H1 (кожне порушення AC0.4 → `toThrow` з читабельним текстом) |
| AC0.5 `\uXXXX` | unit | H2 + заміна в 5 файлах; кількість тестів не зменшилась (порівняти `vitest list` до/після) |
| AC0.6, AC0.9 | unit | U0, U4 |
| AC0.7 | docs | design.md CRM-007 |
| AC0.8 | гейти | build/typecheck/lint/test/test:e2e/db:drift після S0-коміту; 653 / 479 не менше |
| AC1.1–1.3, 1.9, 1.11, 1.21, 1.23 create happy/ролі/дослівність/null/регістр uuid | e2e | E1 |
| AC1.4–1.8, 1.10, 1.12–1.14, 1.18–1.20, 1.22, 1.25 валідація (повні матриці) | unit + e2e | U3 (+ 1–2 кейси на поле в E1: межа, `"   "`, ZWJ, NUL) |
| AC1.15–1.17 409 / вільний після delete / інший воркспейс | e2e + unit | E1, E2 (AC1.17, AC7.14), U4 (мапінг лише для `CONTACT_EMAIL_UNIQUE`, інший P2002 → rethrow) |
| AC1.24, 1.26 компанія 404, 404 перед 409 | e2e + unit | E1/E2, U4 (create не викликається після 404) |
| AC1.27, 1.28 mass assignment | e2e | E2 (T6) |
| AC1.29–1.31 | e2e | E2 (T8/T9/T1), E1 (413) |
| AC1.32, 1.33 гонки create | integration | I1 (сервіс напряму, ≥5 паралельних ×10; варіанти регістру/пробілів — через `CreateContactBody.parse`) |
| AC2.1–2.10 get (у т.ч. перейменування компанії) | e2e | E1 (AC2.5 — `MALFORMED_IDS` у E2/T10) |
| AC3.1–3.13, 3.16–3.19 PATCH | e2e + unit | E1, U3, U4 (`data` лише з присутніх ключів; `companyId: null` у `data`) |
| AC3.14, 3.15 not found / компанія 404 без змін | e2e + unit | E1 (snapshot рядка), U4 (шлях помилки: `contact.findFirst` вирішує, яка 404; `updateManyAndReturn` не викликається) |
| AC3.20 | e2e | E2 |
| AC3.21–3.23 гонки PATCH | integration | I1 |
| AC4.1–4.9 формат, пагінація, порядок, NULLS LAST | e2e + unit | E1 (у т.ч. 30 однакових `createdAt`, багато `null` у `lastName`/`email` для обох напрямків), U4 (`orderOf`), U3 (400) |
| AC4.10–4.14 `q` (повне ім'я, екранування, межі) | unit + e2e | U4 (`nameOrEmailMatches`: 0/1/кілька пробілів, `escapeLike` кожного фрагмента), E1 (усі кейси AC4.10–4.12 проти реальної БД) |
| AC4.15–4.18 `companyId`, `email` фільтри | e2e + unit | E1, U3, U4 (`where.company = { is: scoped(ws) }`, `email` — equals) |
| AC4.19–4.26 комбінації, видалені, корзина, 403/400, read-only, company у списку | e2e + unit | E1 (AC4.26: 100 контактів з активними/видаленими компаніями), U4 (`withCompanies`: один `company.findMany` на сторінку, 0 id → без запиту) |
| AC5.1–5.9, 5.11, 5.12 delete | e2e | E1, E2 |
| AC5.10 паралельні delete | integration | I1 |
| AC6.1–6.10, 6.14–6.16 restore | e2e | E1 (6.7 — 409 і `deletedAt`/`updatedAt` без змін), E2 (6.15, 6.16) |
| AC6.11–6.13 гонки restore | integration | I1 |
| AC7.1–7.15 T1–T10, T5, multi, колишній член | e2e | E2 (`snapshotContacts`) |
| AC7.6, AC8.10 SQL-інваріант | integration + e2e | I2 (23503 на крос-воркспейс), E2 `afterAll`: `SELECT count(*) FROM contacts k LEFT JOIN companies c ON c.id = k.company_id WHERE k.company_id IS NOT NULL AND (c.id IS NULL OR c.workspace_id <> k.workspace_id)` = 0 |
| AC7.16 сторож маршрутів, Swagger | e2e | E3 + E1 (`/docs-json`: 6 операцій, 409 для трьох) |
| AC7.17 `expectDeletedInvisible` | e2e | E1 (`sorts` = 5, `patchBody: { firstName: 'x' }`) + окремі перевірки `email=`/`companyId=` |
| AC7.18 cascade | integration | I2 |
| AC8.1–8.8 життєвий цикл компанії | e2e | E1 (через API компаній; AC8.1 — `updatedAt` контактів без змін) |
| AC8.9 create vs delete компанії | integration | I1 (×10; результат ∈ {201 з `company` об'єктом/`null`, 404}; жодного іншого винятку) |
| Схема БД (колації, partial unique, FK NO ACTION, `companies_workspace_id_id_key`) | integration | I2 |

## 7. Тест-підтримка

### 7.1 `test/support/prisma-fake.ts` (S0)
```ts
export interface PrismaCall { model: string; method: string; args: any }
/** Result per method: a value (resolved) or a function of args (its return value is resolved, its throw rejects). */
export type Results = Record<string, unknown | ((args: any) => unknown)>;

/** AC0.1: every method in `results` is a vi.fn that records { model, method, args } into `journal`; any OTHER method
 *  throws `Unexpected prisma.<model>.<method> call` (never returns undefined). */
export function recordingDelegate(model: string, results: Results, journal: PrismaCall[] = []): Record<string, Mock>;

/** AC0.3: a Proxy over the whole PrismaService. Declared delegates record into ONE journal; `allow` passes other
 *  members through (e.g. `$transaction` when a service needs it); any other string key throws
 *  `Unexpected prisma.<name> access`. Symbol keys and `then` read as undefined (not thenable, printable by vitest). */
export function guardedPrisma(delegates: Record<string, Results>, opts?: { allow?: Record<string, unknown> }):
  { prisma: PrismaService; calls: PrismaCall[]; delegates: Record<string, Record<string, Mock>> };

/** AC0.2: create/createMany → data.workspaceId === ws and no data.deletedAt; any other method → where.workspaceId === ws
 *  and own key where.deletedAt ∈ { null, { not: null } }; findUnique, findUniqueOrThrow, upsert, delete, deleteMany →
 *  failure. Message: `${label}: prisma.${model}.${method} …`. Also fails when `calls` is empty. */
export function expectScopedCalls(calls: readonly PrismaCall[], workspaceId: string, label: string): void;
```
Перевірки — через `throw new Error(…)` з точним текстом (а не `expect`), щоб H1 перевіряв `toThrow(/…/)` (AC0.4). Хелпер не імпортує `PrismaService` як значення (лише тип).

### 7.2 `test/unit/source-hygiene.spec.ts` (S0, AC0.5)
- Обхід `src/**/*.ts` (крім `src/generated/**`) і `test/**/*.ts` через `readdirSync(dir, { recursive: true })` (без нових залежностей; не лише spec — продуктові файли теж мусять бути чистими, сьогодні вони чисті).
- Заборонено: `\p{Cf}`, `\p{Zs}` крім U+0020, `\p{Zl}`, `\p{Zp}`, `\p{Cc}` крім `\n`, `\t` (`.gitattributes`: `eol=lf`, тож `\r` теж заборонений). Регексп у самому тесті записано лише escape-ами.
- Повідомлення: `path:line:col U+XXXX (<назва категорії>) — write it as \uXXXX`; усі знахідки одним списком.
- Самоперевірка функції-сканера на рядках, побудованих з escape-ів (ZWSP, ZWJ усередині емодзі, NBSP, BOM, U+2028, `\r`), і негатив: кирилиця, емодзі без ZWJ, `\t`, `\n` — пропускаються.
- Скан сьогодні знаходить рівно 5 файлів (`companies.schemas.spec.ts` 12, `workspaces.schemas.spec.ts` 12, `normalize-email.spec.ts` 1, `companies.e2e-spec.ts` 10, `workspaces.e2e-spec.ts` 6 символів) — збігається з AC0.5. Порядок у S0: спершу виправити файли, потім додати тест (або навпаки в одному коміті) — тест має бути зеленим у коміті.

### 7.3 Інше
- `test/support/tenancy.ts`: `snapshotContacts(prisma, workspaceId)` (усі колонки, `orderBy: { id: 'asc' }`, включно з видаленими).
- `test/support/soft-delete.ts` — без змін (контакти викликають як є; `email=`/`companyId=` — окремо в E1).
- I1 — як CRM-007 §7.4: `ContactsService` + `createTestPrisma()`, `Promise.allSettled`, класифікація результатів за типом винятку (`ConflictException`/`NotFoundException`; будь-що інше = провал).

## 8. План задач

Після кожного кроку — `build`, `typecheck`, `lint`, `test`; після 1, 4, 9, 10 — ще `test:e2e`; після 3 — `db:drift`.

**S0 — перші коміти, без коду контактів (@backend-developer):**
1. `test/support/prisma-fake.ts` + H1; `companies.service.spec.ts` → `guardedPrisma` + `expectScopedCalls` для 8 операцій, решта тестів компаній без зміни очікувань (AC0.1–0.4, 0.6). `\uXXXX` у 5 файлах + H2 (AC0.5). Фрагмент `UpdateCompanyBody` у `docs/work/CRM-007-contacts-companies/design.md` = код (AC0.7). Повний набір гейтів; числа тестів ≥ 653 / 479 (AC0.8). Окремий коміт (або 2–3), повідомлення `CRM-036 S0: …`.

**Контакти:**
2. **[DB] @database-engineer** — §3.4: схема (preview `partialIndexes`, `Contact`, `Company @@unique([workspaceId, id])`, зворотні поля, коментарі), міграція `add_contacts` з ручними колаціями, `db:drift` порожній, `resetDatabase` + `contacts`, I2 (усі пункти §3.4.5). Якщо `partialIndexes` у CI поводиться інакше, ніж у S1 — стоп, до архітектора.
3. **[BE] @backend-developer** — `src/common/email.ts` (перенос `Email`), `auth.schemas.ts` імпортує його; auth-тести зелені без змін. `src/common/prisma-errors.ts` + U1 (P2002 з потрібним індексом → true; P2002 з іншим індексом, P2003, не-Prisma помилка, `meta` без `driverAdapterError` → false).
4. **[BE]** `contacts.schemas.ts` + U3 (повні матриці BR1–BR8, BR10–BR12, PATCH-порожнє, `UuidField`, `companyId=` → 400, повтори параметрів).
5. **[BE]** `contacts.service.ts` + U4: сторож (AC0.9), `orderOf`, `nameOrEmailMatches`, `withCompanies` (один запит, 0 id → без запиту, видалена компанія → `null` бо її немає в результаті), 403 корзини до БД, 404/404/409 і їх порядок, `data` лише з присутніх ключів, мапінг P2002 лише для `CONTACT_EMAIL_UNIQUE`.
6. **[BE]** контролер + модуль + `AppModule`; Swagger (409 для create/patch/restore); E3 зелений.
7. **[BE]** E1 (CRUD, список/фільтри/сортування/NULLS LAST/пагінація, soft delete/restore/корзина, життєвий цикл компанії S8, `expectDeletedInvisible`, `/docs-json`).
8. **[BE]** E2 (T1–T10, T5, ролі, multi, колишній член, SQL-інваріант у `afterAll`) + `snapshotContacts`.
9. **[BE]** I1 (усі гонки з §6).
10. **[BE]** README: розділ «Contacts» (маршрути, ролі, унікальність email, зв'язок з компанією, корзина).
11. **[Docs] @tech-writer** (після merge) — скіл `tenant-isolation`: складений FK для посилань між ресурсами (ADR 0007), `guardedPrisma`/`expectScopedCalls` як обов'язковий сторож, заборона `workspaceId_email`-подібних unique inputs; `api-contract`: 409 для partial unique.

**Чому S0 у тому ж PR, а не окремим (Q6, автопілот).** Варіанти для користувача рівноцінні за результатом (той самий код у `main`), різниця лише в процесі: окремий PR — ще один повний цикл гейтів (security ∥ code review ∥ QA) заради змін, що не чіпають поведінку API; у спільному PR хелпери одразу перевіряються першим реальним споживачем (AC0.9), а «нуль змін поведінки» доводиться окремим комітом із зеленими гейтами і тими самими числами тестів. Рев'юери дивляться S0 як діапазон комітів. Резерв: якщо дифф PR перевищить ~1500 рядків тестів+коду і рев'ю застрягне — S0 виноситься cherry-pick-ом в окремий PR без переписування.

## 9. Нові залежності
Немає. Нова Prisma preview-фіча `partialIndexes` (передбачена ADR 0006 п. 6; S1 підтвердив `validate`/`diff`/`drift`).

## 10. Ризики та альтернативи

| # | Ризик | Пом'якшення |
| --- | --- | --- |
| R1 | Форма `meta` P2002 в adapter-pg — внутрішня деталь Prisma; після оновлення 409 може стати 500 | Одна функція `isUniqueViolation` + U1; e2e AC1.15 і I1 AC1.32 ловлять регрес; при оновленні Prisma — перевірити (запис у CRM-027/апгрейд-чеклист) |
| R2 | `partialIndexes` — preview: поведінка/синтаксис може змінитись | Індекс у схемі з явним `map`; I2 перевіряє `indexdef`; drift ловить втрату `WHERE` (S1). Запасний варіант — ручна SQL у міграції + коментар у схемі (тоді drift бачить індекс як «зайвий» — гірше; не обираємо) |
| R3 | Prisma генерує `workspaceId_email` у `WhereUniqueInput` без предиката (S11): `findUnique/upsert/connect` може повернути видалений/неоднозначний рядок | Заборонено ADR 0006 п. 2 + `expectScopedCalls` (findUnique/upsert → провал) + коментар у схемі; review blocker |
| R4 | Колації `und-x-icu` і (за потреби) NULLS-порядок індексів не бачить drift | I2 перевіряє колації; коментар у схемі «не прибирати» |
| R5 | `updatedAt` — клієнтський час; рівність у межах 1 мс | QA: як CRM-007 R5 |
| R6 | `desc` по `lastName`/`email` — top-N `Sort` по активних контактах воркспейсу | Прийнятно для обсягу M7; фікс відомий (S7: `DESC NULLS LAST` індекс, +I2-перевірка) — після заміру |
| R7 | Запис у воркспейс, видалений паралельно (CRM-034) → P2003 → 500 | Той самий клас, що в companies; ендпойнта видалення воркспейсу ще немає; CRM-034 вирішить (мапінг P2003 по `workspace_id` → 404 W) |
| R8 | `q` з багатьма пробілами → до ~99 гілок `OR` | Межа 100 code points; ILIKE без індексу й так скан воркспейсу; FTS — M9 |
| R9 | Pre-check компанії поза оператором запису: відповідь може показати `company` об'єкт для щойно видаленої компанії | Дозволено AC8.9/AC3.23 (лінеаризується як «створення до видалення»); наступне читання — `null` |
| R10 | `notes` у списку до ~2 МБ (Q3) | Прийнято; окремий тікет після заміру (спільно з companies) |
| R11 | Proxy у `guardedPrisma` ламає налагоджувальний друк/`await` | Symbol-ключі й `then` → `undefined` (§7.1); H1 перевіряє |
| R12 | Видалені рядки (і їхні email) зберігаються безстроково (GDPR) | Поза скоупом, як CRM-007 R9; рішення користувача + ADR про retention |

## 11. ADR
- [`0007-tenant-safe-references-between-resources.md`](../../adr/0007-tenant-safe-references-between-resources.md) — accepted: складений FK `(workspace_id, <ref>_id) → parent(workspace_id, id)` `NO ACTION`, перевірка активного батька `scoped` перед записом (без lock-ів і транзакцій), читання to-one через пакетний scoped-lookup, частковий unique серед активних + мапінг P2002 за ім'ям індексу. Шаблон для угод/задач/активностей (CRM-037..039).
- [`0006`](../../adr/0006-soft-delete-pattern.md) — розділ *Amendments* (2026-12-14, CRM-036): п. 6 перевірено (S1/S2), п. 7 уточнено посиланням на 0007.

## 12. Питання до користувача
Немає (NEEDS-INPUT не потрібен). Відкладені рішення користувача, що не блокують: hard delete/purge/retention корзини (як CRM-007).
