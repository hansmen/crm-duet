# CRM-038: Задачі (зріз 4 майлстоуну 7) — Brief + Spec + Design (роль BA)

- **Автор:** [@solution-architect] (також BA), 2026-12-17. Режим — економний (ORCHESTRATION «Економний режим»).
- **Вхід:** BACKLOG (рядок CRM-038), handoff CRM-040 «Відкладено», design CRM-040, ADR 0005–0007, код `src/deals`, `src/workspaces`.
- **Розмір:** M, один PR; один виконавець (`backend-developer`): S0 → міграція → код → тести.
- **Нового ADR немає:** посилання на контакт/компанію/угоду — ADR 0007 без змін; посилання на виконавця — той самий
  складений FK, лише дія `ON DELETE SET NULL (assignee_id)` (членство видаляється фізично), див. D4 і spike.
- **Spike (2026-12-17, PG 16 + Prisma 7.10.1, scratch-БД `crm_spike_038`, видалена):**
  1. `@relation(fields: [workspaceId, assigneeId], references: [workspaceId, userId], onDelete: SetNull)` на
     `Membership @@unique([workspaceId, userId])` валідна; Prisma генерує `ON DELETE SET NULL` (обнулив би й NOT NULL
     `workspace_id`) і друкує **warning** «SetNull when a referenced field is required» (не помилка).
  2. Вручну виправлений у міграції `ON DELETE SET NULL ("assignee_id")` (PG 15+) працює: `DELETE FROM memberships` →
     `assignee_id = NULL`, `workspace_id` збережено; вставка з не-членом → 23503.
  3. `prisma migrate diff` (= `db:drift`) після ручної правки — **«No difference detected»** (список колонок drift не
     бачить ⇒ перевіряє `schema.int-spec` через `pg_get_constraintdef`). З `onDelete: NoAction` у схемі drift червоний ⇒
     у схемі обов'язково `SetNull`.

## 0. Brief

