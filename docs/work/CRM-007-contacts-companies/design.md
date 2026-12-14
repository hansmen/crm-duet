# CRM-007: Компанії (перший CRM-зріз M7) — Design

- **Автор:** @solution-architect, 2026-12-14
- **Вхід:** `brief.md`, `spec.md` (S1–S7, BR1–BR21, Q1–Q6), ADR 0001/0002/0004/0005, `docs/work/CRM-032-members/design.md`, `apps/api/src/{workspaces,common}/*`, `test/support/{tenancy,workspace-routes,db}.ts`, `prisma/schema.prisma`.
- **ADR:** [`docs/adr/0006-soft-delete-pattern.md`](../../adr/0006-soft-delete-pattern.md) — **accepted** (патерн soft delete для всіх ресурсів M7).
- **Міграція є** (§3) → наступний етап **@database-engineer**, потім **@backend-developer**.
- **Розбиття PR (Q6):** не потрібне. Оцінка логіки: `common/text.ts` + `escape-like.ts` + `soft-delete.ts` ≈ 60 рядків, `companies.schemas.ts` ≈ 90, сервіс ≈ 130, контролер ≈ 120 (здебільшого Swagger-декоратори), модуль ≈ 10 → ≈ 410 разом із документацією в декораторах; restore/корзина — ≈ 40 рядків із них. Виносити не варто: патерн soft delete має з'явитися цілісно.

### Spike-и (2026-12-14, PostgreSQL 16.15 локально, scratch-БД `crm_spike_007` — видалена; Prisma 7.10.1, клієнт із моделлю `Company`, згенерований у scratchpad)