**Проблема:** менеджеру потрібні наступні дії («подзвонити до п'ятниці», «надіслати КП») прив'язані до клієнта чи
угоди й до відповідального, з дедлайном і списком «мої / прострочені».
**Скоуп:** CRUD задач воркспейсу; прив'язка до контакту, компанії, угоди (0–3 одночасно); виконавець — член
воркспейсу; дедлайн; позначка «виконано»; фільтри, сортування, пагінація; soft delete + корзина + restore; борг CRM-040 (S0).
**Поза скоупом:** пріоритет, нагадування/сповіщення, повторювані задачі, підзадачі, коментарі, автор задачі,
стрічка активностей (CRM-039), аудит (M9), UI, bulk, purge.

## 1. Рішення

| # | Рішення | Чому |
| --- | --- | --- |
| D1 | Поля: `title` (≤ 200), `description` (≤ 5000, багаторядковий, `Notes`), `dueAt` (timestamptz, nullable), `completedAt` (nullable). **Статус не зберігається:** `status = completedAt ? 'done' : 'open'` | Одне джерело правди (як D8 угод); дедлайн із часом («дзвінок о 15:00») ⇒ `timestamptz`, не `date` |
| D2 | Статус змінюється в PATCH: `status: 'done'` → `completedAt = now()`, `'open'` → `null`; клієнт `completedAt` не задає. Повторне `done` оновлює `completedAt` (PATCH = встановити стан; один оператор Prisma) | Без окремих ендпойнтів і raw SQL; час — серверний |
| D3 | Прив'язка — **три незалежні nullable FK** `contactId`, `companyId`, `dealId` (будь-яка комбінація, 0–3), кожен складений `(workspace_id, x_id) → x(workspace_id, id) NO ACTION` (ADR 0007). Видалена ціль → `null` у проекції, id зберігається | Поліморфне `targetType/targetId` не має FK (ізоляція лише в коді — ADR 0007 альт. B); «рівно одна» заважає типовому «угода + її контакт» |
| D4 | `assigneeId` = `user_id` члена; FK `(workspace_id, assignee_id) → memberships(workspace_id, user_id) ON DELETE SET NULL (assignee_id)`. Вихід/видалення члена (фізичний DELETE membership) знімає призначення в тій самій транзакції; задача не видаляється; повернення в воркспейс призначення не відновлює | Інваріант «виконавець — поточний член» тримає БД; без перевірок на читанні й без змін у `MembersService` |
| D5 | Ролі: member — list/get/create/PATCH будь-якої задачі воркспейсу; admin/owner — + DELETE, restore, корзина | Як у всіх ресурсах; власність задач — поза скоупом |
| D6 | Пре-чек цілей і виконавця (ADR 0007 п. 2) паралельно до запису; **гонка з виходом члена** закривається FK: P2003 на `tasks_assignee_fkey` → 404 `Assignee not found` (новий `isForeignKeyViolation`) | Без lock-ів і транзакцій; результат завжди один із двох лінеаризовних |
| D7 | Сортування за замовчуванням `dueAt asc` (NULLS LAST), далі `id asc` | Задачі читають «що горить першим» |
| D8 | Пріоритету немає | Не в BACKLOG; YAGNI |

## 2. Spec

**Ролі:** D5; роль — з БД на кожному запиті. **Помилки:** `AllExceptionsFilter`; 400 — масив рядків з префіксом поля;
404/403 — рядок. `Cache-Control: no-store`.

### S0. Борг CRM-040 (handoff «Відкладено»)
- **AC0.1** `moveDealSql`: коли факти дозволяють, але `UPDATE` не відбувся через паралельну зміну рядка (EvalPlanQual:
  угоду видалили або вона вже в цільовій стадії), оператор повертає `deal = NULL` замість знімка `d` до row-lock-а;
  сервіс тоді перечитує угоду (`findFirst` scoped): немає → 404 `Deal not found`, є → 200 з **фактичним** рядком.
  No-op (угода вже в цільовій стадії за знімком) і далі повертає `d`. Int: move ∥ DELETE, move ∥ move у ту саму стадію ×N —
  відповідь 200 завжди має `stageId` = цільова, інакше 404; ніколи 500.
- **AC0.2** **Знайдено в цьому дизайні:** `restoreDealSql` при restore ∥ restore дає другому `facts = true, deal = NULL`
  → `withRefs([null])` → 500. Те саме правило, що AC0.1: `deal = NULL` при всіх фактах → 404 `Deal not found`
  (угоди вже немає в корзині). Int: restore ∥ restore ×N → рівно один 200 і один 404.
- **AC0.3** `withRefs` угод: стадію/пайплайн, яких немає серед активних, довантажує запитом `scoped(ws, 'deleted')`
  **для будь-якого стану** (зараз лише для корзини) — move + видалення старої/нової стадії між записом і проекцією
  більше не дає 500 `deal reference invariant`; помилка лишається лише для неіснуючого рядка. Unit: активна угода з
  видаленою стадією → об'єкт стадії, 5 запитів.
- **AC0.4** minor 3 (пре-чек `update` не атомарний) — закрити як прийняте ADR 0007 п. 2 (коментар у JSDoc
  `DealsService.update`), без зміни коду. Нітпіки: тест «exclusive waits shared» перевіряє `granted = false` у `pg_locks`;
  JSDoc `NewDeal.amountMinor` (тип — число, не рядок); перенос довгого рядка JSDoc `stages.service.ts:45`.

### S1. Створення — `POST /tasks`
- **AC1.1** member `{ title }` → 201: `status: 'open'`, `completedAt`, `dueAt`, `description`, усі id і проекції — `null`, `deletedAt: null`.
- **AC1.2** Повне тіло → 201: `dueAt` — ISO UTC з мс; `assignee {userId, email}`, `contact {id, firstName, lastName}`, `company {id, name}`, `deal {id, title}`; `assigneeId` = власний id працює.
- **AC1.3** Валідація (400, нічого не створено), повідомлення з префіксом поля:

| Поле | Невалідні значення |
| --- | --- |
| `title` | відсутнє, `""`/пробіли, 201 code point, Cc/Cf (`plainText`), не рядок |
| `description` | 5001 code point, не рядок |
| `dueAt` | не ISO datetime, без зсуву (`2027-01-01T10:00`), лише дата, рік < 1900 або > 2999 |
| `assigneeId`, `contactId`, `companyId`, `dealId` | не UUID (у тілі `me` не підтримується → 400) |
| тіло | порожнє / не JSON → 400 з `title` |

- **AC1.4** 404 (нічого не створено), порядок Contact → Company → Deal → Assignee; для кожної цілі однаково — невідома, іншого воркспейсу (T5), видалена (для виконавця: не член / колишній член / користувач іншого воркспейсу):
  `Contact not found`, `Company not found`, `Deal not found`, `Assignee not found`.
- **AC1.5** (T6) `id`, `workspaceId`, `status`, `completedAt`, `createdAt`, `deletedAt`, проекції в тілі ігноруються.

### S2. Читання — `GET /tasks`, `GET /tasks/:taskId`
- **AC2.1** GET by id → 200; невідомий/чужий/видалений/некоректний id → 404 `Task not found`.
- **AC2.2** Список: конверт ADR 0005; `limit` 1–100, `offset` ≥ 0; повтор параметра → 400.
- **AC2.3** Фільтри (AND):

| Параметр | Поведінка |
| --- | --- |
| `q` | підрядок `title` без регістру, `% _ \` — літерали; `q=` — без фільтра; > 200 → 400 |
| `assigneeId` | UUID → задачі цього користувача (чужий/невідомий → порожня сторінка); `me` → викликача; `none` → без виконавця; інше → 400 |
| `status` | `open` (`completedAt IS NULL`) / `done`; інше → 400 |
| `overdue` | лише `true`: `completedAt IS NULL AND dueAt < now()`; інше значення → 400 |
| `dueAfter` / `dueBefore` | ISO datetime зі зсувом; `dueAt >= dueAfter`, `dueAt < dueBefore`; задачі без `dueAt` не потрапляють; `dueAfter > dueBefore` → 400 |
| `contactId`, `companyId`, `dealId` | задачі **активної** цілі свого воркспейсу; видалена/чужа/невідома → порожня сторінка; не UUID → 400 |
| `deleted` | `exclude` (default) / `only` (корзина, admin+, інакше 403 після Zod) |

- **AC2.4** Сортування `sort ∈ dueAt|createdAt|updatedAt|title` (default `dueAt`), `order ∈ asc|desc` (default `asc`); `dueAt` — NULLS LAST в обох напрямках; останній ключ — `id` у тому ж напрямку.
- **AC2.5** Проекція без N+1: на сторінку ≤ 4 запити (members+email, contacts, companies, deals), 0 — якщо id немає. Видалена ціль → `null` (id збережено), після її restore — знову об'єкт.

### S3. Редагування — `PATCH /tasks/:taskId`
- **AC3.1** member; відсутній ключ = без змін, `null` = очистити (`title: null` → 400); `updatedAt` змінюється; порожнє тіло → 400 `body: must contain at least one of: …`.
- **AC3.2** `status: 'done'` → `status: 'done'`, `completedAt` ≈ now; `'open'` → `completedAt: null`; `status: null`/інше → 400; `completedAt` у тілі ігнорується.
- **AC3.3** Цілі/виконавець невідомі/чужі/видалені/не член → 404 цілі (порядок AC1.4), задача без змін; невідома задача + погана ціль → 404 `Task not found`.

### S4. Видалення, корзина, відновлення
- **AC4.1** admin `DELETE` → 204; задача невидима на всіх шляхах (`expectDeletedInvisible`); повтор → 404; цілі й членство не змінюються.
- **AC4.2** Корзина `deleted=only` (admin+): ті самі фільтри/сортування.
- **AC4.3** `POST /tasks/:taskId/restore` → 200, задача активна з тими самими полями; видалені цілі не блокують (`null`); не в корзині/чужа/невідома → 404 `Task not found`.
- **AC4.4** Матриця ролей (T7): member — list/get/create/PATCH 2xx; DELETE/restore/`deleted=only` → 403 `Insufficient role`, рядок без змін; admin і owner — усе.

### S5. Виконавець і членство
- **AC5.1** Член виходить або його видаляють (`DELETE /members/:userId|me`) → його задачі лишаються, `assigneeId: null`, `assignee: null` (у т. ч. в корзині); інші поля й `updatedAt` без змін; повторне приєднання призначення не повертає.
- **AC5.2** Зміна ролі виконавця не впливає на задачу.

### S6. Ізоляція (T1–T10, `tasks-isolation.e2e-spec.ts`)
- **AC6.1** T1–T4, T6–T10 за скілом `tenant-isolation` для 6 маршрутів задач (обидві осі 404; `expectDeletedInvisible`).
- **AC6.2** T5: `contactId`/`companyId`/`dealId` воркспейсу B і `assigneeId` члена **лише** B у create і PATCH → 404 цілі, нічого не змінено — також для актора-члена обох воркспейсів; фільтри з id B → порожня сторінка; `assigneeId` = користувач, що є членом обох → дозволено (він член A).

### S7. Гонки (`tasks-concurrency.int-spec.ts`, ×N ітерацій, потім інваріант)

| # | Гонка | Допустимі результати |
| --- | --- | --- |
| R1 | create з `assigneeId = U` ∥ видалення членства U | (201, потім задача з `assigneeId: null`) або 404 `Assignee not found`; ніколи 500 |
| R2 | PATCH `assigneeId = U` ∥ видалення членства U | (200, потім `null`) або 404 `Assignee not found`, задача без змін |
| R3 | S0: move ∥ DELETE угоди; move ∥ move в ту саму стадію; restore ∥ restore | AC0.1, AC0.2 |

Інваріант I-T: `SELECT … FROM tasks t WHERE assignee_id IS NOT NULL AND NOT EXISTS (membership (t.workspace_id, t.assignee_id))` = 0 рядків.
**Без тесту (ADR 0007 п. 2, нешкідливо):** прив'язка до контакту/компанії/угоди ∥ їх soft delete — задача посилається на видалену ціль, читається `null`.

- **AC7.1** R1–R3 з таблиці; I-T = 0, I-D (угоди) = 0.

### S8. Схема й контракт
- **AC8.1** (`schema.int-spec`) задача з контактом/компанією/угодою/виконавцем іншого воркспейсу → 23503; `pg_get_constraintdef(tasks_assignee_fkey)` містить `ON DELETE SET NULL (assignee_id)`; `DELETE FROM memberships` обнуляє лише `assignee_id`; `db:drift` зелений.
- **AC8.2** Swagger: 6 маршрутів задач із Zod-схемами, кодами; опис `assigneeId=me|none`, `overdue`, `dueAfter/dueBefore`.

**Разом: 26 AC.** `status` у тілі create ігнорується (T6, AC1.5).

## 3. API-контракт

База `/v1/workspaces/:workspaceId/tasks`; `:taskId` — `UuidOrNotFoundPipe` (некоректний → 404 `Task not found`); guard-и як у угод.

| Метод | Шлях | Роль | Тіло / query | Успіх | Помилки |
| --- | --- | --- | --- | --- | --- |
| GET | `/tasks` | member (`only` → admin) | `ListTasksQuery` | 200 `TaskList` | 400, 401, 403, 404 ws |
| POST | `/tasks` | member | `CreateTaskBody` | 201 `TaskView` | 400, 404 Contact/Company/Deal/Assignee |
| GET | `/tasks/:taskId` | member | — | 200 | 404 Task |
| PATCH | `/tasks/:taskId` | member | `UpdateTaskBody` | 200 | 400, 404 Task/Contact/Company/Deal/Assignee |
| DELETE | `/tasks/:taskId` | admin | — | 204 | 403, 404 |
| POST | `/tasks/:taskId/restore` | admin | — | 200 | 403, 404 |

### 3.1 Zod (`src/tasks/tasks.schemas.ts`)
```ts
const optional = <T extends z.ZodType>(t: T) => t.nullable().optional();
export const TaskTitle = plainText({ max: 200 });
export const DueAt = z.iso.datetime({ offset: true })
  .refine((v) => { const y = new Date(v).getUTCFullYear(); return y >= 1900 && y <= 2999; }, 'must be between years 1900 and 2999');

// z.object strips id, workspaceId, status, completedAt, createdAt, deletedAt, projections (T6).
export const CreateTaskBody = z.object({
  title: TaskTitle, description: optional(Notes), dueAt: optional(DueAt),
  assigneeId: optional(UuidField), contactId: optional(UuidField), companyId: optional(UuidField), dealId: optional(UuidField),
}).prefault({} as never);

export const UPDATABLE = ['title', 'description', 'dueAt', 'status', 'assigneeId', 'contactId', 'companyId', 'dealId'] as const;
export const UpdateTaskBody = z.object({
  title: TaskTitle.optional(), description: optional(Notes), dueAt: optional(DueAt),
  status: z.enum(['open', 'done']).optional(),
  assigneeId: optional(UuidField), contactId: optional(UuidField), companyId: optional(UuidField), dealId: optional(UuidField),
}).prefault({} as never)
  .refine((b) => UPDATABLE.some((k) => b[k] !== undefined), { message: `must contain at least one of: ${UPDATABLE.join(', ')}`, path: ['body'] });

export const TASK_SORTS = ['dueAt', 'createdAt', 'updatedAt', 'title'] as const;
export const ListTasksQuery = PaginationQuery.extend({
  q: queryText(200),
  assigneeId: z.union([z.literal('me'), z.literal('none'), UuidField]).optional(),
  status: z.enum(['open', 'done']).optional(),
  overdue: z.literal('true').optional(),
  dueAfter: DueAt.optional(), dueBefore: DueAt.optional(),
  contactId: UuidField.optional(), companyId: UuidField.optional(), dealId: UuidField.optional(),
  sort: z.enum(TASK_SORTS).default('dueAt'), order: z.enum(['asc', 'desc']).default('asc'),
  deleted: z.enum(['exclude', 'only']).default('exclude'),
}).refine((x) => !x.dueAfter || !x.dueBefore || x.dueAfter <= x.dueBefore,   // порівнювати як Date
          { message: 'must not be after dueBefore', path: ['dueAfter'] });

export const TaskView = z.object({
  id: z.uuid(), title: z.string(), description: z.string().nullable(),
  status: z.enum(['open', 'done']), completedAt: z.iso.datetime().nullable(), dueAt: z.iso.datetime().nullable(),
  assigneeId: z.uuid().nullable(), assignee: z.object({ userId: z.uuid(), email: z.string() }).nullable(),
  contactId: z.uuid().nullable(), contact: ContactRef.nullable(),   // { id, firstName, lastName }
  companyId: z.uuid().nullable(), company: CompanyRef.nullable(),
  dealId: z.uuid().nullable(), deal: z.object({ id: z.uuid(), title: z.string() }).nullable(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable(),
});
export const TaskList = pageOf(TaskView);
```
`ContactRef` — винести з `DealView` у `contacts.schemas.ts` (як `CompanyRef`). Повідомлення (`tasks.constants.ts`):
`Task not found`, `Assignee not found`; `Contact/Company/Deal not found` — реюз констант.

## 4. Модель даних і міграція `add_tasks`

| Поле | Колонка | Тип | Null | Примітка |
| --- | --- | --- | --- | --- |
| `id` | `id` | `uuid` | ні | `gen_random_uuid()` |
| `workspaceId` | `workspace_id` | `uuid` | ні | FK → workspaces CASCADE; спільне в усіх relation |
| `title` | `title` | `text` | ні | |
| `description` | `description` | `text` | так | |
| `dueAt` | `due_at` | `timestamptz(3)` | так | |
| `completedAt` | `completed_at` | `timestamptz(3)` | так | NULL = open |
| `assigneeId` | `assignee_id` | `uuid` | так | user id члена |
| `contactId` / `companyId` / `dealId` | `contact_id` / `company_id` / `deal_id` | `uuid` | так | MATCH SIMPLE |
| `createdAt` / `updatedAt` / `deletedAt` | … | `timestamptz(3)` | як у deals | |

```prisma
assignee Membership? @relation(fields: [workspaceId, assigneeId], references: [workspaceId, userId], onDelete: SetNull, onUpdate: NoAction, map: "tasks_assignee_fkey")
contact  Contact?    @relation(fields: [workspaceId, contactId], references: [workspaceId, id], onDelete: NoAction, onUpdate: NoAction)
company  Company?    @relation(fields: [workspaceId, companyId], references: [workspaceId, id], onDelete: NoAction, onUpdate: NoAction)
deal     Deal?       @relation(fields: [workspaceId, dealId],    references: [workspaceId, id], onDelete: NoAction, onUpdate: NoAction)
@@index([workspaceId, dueAt, id])
@@index([workspaceId, createdAt, id])
@@index([workspaceId, updatedAt, id])
@@index([workspaceId, title, id])
@@index([workspaceId, assigneeId, dueAt])   // «мої задачі» + referencing-сторона FK членства (SET NULL при виході)
@@index([workspaceId, contactId])
@@index([workspaceId, companyId])
@@index([workspaceId, dealId])
@@map("tasks")
```
- Нова ціль FK: `Deal @@unique([workspaceId, id])` (Contact, Company вже мають; `Membership @@unique([workspaceId, userId])` є).
  Згенерований unique input `workspaceId_id` угод — заборонений (коментар у схемі). Зворотні поля: `Workspace.tasks`,
  `Membership.tasks`, `Contact.tasks`, `Company.tasks`, `Deal.tasks` (relation-читання не використовуються).
- Коментар у схемі над `Task`: SetNull **навмисно** (warning Prisma очікуваний), колонковий список дописаний вручну.
- **Вручну в міграції** (`migrate dev --create-only`, далі правка): замінити `ON DELETE SET NULL` у `tasks_assignee_fkey`
  на `ON DELETE SET NULL ("assignee_id")`. Без цього вихід члена з задачами падає (NOT NULL `workspace_id`) — AC8.1 ловить.
  Backfill немає (нова таблиця; новий unique на `deals` містить PK).
- `updatedAt` при SET NULL через FK не змінюється (`@updatedAt` — рівень Prisma) — прийнято, AC5.1.

## 5. Сервіс (`src/tasks/`, Controller → Service → Prisma, без raw SQL і без транзакцій)

| Метод | Реалізація |
| --- | --- |
| `list(ctx, userId, q)` | 403 для `only`/member до БД; `where` = `scoped(ws, state)` + `title contains escapeLike(q)` + `assigneeId`: `me` → `userId`, `none` → `null`, uuid → uuid + `status` → `completedAt: null / { not: null }` + `overdue` → `{ completedAt: null, dueAt: { lt: now } }` + `dueAt: { gte, lt }` (AND з overdue через `AND: [...]`) + `contactId, contact: { is: scoped(ws) }` (так само company, deal); `findMany` ∥ `count`; `withRefs` |
| `get` | `findFirst({ ...scoped(ws), id })` → 404 → `withRefs` |
| `create` | `checkRefs` (паралельно: active contact/company/deal `findFirst scoped`, `membership.findFirst({ workspaceId, userId })`) → 404 у порядку AC1.4 → `task.create({ data, select: SELECT })` (flat); `catch isForeignKeyViolation(e, 'tasks_assignee_fkey')` → 404 Assignee (R1) |
| `update` | `checkRefs` для присутніх рядків-id; на шляху 404 — спершу існування задачі (ADR 0007 п. 2); `data` з whitelist `UPDATABLE`: `status` → `completedAt: done ? new Date() : null`, `dueAt` → `Date`; `updateManyAndReturn({ where: scoped, data, select })` → `[]` → 404; той самий `catch` FK (R2) |
| `remove` | `updateMany({ where: scoped, data: { deletedAt } })` → `count !== 1` → 404 |
| `restore` | `updateManyAndReturn({ where: { ...scoped(ws, 'deleted'), id }, data: { deletedAt: null } })` → `[]` → 404 |

- `isForeignKeyViolation(err, constraint)` у `src/common/prisma-errors.ts`: P2003 (і P2010 для raw) з ім'ям обмеження з
  `meta.driverAdapterError.cause.constraint` — **форму meta під adapter-pg перевірити першим** (як spike S2 CRM-036);
  unit + int R1 це фіксують. Інше — rethrow (500).
- **`withRefs(ctx, rows)`** — один `Promise.all`, порожній набір id — без запиту:
  `membership.findMany({ where: { workspaceId: ws, userId: { in } }, select: { userId: true, user: { select: { email: true } } } })`
  (relation select на `findMany` — один батч-запит, ADR 0007 «Spike»; `Membership` не soft-delete — guard вимагає лише
  `workspaceId`), `contact/company/deal.findMany({ where: { ...scoped(ws), id: { in } } })`. Не знайдено → `null`.
  У корзині — те саме (видалені цілі не показуються).
- `userId` для `me` — з `@CurrentAuth()` у контролері (як `MembersController`), не з `ctx`.
- Мапер: `status` з `completedAt`; дати — `toISOString()`.

## 6. Ізоляція
Як CRM-040 §5: усі Prisma-виклики задач і цілей — `scoped()`; членство — `{ workspaceId: ws, ... }`; складені FK —
інваріант БД для всіх 4 посилань (виконавець з іншого воркспейсу неможливий навіть для члена обох: FK бере пару
`(workspace_id задачі, user_id)`); фільтри з чужими id — порожня сторінка; `assigneeId=<user B>` не розкриває
існування користувача (порожня сторінка = невідомий). Email виконавця видно лише членам того ж воркспейсу (вже відкрито
`GET /members`).

## 7. План для одного виконавця (`backend-developer`)
1. **S0** (AC0.1–0.4): `moveDealSql`/`restoreDealSql` → `deal = NULL` при неуспішному `UPDATE`, сервіс перечитує /
   404; `withRefs` угод — fallback `scoped(ws, 'deleted')` для будь-якого стану; нітпіки; int R3 у `deals-concurrency`.
   Запустити лише `deal-statements.spec`, `deals.service.spec`, `deals-concurrency.int`.
2. **Міграція** `add_tasks` (§4) + правка SET NULL + `schema.int-spec` (AC8.1) + `db:drift`. Перевірити, що
   `test/support/prisma-schema-relations.ts` і `expectScopedCalls` знають `Task` і relation на `Membership`.
3. **Код** (TDD): `isForeignKeyViolation` (+spec); `ContactRef` → `contacts.schemas.ts`; `src/tasks/*` (schemas,
   constants, service, controller, module; `app.module`).
4. **Тести:** unit — `tasks.schemas.spec` (таблиці AC1.3, 2.3, 3.2), `tasks.service.spec` (`guardedPrisma`: порядок 404,
   where фільтрів, `orderOf`, ≤ 4 запити, мапінг P2003); e2e — `tasks.e2e-spec` (+ AC5.1 через `DELETE /members`),
   `tasks-isolation.e2e-spec`; int — `tasks-concurrency.int-spec` (R1–R2 + I-T). Хелпер `test/support/tasks.ts`.
5. **Один раз перед handoff:** build, typecheck, lint, test, test:e2e, db:drift.

## 8. Матриця AC ↔ тести

| AC | Unit | E2E | Int |
| --- | --- | --- | --- |
| 0.1, 0.2 | `deal-statements.spec` (gate/NULL) | — | `deals-concurrency` (R3) |
| 0.3 | `deals.service.spec` | — | — |
| 0.4 | — | — | `deals-concurrency` (`granted = false`) |
| 1.1, 1.2, 1.5 | — | `tasks.e2e` | — |
| 1.3, 3.2 | `tasks.schemas.spec` | `tasks.e2e` (по 1 кейсу на поле) | — |
| 1.4, 3.3 | `tasks.service.spec` (порядок) | `tasks.e2e` | — |
| 2.1–2.4 | `tasks.service.spec` (where, `orderOf`), `tasks.schemas.spec` | `tasks.e2e` | — |
| 2.5 | `tasks.service.spec` (кількість запитів) | `tasks.e2e` (null/restore цілі) | — |
| 3.1, 4.1–4.3 | — | `tasks.e2e` | — |
| 4.4, 6.1, 6.2 | — | `tasks-isolation.e2e` | — |
| 5.1, 5.2 | — | `tasks.e2e` | `schema.int` (SET NULL) |
| 7.1 | `prisma-errors.spec` (P2003) | — | `tasks-concurrency.int` |
| 8.1 | — | — | `schema.int` |
| 8.2 | — | `tasks.e2e` (Swagger JSON) | — |

## 9. Ризики
- **Форма P2003 під adapter-pg** невідома (для P2002 — `constraint.index`); якщо ім'я обмеження недоступне — мапити
  будь-який P2003 на `tasks` при наявному `assigneeId` у тілі (інші FK цілей не можуть впасти: soft delete). Перевірити першим у кроці 3.
- **Prisma warning SetNull** при кожному `generate` — очікуваний, задокументований у схемі; якщо CI колись зробить
  warnings помилками — винести FK у ручний SQL не вийде (drift), тоді ADR.
- **Ручна правка SET NULL (assignee_id)** — drift сліпий; захищено `schema.int-spec` + e2e AC5.1. Майбутня міграція,
  що перегенерує FK, мусить її зберегти (коментар у схемі).
- **`overdue` залежить від `now()` застосунку** (не БД) — тести з `dueAt` у минулому/майбутньому з запасом ≥ 1 год.
- **D2:** повторне `status: done` змінює `completedAt` — прийнято; змінити до реалізації, якщо потрібно інакше.

## 10. Питання до користувача
NEEDS-INPUT немає (видалення лише soft; вихід члена лише знімає призначення, задачі зберігаються; платних сервісів
немає; скоуп = BACKLOG). Дефолти, які можна змінити до реалізації: D2 (повторне `done`), D3 (0–3 цілі одночасно),
D7 (сортування за дедлайном), D8 (без пріоритету).