| # | Що перевіряли | Результат |
| --- | --- | --- |
| S1 | `ILIKE` з кирилицею, `lower()` під колацією БД `C.UTF-8` | `'Компанія Ромашка' ILIKE '%ромашка%'` → true; `ательє`/`Ательє Б` за `%АТЕЛЬЄ%` знайдені; `lower('КОМПАНІЯ ÉMILE')` → `компанія émile`. Під колацією `"C"` `lower()` кирилицю **не** змінює (ризик R3) |
| S2 | `citext` для `industry` | `industry = 'пз'::citext` → `ПЗ`, `пз`; **`industry = 'software'::text` → case-sensitive** (оператор text = text; відома пастка). Prisma шле параметр без типу → `citext = citext`: `equals: 'software'` знаходить `Software/software/SOFTWARE`, `'пз'` — обидва, `'%'` → нічого (не wildcard) |
| S3 | Колація `name`: `COLLATE "und-x-icu"` на колонці | порядок ICU: `100% Pure, Acme Corp, ACME Ltd, Acme_Corp, AcmeXCorp, apple, back\slash, Beta Acme, Émile, Gamma, Plain, zeta, ательє, Ательє Б, Компанія Ромашка`; під `C`/`C.UTF-8`: великі перед малими, `Émile` після `zeta`, `ательє` в кінці. Prisma `orderBy: { name }` використовує колацію колонки |
| S4 | Чи екранує Prisma `contains` (`mode: 'insensitive'`) | **Ні**: SQL `name ILIKE ('%' \|\| $2 \|\| '%')`, `contains: '%'` повертає все, `'e_C'` → `Acme Corp, Acme_Corp, AcmeXCorp`. З нашим `escapeLike` (`\`→`\\`, `%`→`\%`, `_`→`\_`): `%`→`100% Pure`, `_`/`e_C`→`Acme_Corp`, `\`→`back\slash`, `%%`/`%ain`→`[]`, `ромашка`→знайдено |
| S5 | `prisma migrate diff` і колація колонки | `COLLATE "und-x-icu"` у міграції **не** бачить (порожній diff, exit 0) → `db:drift` зелений, але й втрату колації не помітить → тест у `schema.int-spec.ts` (§7) |
| S6 | Індекси під список (`EXPLAIN`, 20 000 рядків, `enable_seqscan=off`) | `(workspace_id, deleted_at, created_at, id)` **не дає впорядкованого скану** для `WHERE … deleted_at IS NULL ORDER BY created_at` (IS NULL не робить колонку константою для pathkey) → `Sort` усього воркспейсу. `(workspace_id, created_at, id)` → `Index Scan Backward` + `Filter: deleted_at IS NULL`, `LIMIT` без сортування; так само `name` і `updated_at`, і для корзини (`IS NOT NULL`) |
| S7 | Гонки на SQL-рівні (READ COMMITTED) | tx1 `UPDATE … SET deleted_at = now() WHERE … deleted_at IS NULL` і тримає 1.5 с; tx2 `UPDATE … SET name … WHERE … deleted_at IS NULL` чекає й отримує **UPDATE 0**. Два паралельні soft delete: `UPDATE 1` / `UPDATE 0` |
| S8 | `updateManyAndReturn` у Prisma 7 | є; один `UPDATE … WHERE (id, workspace_id, deleted_at IS NULL) RETURNING …`; `@updatedAt` проставляється |
| S9 | Prisma `partialIndexes` (preview) | у 7.10.1 працює: `@@index([...], where: { deletedAt: null })` → `CREATE INDEX … WHERE ("deleted_at" IS NULL)`; diff його бачить. Для CRM-007 **не** використовуємо (§3.2); знадобиться CRM-036 для унікальності email серед активних (ADR 0006 п. 6) |

## Відповіді на питання BA (Q1–Q6)

| # | Рішення |
| --- | --- |
| **Q1** колація/регістр | `name` — `text COLLATE "und-x-icu"` (ICU root, детермінована): однаковий лінгвістичний порядок у dev (PG16 `C.UTF-8`), CI (`postgres:17-alpine`, musl) і будь-якому проді; `ILIKE` з ICU-колацією працює (S1/S4). `q` → Prisma `contains: escapeLike(q), mode: 'insensitive'` (ILIKE, параметризовано, S4). `industry` → `citext` + Prisma `equals` (S2; **ніколи** не кастувати параметр у `::text` у raw SQL). Хвіст сортування — `id` **у тому ж напрямку**, що й основний ключ (індекс сканується в один бік, S6). Індекси — §3.2 (відхід від brief: без `deleted_at` в індексі, доказ S6) |
| **Q2** довідник галузей | Зараз не потрібен. `citext` уже дає групування без урахування регістру; довідник/enum — окремий тікет, коли з'являться звіти (M8/M9); міграція з `citext` на FK-довідник — проста (distinct-значення → таблиця) |
| **Q3** `notes` у списку | **Лишаємо** в елементах списку (BR13 і AC4.1 без змін): одна схема `CompanyView`, без варіантів. Найгірший випадок ≈ 100 × 5000 code points ≤ 2 МБ (4 байти/символ), типовий — десятки КБ. Оптимізація (`fields=`/укорочений view) — лише після заміру, окремим тікетом |
| **Q4** спільний Zod-хелпер | **Так**: новий `src/common/text.ts` (`plainText`, `queryText`, `CF_EXCEPT_JOINERS`); `WorkspaceName` перевизначається через `plainText({ max: 100 })` без зміни повідомлень (регрес — `workspaces.schemas.spec.ts`) |
| **Q5** `deleted=only` для member | **403 `Insufficient role`** — погоджуюсь із BA: колекція існує, член про неї знає, 403 нічого не розкриває; той самий текст і формат, що й від guard-а. Перевірка в сервісі після Zod (400 раніше за 403 природно) |
| **Q6** розбиття PR | Не розбиваємо (оцінка вище) |

### Уточнення спеки (архітектурне, не рішення користувача) — **пріоритет 400 тіла над 404 компанії**
Спека суперечить сама собі: шапка (порядок «… 404 pipe → 400 тіло/query → … 404 сервіс») і CRM-032 ставлять 400 тіла **перед** 404 сервісу, а AC3.10/BR14/AC3.6 («для видаленої/неіснуючої компанії 404 пріоритетніше за 400») — навпаки. Приймаю **шапку**:
- невалідний (не UUID) `:companyId` → 404 `Company not found` завжди (pipe стоїть перед `@Body`);
- UUID-подібний, але неіснуючий/чужий/видалений `:companyId` **з невалідним тілом** → **400** (пайпи Nest виконуються до хендлера);
- з валідним тілом → 404 `Company not found`.

Чому: інакше треба або валідувати тіло вручну в хендлері (втрачаємо `@Body({ schema })` і Swagger-схему — відхід від конвенції), або робити зайвий запит існування перед валідацією; 400 за тілом не залежить від стану запису, тому нічого не розкриває (ні оракула існування, ні стану). **@business-analyst / @qa-engineer:** AC3.10 і BR14 читати так; тести пишуться за цим правилом.

## 1. Огляд

Новий модуль `src/companies/` (один модуль на агрегат) + спільні хелпери в `src/common/`:

```
src/common/text.ts            NEW  plainText(), queryText(), CF_EXCEPT_JOINERS   (Q4)
src/common/escape-like.ts     NEW  escapeLike()                                  (BR11)
src/common/soft-delete.ts     NEW  scoped(workspaceId, 'active' | 'deleted')      (ADR 0006)
src/workspaces/workspaces.schemas.ts  CHANGE  WorkspaceName = plainText({ max: 100 })
src/companies/companies.module.ts       NEW  controllers: [CompaniesController], providers: [CompaniesService, WorkspaceMembershipGuard]
src/companies/companies.controller.ts   NEW  @Controller('workspaces/:workspaceId/companies') + @WorkspaceScoped()
src/companies/companies.service.ts      NEW  бізнес-логіка, Prisma лише тут
src/companies/companies.schemas.ts      NEW  Zod: body/query/view/list
src/app.module.ts                       CHANGE  imports += CompaniesModule
prisma/schema.prisma + migrations/<ts>_add_companies  NEW (database-engineer)
```

Схема: `CompaniesController` → `CompaniesService` → `PrismaService` (`prisma.company`). Guard-и: глобальний `AccessTokenGuard` (401) → `WorkspaceMembershipGuard` (404 воркспейсу / 403 `@MinRole`) → pipes (`UuidOrNotFoundPipe` 404, Zod 400) → сервіс (403 за `deleted=only`, 404 компанії). Жодних interactive-транзакцій, advisory lock-ів і raw SQL у цьому зрізі.

## 2. API-контракт

База: `/v1/workspaces/:workspaceId/companies`. Усі маршрути `@WorkspaceScoped()`; `workspaceId` лише з `@CurrentWorkspace()`. Помилки — `AllExceptionsFilter`; `Cache-Control: no-store` — глобально.

### 2.1 Ендпойнти

| Метод | Шлях | `@MinRole` | Запит | Успіх | Помилки |
| --- | --- | --- | --- | --- | --- |
| GET | `/companies` | member (корзина `deleted=only` — admin, сервіс) | query `ListCompaniesQuery` | 200 `CompanyList` | 400, 401, 403 (`deleted=only` для member), 404 `Workspace not found` |
| POST | `/companies` | member | body `CreateCompanyBody` | 201 `CompanyView` | 400, 401, 403 (CSRF), 404 W, 413 |
| GET | `/companies/:companyId` | member | — | 200 `CompanyView` | 401, 404 W / `Company not found` |
| PATCH | `/companies/:companyId` | member | body `UpdateCompanyBody` | 200 `CompanyView` | 400, 401, 403 (CSRF), 404 W / Company, 413 |
| DELETE | `/companies/:companyId` | **admin** | — | 204 (без тіла) | 401, 403 `Insufficient role`, 404 W / Company |
| POST | `/companies/:companyId/restore` | **admin** | тіло ігнорується (немає `@Body`) | 200 `CompanyView` | 401, 403, 404 W / Company |

`:companyId` → `new UuidOrNotFoundPipe('Company not found')` (без aliases; верхній регістр канонізується в нижній, AC2.2). Порядок перевірок: 401 → 404 W → 403 `@MinRole` → 404 malformed id → 400 query/body → 403 `deleted=only` → 404 Company.

### 2.2 Zod-схеми

```ts
// src/common/text.ts
/** Unicode Cf except ZWNJ (U+200C) and ZWJ (U+200D) — security review #3 of CRM-006. */
export const CF_EXCEPT_JOINERS = /(?![‌‍])\p{Cf}/u;
const CC = /\p{Cc}/u;
const CC_EXCEPT_LINE_BREAKS = /(?![\t\n\r])\p{Cc}/u;

/**
 * Plain-text field of a body (BR1, BR4–BR6): trim, 1..max code points, no Cc (multiline: \t \n \r allowed inside),
 * no Cf except ZWJ/ZWNJ. Stored verbatim after trim. Raw bound before trim: 4 × max UTF-16 units
 * (max code points ≤ 2 × max units, the rest is room for whitespace that trim removes) — WorkspaceName had 400 for 100.
 * Messages are exactly those of the former WorkspaceName (CRM-006 tests depend on them).
 */
export function plainText({ max, multiline = false }: { max: number; multiline?: boolean }) {
  return z.string()
    .max(max * 4, `must be at most ${max} characters`)
    .trim()
    .refine((s) => codePoints(s) >= 1, 'must not be empty')
    .refine((s) => codePoints(s) <= max, `must be at most ${max} characters`)
    .refine((s) => !(multiline ? CC_EXCEPT_LINE_BREAKS : CC).test(s), 'must not contain control characters')
    .refine((s) => !CF_EXCEPT_JOINERS.test(s), 'must not contain invisible or bidirectional control characters');
}

/** Free-text query filter (BR7, BR11): trim; empty → undefined (no filter); ≤ max code points; no Cc. Repeated → 400 (array). */
export function queryText(max: number) {
  return z.string()
    .max(max * 4, `must be at most ${max} characters`)
    .trim()
    .refine((s) => codePoints(s) <= max, `must be at most ${max} characters`)
    .refine((s) => !CC.test(s), 'must not contain control characters')
    .transform((s) => (s === '' ? undefined : s))
    .optional();
}

// src/common/escape-like.ts — for Prisma `contains`/`startsWith` (Prisma does NOT escape, spike S4).
// PostgreSQL's default LIKE escape character is the backslash.
export const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);
```

```ts
// src/companies/companies.schemas.ts
export const CompanyName = plainText({ max: 200 });                 // BR1
export const Industry = plainText({ max: 100 });                    // BR6
export const Phone = plainText({ max: 50 });                        // BR4
export const Notes = plainText({ max: 5000, multiline: true });     // BR5
export const Website = z.string()                                   // BR3
  .max(2048 * 4, 'must be at most 2048 characters')
  .trim()
  .refine((s) => codePoints(s) >= 1, 'must not be empty')
  .refine((s) => codePoints(s) <= 2048, 'must be at most 2048 characters')
  .refine((s) => !/[\s\p{Cc}]/u.test(s) && !CF_EXCEPT_JOINERS.test(s), 'must not contain spaces or control characters')
  .refine((s) => !/[\\"<>`{}|^]/.test(s), 'must not contain \\ " < > ` { } | ^')   // fix round: before URL parsing (\ → / in WHATWG)
  .refine(isHttpUrl, 'must be an http(s) URL with a host and without credentials');
// isHttpUrl(s): /^https?:\/\//i.test(s)   ← обов'язково: WHATWG приймає "http:acme.test" як http://acme.test
//   && URL.canParse(s) && (u = new URL(s)).hostname !== '' && u.username === '' && u.password === ''
// Зберігається сирий trimmed рядок (не u.href) — BR3 «дослівно». Cf у URL теж 400 (архітектор: антиспуфінг; AC не суперечить).

const optional = <T extends z.ZodType>(t: T) => t.nullable().optional();   // absent = no change / null; null = clear

// prefault({}): порожнє/не-JSON тіло → 400 з `name` (як CreateWorkspaceBody). z.object відкидає id, workspaceId,
// createdAt, updatedAt, deletedAt, role, foo (BR15, T6).
export const CreateCompanyBody = z.object({
  name: CompanyName,
  website: optional(Website), industry: optional(Industry), phone: optional(Phone), notes: optional(Notes),
}).prefault({} as never);

export const UPDATABLE = ['name', 'website', 'industry', 'phone', 'notes'] as const;
export const UpdateCompanyBody = z
  .object({
    name: CompanyName.optional(), // null is a 400 (AC3.5)
    website: optional(Website),
    industry: optional(Industry),
    phone: optional(Phone),
    notes: optional(Notes),
  })
  .prefault({} as never)
  .refine((b) => UPDATABLE.some((k) => b[k] !== undefined), {
    message: `must contain at least one of: ${UPDATABLE.join(', ')}`,
    path: ['body'], // the pipe prefixes the path: "body: must contain at least one of: ..." (AC3.6)
  });
export type UpdateCompanyBody = z.infer<typeof UpdateCompanyBody>;

export const ListCompaniesQuery = PaginationQuery.extend({
  q: queryText(100).meta({ description: 'Case-insensitive substring of the name; % _ \\ are literal' }),
  industry: queryText(100).meta({ description: 'Exact industry, case-insensitive' }),
  sort: z.enum(['name', 'createdAt', 'updatedAt']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  deleted: z.enum(['exclude', 'only']).default('exclude').meta({ description: '`only` = trash (admin or owner)' }),
});
// Повтори (`sort=a&sort=b`, `q=a&q=b`, `deleted=…&deleted=…`) Express віддає масивом → z.string/z.enum → 400 з назвою поля.

export const CompanyView = z.object({
  id: z.uuid(), name: z.string(),
  website: z.string().nullable(), industry: z.string().nullable(), phone: z.string().nullable(), notes: z.string().nullable(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable(),
});
export const CompanyList = pageOf(CompanyView);
```

PATCH-семантика (BR14): відсутній ключ = без змін (Zod → `undefined`, Prisma ігнорує `undefined`); `null` в optional = очистити; `""`/пробіли = 400 (`must not be empty`); `name: null` = 400. Сервіс будує `data` явно з `UPDATABLE` (не spread тіла). Повтор тих самих значень → 200, `updatedAt` оновлюється (AC3.8 дозволяє).

### 2.3 Приклади

```http
POST /v1/workspaces/7d0c…/companies
{ "name": "  Acme  ", "website": "https://acme.test", "industry": "Software" }
→ 201 { "id": "9b1e…", "name": "Acme", "website": "https://acme.test", "industry": "Software", "phone": null,
        "notes": null, "createdAt": "2026-12-14T10:00:00.000Z", "updatedAt": "2026-12-14T10:00:00.000Z", "deletedAt": null }

GET /v1/workspaces/7d0c…/companies?q=ac&industry=software&sort=name&order=asc&limit=2
→ 200 { "items": [ … ], "total": 3, "limit": 2, "offset": 0 }

GET /v1/workspaces/7d0c…/companies?deleted=only        (member)
→ 403 { "statusCode": 403, "error": "FORBIDDEN", "message": "Insufficient role", "path": "…", "timestamp": "…" }

PATCH /v1/workspaces/7d0c…/companies/9b1e…   {}
→ 400 { …, "message": ["body: must contain at least one of: name, website, industry, phone, notes"] }

DELETE /v1/workspaces/7d0c…/companies/9b1e…   → 204;  повторно → 404 "Company not found"
POST   /v1/workspaces/7d0c…/companies/9b1e…/restore → 200 CompanyView (deletedAt: null)
```

### 2.4 Контролер (скелет)

```ts
const COMPANY_ID = new UuidOrNotFoundPipe('Company not found');

@ApiTags('companies')
@Controller('workspaces/:workspaceId/companies')
@WorkspaceScoped()
// @ApiParam({ name: 'companyId', format: 'uuid' }) — на кожному методі з :companyId (не на класі)
export class CompaniesController {
  @Get()            list(@CurrentWorkspace() ws, @Query({ schema: ListCompaniesQuery }) q)            → service.list(ws, q)
  @Post()           create(@CurrentWorkspace() ws, @Body({ schema: CreateCompanyBody }) b)             → service.create(ws, b)
  @Get(':companyId')    get(ws, @Param('companyId', COMPANY_ID) id)                                     → service.get(ws, id)
  @Patch(':companyId')  update(ws, @Param('companyId', COMPANY_ID) id, @Body({ schema: UpdateCompanyBody }) b)  // Param ПЕРЕД Body
  @Delete(':companyId') @MinRole('admin') @HttpCode(204) remove(ws, @Param(...) id): Promise<void>
  @Post(':companyId/restore') @MinRole('admin') @HttpCode(200) restore(ws, @Param(...) id)              // без @Body
}
```
Swagger: `@ApiOperation`, `@ApiOkResponse/ApiCreatedResponse({ standardSchema })`, `@ApiNoContentResponse`, `@ApiBadRequestResponse`, `@ApiForbiddenResponse`, `@ApiNotFoundResponse`, `@ApiPayloadTooLargeResponse` для кожного застосовного коду (AC7.13). Контролер **не** виключати зі Swagger.

## 3. Модель даних (ТЗ для @database-engineer)

### 3.1 Таблиця `companies`

| Поле (Prisma) | Колонка | Тип | Null | Default | Обмеження / примітка |
| --- | --- | --- | --- | --- | --- |
| `id` | `id` | `uuid` | ні | `gen_random_uuid()` | PK |
| `workspaceId` | `workspace_id` | `uuid` | ні | — | FK → `workspaces(id)` **ON DELETE CASCADE** (як `memberships`) |
| `name` | `name` | `text` **`COLLATE "und-x-icu"`** | ні | — | неунікальна; колацію дописати в `migration.sql` вручну (Prisma її не генерує й не бачить, S5) |
| `website` | `website` | `text` | так | — | довжина — в Zod (≤ 2048) |
| `industry` | `industry` | `citext` (`@db.Citext`) | так | — | case-insensitive рівність (S2); розширення вже ввімкнене |
| `phone` | `phone` | `text` | так | — | |
| `notes` | `notes` | `text` | так | — | |
| `createdAt` | `created_at` | `timestamptz(3)` | ні | `now()` | |
| `updatedAt` | `updated_at` | `timestamptz(3)` | ні | `now()` + `@updatedAt` | як в інших моделях |
| `deletedAt` | `deleted_at` | `timestamptz(3)` | так | — | `NULL` = активна (ADR 0006) |

`Workspace` отримує зворотне поле `companies Company[]`. Довжини не дублюються `CHECK`-ами в БД (джерело правди — Zod; як `workspaces.name`).

### 3.2 Індекси (S6; відхід від brief обґрунтовано)

```prisma
@@index([workspaceId, createdAt, id])   // default sort createdAt desc → Index Scan Backward
@@index([workspaceId, updatedAt, id])
@@index([workspaceId, name, id])        // успадковує ICU-колацію колонки name
@@map("companies")
```
- `workspace_id` першим (ізоляція); `deleted_at` — фільтр поверх скану (видалених мало). Варіант brief `(workspace_id, deleted_at, created_at, id)` планувальник для `ORDER BY` під `deleted_at IS NULL` **не використовує** (S6).
- Окремий індекс лише по `workspace_id` не потрібен (покривається будь-яким із трьох).
- `industry` і `q` без індексів: фільтр поверх скану воркспейсу; trigram/FTS — M9 із заміром.
- Partial-індекси (`partialIndexes` preview) — не в цьому зрізі (S9, ADR 0006).

### 3.3 Міграція
`pnpm --filter @crm/api db:migrate:dev --name add_companies`; у згенерованому `migration.sql` замінити `"name" TEXT NOT NULL` на `"name" TEXT COLLATE "und-x-icu" NOT NULL`; переконатися, що немає DROP/перейменувань; `db:drift` (тестова БД) → порожній diff. `resetDatabase` (`test/support/db.ts`) — додати `companies` до `TRUNCATE` явно (CASCADE і так чистить, але явність краща). Сид не змінюємо (поза скоупом).

## 4. Сервіс `CompaniesService` і soft delete (ADR 0006)

```ts
// src/common/soft-delete.ts
export type RecordState = 'active' | 'deleted';
export const scoped = (workspaceId: string, state: RecordState = 'active') =>
  ({ workspaceId, deletedAt: state === 'active' ? null : { not: null } }) as const;
```

| Метод | Prisma | Відповідь |
| --- | --- | --- |
| `list(ctx, q)` | якщо `q.deleted === 'only' && !hasRole(ctx.role, 'admin')` → `ForbiddenException('Insufficient role')`; `where = { ...scoped(ws, q.deleted === 'only' ? 'deleted' : 'active'), ...(q.q && { name: { contains: escapeLike(q.q), mode: 'insensitive' } }), ...(q.industry && { industry: q.industry }) }`; `Promise.all([findMany({ where, orderBy: [{ [sort]: order }, { id: order }], skip, take, select }), count({ where })])` | `Page<CompanyView>` |
| `create(ctx, b)` | `create({ data: { workspaceId: ctx.workspaceId, name, website: b.website ?? null, … }, select })` | `CompanyView` |
| `get(ctx, id)` | `findFirst({ where: { ...scoped(ws), id }, select })` → null → 404 | `CompanyView` |
| `update(ctx, id, b)` | `updateManyAndReturn({ where: { ...scoped(ws), id }, data: pick(b, UPDATABLE), select })` → `[]` → 404 | `CompanyView` |
| `remove(ctx, id)` | `updateMany({ where: { ...scoped(ws), id }, data: { deletedAt: new Date() } })` → `count 0` → 404 | void |
| `restore(ctx, id)` | `updateManyAndReturn({ where: { ...scoped(ws, 'deleted'), id }, data: { deletedAt: null }, select })` → `[]` → 404 | `CompanyView` |

- `select` — константа без `workspaceId` (`satisfies Prisma.CompanySelect`); `toView()` мапить дати в ISO.
- `notFound = () => new NotFoundException('Company not found')`.
- `hasRole` — з `workspaces/min-role.decorator.ts` (fail-closed).
- **Гонки (S7, без транзакцій):** PATCH vs DELETE — один із двох `UPDATE` чекає на row lock і перевіряє `deleted_at IS NULL` наново: PATCH або встиг (200, потім DELETE 204), або 0 рядків (404); PATCH ніколи не пише `deletedAt` → «воскресіння» неможливе (AC3.13). N паралельних DELETE → рівно один `count 1` (AC5.9); N restore → рівно один непорожній `RETURNING` (AC6.8).
- `findUnique` на `company` заборонено; кожен виклик `prisma.company.*` має `scoped(`. Аудит: `grep -n "prisma\.company\." apps/api/src -r | grep -v scoped` — порожньо, крім `create` (там `workspaceId` у `data`).
- Список: `count` і `findMany` — два запити без спільного снапшоту (ADR 0005, як `MembersService.list`).

## 5. Авторизація та ізоляція

- Матриця ролей — spec «Ролі»; реалізація: клас без `@MinRole` (member), `@MinRole('admin')` на `remove`/`restore`, `deleted=only` — сервіс (Q5). admin = owner.
- Дві осі 404: `Workspace not found` (guard, для чужого/невідомого/невалідного W) і `Company not found` (pipe для невалідного id, сервіс для чужого/невідомого/у неправильному стані). Тексти однакові незалежно від причини.
- T6: `workspaceId` ніде не читається з body/query/заголовка (Zod відкидає), `id/createdAt/updatedAt/deletedAt` у тілі ігноруються.
- Plain text: API не санітизує (BR1/BR5); `website` лише http(s) (захист `<a href="javascript:…">`).

## 6. Мапінг AC → тести

Файли: **U1** `src/common/text.spec.ts`, **U2** `src/common/escape-like.spec.ts`, **U3** `src/companies/companies.schemas.spec.ts`, **U4** `src/companies/companies.service.spec.ts` (recording fake `prisma.company`), **U5** `src/workspaces/workspaces.schemas.spec.ts` (наявний, регрес), **E1** `test/companies.e2e-spec.ts`, **E2** `test/companies-isolation.e2e-spec.ts`, **E3** `test/workspace-routes.e2e-spec.ts` (наявний, без змін), **I1** `test/integration/companies-concurrency.int-spec.ts`, **I2** `test/integration/schema.int-spec.ts` (розширити).

| AC | Рівень | Де |
| --- | --- | --- |
| AC1.1–1.3 create happy/ролі | e2e | E1 |
| AC1.4–1.8, 1.13–1.15 trim/межі/Cc/Cf/ZWJ (повна матриця) | unit | U1, U3 (+ по 1–2 кейси в E1: `"   "`→400, 200/201 code points, ZWJ→201) |
| AC1.9 unicode/спецсимволи дослівно | e2e | E1 |
| AC1.10, 5.7, 6.7 дублікати назв | e2e | E1 |
| AC1.11–1.12 website (повні списки) | unit | U3 (+ `javascript:`, `http:acme.test`, userinfo в E1) |
| AC1.16–1.17 null у create, кілька помилок | unit + e2e | U3, E1 |
| AC1.18–1.19, 3.9, 4.21, 6.10 mass assignment / T6 | e2e | E2 (T6) |
| AC1.20, 2.7, 3.12, 4.23, 5.10, 6.11 (401) | e2e | E2 (T8/T9) |
| AC1.21, 2.8 не-член | e2e | E2 (T1/T10) |
| AC1.22 413 | e2e | E1 (1 кейс) |
| AC2.1–2.6 get | e2e | E1 (AC2.4 — `MALFORMED_IDS` у E2/T10) |
| AC3.1–3.4, 3.8, 3.11 PATCH | e2e | E1; `data` лише з присутніх ключів — U4 |
| AC3.5–3.7 PATCH 400 (атомарність, `updatedAt` без змін) | unit + e2e | U3, E1 (snapshot рядка) |
| AC3.10 not found (з поправкою «400 тіла раніше 404 для UUID-id», §Уточнення) | e2e | E1 |
| AC3.13 гонка PATCH/DELETE ×10 | integration | I1 (сервіс напряму, `Promise.all`) |
| AC4.1–4.8 формат, пагінація, повний порядок, sort/order 400 | e2e (+unit orderBy/tail id) | E1, U4, U3 |
| AC4.9–4.13 `q` (регістр, кирилиця, `% _ \`, trim, межі) | unit + e2e | U2, U3, U4 (`contains` = escaped), E1 (усі кейси AC4.11 — проти реальної БД) |
| AC4.14–4.15 `industry` (додати кириличний кейс `пз`/`ПЗ`, R3) | e2e + unit | E1, U3 |
| AC4.16 комбінація + total | e2e | E1 |
| AC4.17, 5.2, 2.5, 6.2, 4.24 «видалене не видно» | e2e | E1 через `expectDeletedInvisible` (§7.3) |
| AC4.18–4.20 корзина, 403/400 | e2e + unit | E1, U4 (403 до запиту в БД), U3 |
| AC4.22, 7.4 T4 | e2e | E2 |
| AC5.1, 5.3, 5.5, 5.6, 5.8 delete | e2e | E1 (+ `count(*)` рядків не зменшився) |
| AC5.4, 6.6, 7.7, 7.12 ролі (T7, multi) | e2e | E2 |
| AC5.9, 6.8 паралельні delete/restore ×5 | integration | I1 |
| AC5.11 роль з БД | e2e | E2 (через `addMember`/пряме пониження adminA → повернути) |
| AC6.1–6.5, 6.9 restore | e2e | E1 |
| AC7.1–7.3, 7.10 T1/T2/T3/T10 (обидві осі 404, `snapshotCompanies`) | e2e | E2 |
| AC7.5 T5 | — | не застосовний (CRM-036); у E2 — `it.todo` з посиланням |
| AC7.8–7.9 T8/T9 на 6 маршрутах | e2e | E2 |
| AC7.11 колишній член | e2e | E2 |
| AC7.13 сторож маршрутів, Swagger | e2e | E3 (автоматично) + E1: `/docs-json` містить 6 операцій |
| AC7.14 cascade | integration | I2 (видалити воркспейс → компанії зникли, включно з видаленими) |
| ADR 0006 сторож «кожен виклик scoped» | unit | U4: для кожного публічного методу кожен записаний виклик має `where.workspaceId === ctx.workspaceId` і ключ `where.deletedAt` (`create` — `data.workspaceId`) |
| Схема БД: колація `und-x-icu` на `name`, `citext` на `industry`, 3 індекси, FK cascade | integration | I2 (`pg_attribute`/`pg_collation`, `pg_indexes`) — бо `db:drift` колацію не бачить (S5) |

## 7. Тест-підтримка

### 7.1 `test/support/tenancy.ts`
+ `snapshotCompanies(prisma, workspaceId)` — усі колонки, `orderBy: { id: 'asc' }` (аналог `snapshotMemberships`), включно з видаленими.

### 7.2 E2 — структура як `workspaces-isolation.e2e-spec.ts`
Фікстура `beforeAll`; `cA`, `cAdel` (видалена) у A; `cB`, `cBdel` у B — створені через API (ownerB) / прямо в БД для видалених. Мутуючі кейси працюють на свіжих компаніях, а не на спільних.

### 7.3 `test/support/soft-delete.ts` (новий, еталон для CRM-036–039)
```ts
export async function expectDeletedInvisible(opts: {
  server: App; actor: Actor; workspaceId: string;
  resource: string;            // '/companies'
  id: string; searchText: string;  // q, що гарантовано знаходить запис, якби він був активним
  notFound: string;            // 'Company not found'
  sorts: readonly string[];    // ['name', 'createdAt', 'updatedAt']
}): Promise<void>
// GET/PATCH({валідне тіло})/DELETE /:id → 404 notFound; список без параметрів, з q=searchText, з кожним sort×order
// і limit=100 → id відсутній, total не враховує; ?deleted=only (actor має бути admin+) → id присутній.
```

### 7.4 I1 — гонки
Через `CompaniesService` із `createTestPrisma()` (без HTTP): `Promise.all([update, remove])` ×10 → після кожної ітерації `deletedAt ≠ null`, PATCH ∈ {200-еквівалент, NotFoundException}; 5× `remove` → рівно 1 успіх; 5× `restore` → рівно 1 успіх.

## 8. План задач

Після кожного кроку — зелені `build`, `typecheck`, `lint`, `test`; після 3, 7, 9 — ще `test:e2e`.

1. **[DB] @database-engineer** — модель `Company` + `Workspace.companies`, міграція `add_companies` з ручною `COLLATE "und-x-icu"` (§3); `db:drift` порожній; I2: колонки/колація/citext/індекси/FK cascade (AC7.14); `resetDatabase` + `companies`. Перевірити, що міграція застосовується в CI-образі (`postgres:17-alpine`, ICU) — якщо `und-x-icu` відсутня, **стоп і до архітектора** (R2).
2. **[BE] @backend-developer** — `common/text.ts` + U1; `WorkspaceName = plainText({ max: 100 })`; U5 і e2e воркспейсів зелені без змін тестів.
3. **[BE]** `common/escape-like.ts` + U2; `common/soft-delete.ts`.
4. **[BE]** `companies.schemas.ts` + U3 (повні матриці BR1–BR7, website, PATCH-порожнє, query 400).
5. **[BE]** `companies.service.ts` + U4 (recording fake: сторож `scoped`, orderBy з хвостом `id`, `escapeLike`, 403 корзини до запиту, мапінг `[]`/`count 0` → 404, `data` лише з присутніх ключів).
6. **[BE]** контролер + модуль + `AppModule`; Swagger-декоратори; E3 зелений (сторож бачить 6 нових маршрутів).
7. **[BE]** E1 (CRUD, список, фільтри, пагінація, soft delete/restore, корзина) + `test/support/soft-delete.ts`.
8. **[BE]** E2 (T1–T10, ролі, multi, колишній член) + `snapshotCompanies`.
9. **[BE]** I1 (гонки).
10. **[BE]** README: короткий розділ «Companies» (маршрути, ролі, soft delete/корзина); `/docs-json` перевірено.
11. **[Docs] @tech-writer** (після merge) — скіл `tenant-isolation`: розділ «Soft delete» (ADR 0006: `scoped`, аудит-grep, `expectDeletedInvisible`, recording fake); `api-contract`: `?deleted=only`, `POST …/:id/restore`, 404-правило станів.

## 9. Нові залежності
Немає. Prisma preview-фічі не додаються.

## 10. Ризики та альтернативи

| # | Ризик | Пом'якшення |
| --- | --- | --- |
| R1 | Забутий `deletedAt` у новому запиті (тиражується на CRM-036+) | ADR 0006: `scoped()` в кожному `where`, U4-сторож, `expectDeletedInvisible`, grep-аудит; review blocker |
| R2 | ICU-колація `und-x-icu` відсутня в якомусь образі PostgreSQL → міграція падає | офіційні образи (включно з alpine) зібрані з ICU; локально PG16 має; CI перевірить на кроці 1. Запасний варіант — `COLLATE "C"` (стабільно, але не лінгвістично) або колація БД за замовчуванням — рішення архітектора на тоді |
| R3 | `citext`/`ILIKE` для не-ASCII залежать від `LC_CTYPE` БД (під `"C"` кирилиця не згортається, S1) | dev/CI — `C.UTF-8`/`en_US.utf8`: працює; e2e AC4.9 (`ромашка`) і кириличний кейс `industry` ловлять регрес; для `q` ICU-колація колонки `name` робить ILIKE незалежним від ctype БД |
| R4 | Оновлення ICU змінює порядок → попередження про версію колації, потрібен `REINDEX` індексу по `name` | стандартна процедура PostgreSQL при мажорному оновленні ОС/ICU; записати в runbook M10 |
| R5 | `updatedAt` — клієнтський час (`@updatedAt`); `>` у AC3.1 може дати рівність у межах 1 мс | QA: перевіряти `>=`/`≠ попередньому` з паузою ≥ 2 мс або порівнювати з `before` |
| R6 | `ILIKE '%q%'` без індексу; глибокі offset (ADR 0005) | прийнятно для навчального обсягу; pg_trgm/FTS — M9 |
| R7 | Відмінність від spec AC3.10/BR14 (400 тіла раніше 404 компанії для UUID-id) | §Уточнення; BA/QA читають так |
| R8 | Відповідь списку до ~2 МБ через `notes` при `limit=100` | Q3: прийнято; окремий тікет після заміру |
| R9 | Видалений рядок зберігається безстроково (GDPR) | поза скоупом; рішення користувача + ADR про retention/purge |

Альтернативи soft delete (Prisma extension, view/RLS, архівна таблиця, індекси з `deleted_at`/partial) — у ADR 0006. Відкинуто також `lower(industry)`-expression-індекс (Prisma його не описує → `db:drift`) і `mode: 'insensitive'` для `industry` (ILIKE з wildcard-семантикою, S4).

## 11. ADR
[`0006-soft-delete-pattern.md`](../../adr/0006-soft-delete-pattern.md) — accepted. Колація/citext/індекси — рішення рівня ресурсу, зафіксовані тут (не повторюваний патерн → без окремого ADR); CRM-036 повторює їх для `firstName`/`lastName` (`und-x-icu`) і `email` (`citext`).

## 12. Питання до користувача
Немає (NEEDS-INPUT не потрібен): усі варіанти нерівноцінні, рішення обґрунтовані spike-ами. Відкладені рішення користувача (не блокують): hard delete/purge/retention корзини (brief).
