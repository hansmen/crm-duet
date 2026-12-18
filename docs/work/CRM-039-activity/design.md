# CRM-039: Історія активностей (зріз 5 майлстоуну 7) — Brief + Spec + Design (роль BA)

- **Автор:** [@solution-architect] (також BA), 2026-12-17. Режим — економний (ORCHESTRATION «Економний режим»).
- **Вхід:** BACKLOG (рядки CRM-039, CRM-040 «без історії переміщень (CRM-039)»), log CRM-038 (nits), roadmap M7/M9,
  ADR 0005–0007, design CRM-038, код `src/deals`, `src/tasks`, `prisma/schema.prisma`.
- **Розмір:** M/L, один PR; один виконавець (`backend-developer`): S0 → міграція → код → тести.
- **Новий ADR:** `docs/adr/0010-cursor-pagination.md` (курсор `(createdAt, id)`, без підпису). Посилання — ADR 0007 без змін.
- **Spike (2026-12-17, PG 17 з docker-compose, scratch-БД `crm_spike_039`, видалена):**
  1. CTE `d AS (SELECT … FROM deals WHERE … AND deleted_at IS NULL FOR UPDATE)` + `UPDATE … FROM d` +
     `INSERT INTO ev … SELECT FROM upd` в одному операторі: паралельна транзакція перевела угоду A→B і тримала рядок;
     наш оператор дочекався, `d` повернув **свіжу** версію (`B`), подія записана як `B→C` (не застарілий знімок `A`).
  2. Те саме ∥ паралельний soft delete → `d` порожній (WHERE перевірено на новій версії) → `dealFound = false` → 404.
  3. `CHECK (octet_length(payload::text) <= 2048)` відхиляє payload 3 КБ (23514).
  PG 17 не має `RETURNING OLD` (лише 18) ⇒ «стадія до» береться з рядка під `FOR UPDATE`.

## 0. Brief

**Проблема:** менеджер відкриває контакт/компанію/угоду і хоче бачити, що відбувалося: нотатки колег і рух угоди по
воронці, від найновішого, з «завантажити ще».
**Скоуп:** нотатки (створити / редагувати / видалити / відновити); системні події угод `deal_created` і
`deal_stage_changed`, записані **в тому самому операторі**, що й зміна; стрічка по контакту, компанії або угоді з
курсорною пагінацією (ADR 0010); nits CRM-038 (S0).
**Поза скоупом:** події задач і контактів/компаній, редагування полів, delete/restore угод (це аудит-історія — M9),
outbox/вебхуки/сповіщення (M8–M9), загальна стрічка воркспейсу, згадки `@`, вкладення (M8), повнотекстовий пошук (M9),
backfill подій для наявних угод, UI.

## 1. Рішення

| # | Рішення | Чому |
| --- | --- | --- |
| D1 | **Активність** = нотатка (`note`, пише користувач) **або** системна подія угоди: `deal_created`, `deal_stage_changed`. Інших типів зараз немає | BACKLOG CRM-040 прямо відклав «історію переміщень» у CRM-039; обидва записи вже є одним gated CTE-оператором ⇒ подія додається ще одним CTE без транзакцій і outbox. Події задач/полів — це аудит M9 (потребують переписати PATCH у raw SQL або outbox) |
| D2 | Подія пишеться **тим самим SQL-оператором**, що й зміна: `ev AS (INSERT INTO activities … SELECT … FROM ins/upd)`. Немає зміни (no-op move, 404/409) ⇒ немає події; є зміна ⇒ рівно одна подія. `move`: рядок угоди береться `FOR UPDATE` (spike 1) — «стадія до» завжди справжня | Атомарність без інтерактивних транзакцій (CRM-027) і без outbox (M9) |
| D3 | Одна таблиця `activities` з `workspace_id`; прив'язка — **3 nullable складені FK** `contact_id`, `company_id`, `deal_id` → `(workspace_id, id)` NO ACTION (ADR 0007), `CHECK num_nonnulls(...) >= 1`. Нотатка: 1–3 цілі (як задачі D3). Подія угоди: `deal_id` + **копія** `contact_id`/`company_id` угоди на момент події (стрічка контакту показує рух його угод) | Поліморфне `target_type/target_id` без FK — ізоляція лише в коді (ADR 0007 альт. B). Копія — знімок «на момент події», не перераховується при зміні контакту угоди |
| D4 | `type` — enum `activity_type`; `body text` (лише нотатки, ≤ 5000, `Notes`); `payload jsonb` (лише події, CHECK об'єкт і ≤ 2048 байт); CHECK `type = 'note'` ⇔ `body IS NOT NULL AND payload IS NULL` | Текст нотатки редагується — окрема колонка; payload — знімок назв стадій (історія не «переписується» при перейменуванні) |
| D5 | `author_id uuid NULL → users(id) ON DELETE SET NULL`: автор нотатки або актор події (з `@CurrentAuth`). Проекція `author {userId, email}` — лише якщо він **зараз** член воркспейсу (батч по `memberships`), інакше `null`, `authorId` зберігається | Членство видаляється фізично — FK на membership знищив би авторство; email колишнього члена не показуємо (як assignee CRM-038) |
| D6 | Права: **member** — стрічка, створити нотатку, редагувати й видаляти **свою**; **admin/owner** — видалити будь-яку нотатку, корзина, restore. Редагувати чужий текст не може ніхто (навіть owner) | Цілісність авторства; модерація — через видалення |
| D7 | Системні події незмінні: PATCH/DELETE події → 409 `System activities cannot be changed`; restore не стосується (їх не видаляють) | Історія не редагується; M9 аудит на них спиратиметься |
| D8 | Нотатки — **soft delete** (ADR 0006): `deleted_at`, корзина `deleted=only` (admin+), `POST /:id/restore` (admin+) | ADR 0006 п. 8: hard delete лише окремим рішенням користувача |
| D9 | Стрічка: `GET /activities` з **рівно одним** з `contactId`/`companyId`/`dealId`; порядок `createdAt desc, id desc`; ADR 0010 (`limit`, `cursor`, `{ items, nextCursor, limit }`). Видалена/чужа/невідома ціль → порожня сторінка (як фільтри задач) | Немає дорогого скану всього воркспейсу; той самий контракт фільтрів, що в задачах |
| D10 | `created_at` подій = `clock_timestamp()` **після** row lock (порядок подій однієї угоди = порядок змін); нотатки — `now()` БД. Колонка `timestamptz(3)` (ADR 0010 п. 2) | Ланцюжок подій угоди впорядкований правильно навіть при гонці move ∥ move — **з точністю до 1 мс**: при рівному `created_at` порядок визначає `id` (CRM-041) |
| D11 | Події для угод, створених до міграції, не генеруються; delete/restore угоди і зміна стадії через restore подій не пишуть | Не в скоупі (аудит M9); restore — рідкісна адмін-дія |
| D12 | Подія видаленої угоди у стрічці контакту/компанії лишається, `deal: null` (як видалена ціль задачі) | ADR 0006 п. 7; дані того ж воркспейсу |

**NEEDS-INPUT немає.** Варіанти «лише нотатки» (M) і «нотатки + події угод» (M/L) не рівноцінні: BACKLOG CRM-040 уже
пообіцяв історію переміщень у цьому тікеті, а вартість — два CTE в наявних операторах. Дефолти, які можна змінити до
реалізації: D1 (набір подій), D6 (admin не редагує чужий текст), D11, D12.

## 2. Spec

**Ролі:** D6; роль — з БД на кожному запиті. **Помилки:** `AllExceptionsFilter`; 400 — масив рядків з префіксом поля;
403/404/409 — рядок. Повідомлення: `Activity not found`, `System activities cannot be changed`, `Insufficient role`,
`Contact/Company/Deal not found` (реюз).

### S0. Nits CRM-038
- **AC0.1** `DealsService.withRefs`: голий блок `{}` → приватний метод (`loadDeletedStagesAndPipelines` або подібний); поведінка й кількість запитів ті самі (наявні unit-тести зелені).
- **AC0.2** `moveDealSql`: зайве `f."stageFound"` у гілці знімка прибрано (переписується в S3 разом із `FOR UPDATE`; `deal-statements.spec` оновлено).

### S1. Нотатки — створення `POST /activities`
- **AC1.1** member `{ body, dealId }` → 201 `ActivityView`: `type: 'note'`, `body` (trim), `payload: null`, `authorId` = викликач, `author {userId, email}`, проекції цілей, `createdAt = updatedAt`, `deletedAt: null`.
- **AC1.2** Будь-яка комбінація 1–3 цілей; без жодної → 400 `body: must contain at least one of: contactId, companyId, dealId`.
- **AC1.3** Валідація (400, нічого не створено): `body` відсутнє / `""` / пробіли / 5001 code point / Cc-Cf (крім `\n`, `\t`, ZWJ/ZWNJ) / не рядок; id цілі не UUID; тіло порожнє/не JSON.
- **AC1.4** Ціль невідома / іншого воркспейсу (T5) / видалена → 404 у порядку Contact → Company → Deal, нічого не створено.
- **AC1.5** (T6) `type`, `payload`, `authorId`, `id`, `workspaceId`, `createdAt`, `deletedAt` у тілі ігноруються (нотатка завжди `note`, автор — викликач).

### S2. Нотатки — редагування, видалення, корзина, відновлення
- **AC2.1** Автор `PATCH { body }` → 200, `body` новий, `updatedAt` > `createdAt`; цілі не змінюються (ключі цілей у тілі ігноруються); порожнє тіло → 400 `body: Required`-подібне повідомлення поля `body`.
- **AC2.2** Не автор (member, admin, owner) PATCH → 403 `Insufficient role`, текст без змін.
- **AC2.3** DELETE → 204: автор (будь-яка роль) або admin/owner; інший member → 403; нотатка зникає зі стрічки; повтор → 404.
- **AC2.4** PATCH/DELETE системної події (навіть її актором чи owner) → 409 `System activities cannot be changed`, рядок без змін.
- **AC2.5** Невідомий / чужий / видалений / некоректний id на PATCH/DELETE → 404 `Activity not found`. Порядок: 404 → 409 → 403.
- **AC2.6** Корзина: `GET /activities?<ціль>&deleted=only` (admin+, member → 403) — видалені нотатки цілі, той самий курсор.
- **AC2.7** `POST /activities/:id/restore` (admin+) → 200, нотатка знову в стрічці з тими самими полями; не в корзині / чужа / невідома / системна → 404; member → 403.

### S3. Системні події угод
- **AC3.1** `POST /deals` → у стрічці угоди рівно одна `deal_created`: `authorId` = викликач, `payload: { stage: { id, name } }`, `contactId`/`companyId` = як у угоди; з'являється й у стрічках цього контакту/компанії. 4xx створення → жодної події.
- **AC3.2** `POST /deals/:id/move` в іншу стадію → рівно одна `deal_stage_changed`, `payload: { fromStage: {id,name}, toStage: {id,name} }`, контакт/компанія — поточні угоди. No-op (та сама стадія), 404, 409 → жодної події.
- **AC3.3** Перейменування стадії після події не змінює `payload` (знімок); PATCH контакту угоди не переносить старі події.
- **AC3.4** PATCH / DELETE / restore угоди, будь-які операції задач, контактів, компаній — подій не створюють (D1, D11).

### S4. Стрічка `GET /activities`
- **AC4.1** Рівно один з `contactId` | `companyId` | `dealId` (UUID); нуль або два+ → 400 `query: must contain exactly one of contactId, companyId, dealId`; не UUID / повтор параметра → 400.
- **AC4.2** Видалена / чужа / невідома ціль → 200 `{ items: [], nextCursor: null, limit }`; після restore цілі — знову її стрічка.
- **AC4.3** Порядок `createdAt desc, id desc`; рядки з однаковим `createdAt` — за `id desc`; нотатки і події змішані.
- **AC4.4** Пагінація ADR 0010: `limit` 1–100 (default 20, інше → 400); `nextCursor` = `null` на останній сторінці; прохід по сторінках дає кожен рядок рівно раз; нотатка, створена між запитами сторінок, не з'являється на наступних сторінках і не дублює рядки.
- **AC4.5** Некоректний `cursor` (не base64url, не JSON, зайві/відсутні ключі, `v ≠ 1`, поганий `t`/`i`, > 200 символів) → 400 `cursor: Invalid cursor`; `offset` ігнорується.
- **AC4.6** Проекція без N+1: на сторінку ≤ 4 запити (members+email, contacts, companies, deals), 0 якщо id немає; видалена ціль → `null`, id збережено; колишній член → `author: null`, `authorId` збережено.

### S5. Ізоляція (T1–T10, `activities-isolation.e2e-spec.ts`)
- **AC5.1** T1–T4, T6–T10 за скілом `tenant-isolation` для 5 маршрутів (обидві осі 404; T4: стрічка за id цілі B із селектором A → порожня сторінка; курсор, згенерований у B, у A не показує рядків B).
- **AC5.2** T5: нотатка в A з `contactId`/`companyId`/`dealId` воркспейсу B → 404 цілі, нічого не створено — також для актора-члена обох воркспейсів.

### S6. Гонки й схема
- **AC6.1** Int (`activities-concurrency.int-spec.ts`, ×N): R1 move ∥ move в різні стадії однієї угоди — події угоди за `(createdAt, id)` утворюють ланцюжок (`to[i] = from[i+1]`, `from[0]` = початкова, `to[last]` = фінальна стадія угоди), кількість подій = кількість фактичних змін; R2 move ∥ DELETE угоди — 200 + 1 подія або 404 + 0 подій; R3 PATCH нотатки ∥ DELETE — 200 або 404, ніколи 500; I-A: кожна угода, створена в тесті, має рівно одну `deal_created`.
- **AC6.2** (`schema.int-spec`) активність із ціллю іншого воркспейсу → 23503; без цілі → 23514; `note` без body / з payload, подія з body / без payload, payload > 2048 байт або не об'єкт → 23514; `pg_get_constraintdef` трьох CHECK присутні (drift їх не бачить); індекси за §4; `db:drift` зелений.
- **AC6.3** Swagger: 5 маршрутів з Zod-схемами й кодами; опис курсора («pass `nextCursor` back unchanged») і правила «рівно одна ціль».

**Разом: 30 AC.**

## 3. API-контракт

База `/v1/workspaces/:workspaceId/activities`; `:activityId` — `UuidOrNotFoundPipe('Activity not found')`; class-level
`@WorkspaceScoped()`, `@ApiTags('activities')`.

| Method | Path | Role | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| GET | `/activities` | member (`deleted=only`: admin+) | `ListActivitiesQuery` | 200 `ActivityFeed` | 400, 401, 403, 404 ws |
| POST | `/activities` | member | `CreateNoteBody` | 201 `ActivityView` | 400, 401, 404 ws/Contact/Company/Deal |
| PATCH | `/activities/:activityId` | member (author only) | `UpdateNoteBody` | 200 `ActivityView` | 400, 401, 403, 404, 409 |
| DELETE | `/activities/:activityId` | member (author) / admin+ | — | 204 | 401, 403, 404, 409 |
| POST | `/activities/:activityId/restore` | admin+ | — | 200 `ActivityView` | 401, 403, 404 |

Побічні зміни контракту: `POST /deals` і `POST /deals/:id/move` — без змін відповіді (подія — побічний запис).

### 3.1 Zod
`src/common/cursor.ts` (ADR 0010): `CursorQuery = z.object({ limit, cursor: z.string().max(200).optional() })`,
`decodeCursor` (у `.transform` з `ctx.addIssue` → 400 `cursor: Invalid cursor`), `encodeCursor(row)`,
`keysetWhere(c) = c ? { OR: [{ createdAt: { lt: c.t } }, { createdAt: c.t, id: { lt: c.i } }] } : {}`,
`cursorPageOf(item)`, `CursorPage<T>`.

`src/activities/activities.schemas.ts`:
```ts
export const ACTIVITY_TYPES = ['note', 'deal_created', 'deal_stage_changed'] as const;
// z.object strips type, payload, authorId, id, workspaceId, createdAt, deletedAt (T6).
export const CreateNoteBody = z.object({
  body: Notes, contactId: UuidField.optional(), companyId: UuidField.optional(), dealId: UuidField.optional(),
}).prefault({} as never)
  .refine((b) => b.contactId || b.companyId || b.dealId,
          { message: 'must contain at least one of: contactId, companyId, dealId', path: ['body'] });
export const UpdateNoteBody = z.object({ body: Notes }).prefault({} as never);   // targets are immutable (stripped)

export const ListActivitiesQuery = CursorQuery.extend({
  contactId: UuidField.optional(), companyId: UuidField.optional(), dealId: UuidField.optional(),
  deleted: z.enum(['exclude', 'only']).default('exclude'),
}).refine((q) => [q.contactId, q.companyId, q.dealId].filter(Boolean).length === 1,
          { message: 'must contain exactly one of contactId, companyId, dealId', path: ['query'] });

const StageRef = z.object({ id: z.uuid(), name: z.string() });
export const ActivityPayload = z.union([
  z.object({ stage: StageRef }),                               // deal_created
  z.object({ fromStage: StageRef, toStage: StageRef }),        // deal_stage_changed
]);
export const ActivityView = z.object({
  id: z.uuid(), type: z.enum(ACTIVITY_TYPES), body: z.string().nullable(), payload: ActivityPayload.nullable(),
  authorId: z.uuid().nullable(), author: z.object({ userId: z.uuid(), email: z.string() }).nullable(),
  contactId: z.uuid().nullable(), contact: ContactRef.nullable(),
  companyId: z.uuid().nullable(), company: CompanyRef.nullable(),
  dealId: z.uuid().nullable(), deal: z.object({ id: z.uuid(), title: z.string() }).nullable(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable(),
});
export const ActivityFeed = cursorPageOf(ActivityView);
```
Повтор параметра (`?dealId=a&dealId=b`) → 400 — як у наявних списках (масив не проходить `UuidField`). `DealRef`
(`{ id, title }`) — винести з `tasks.schemas.ts` у `deals.schemas.ts`, якщо він там інлайн.

## 4. Модель даних і міграція `add_activities`

| Поле | Колонка | Тип | Null | Примітка |
| --- | --- | --- | --- | --- |
| `id` | `id` | `uuid` | ні | `gen_random_uuid()` |
| `workspaceId` | `workspace_id` | `uuid` | ні | FK → workspaces CASCADE |
| `type` | `type` | enum `activity_type` (`note`, `deal_created`, `deal_stage_changed`) | ні | |
| `body` | `body` | `text` | так | лише `note` |
| `payload` | `payload` | `jsonb` | так | лише події |
| `authorId` | `author_id` | `uuid` | так | FK → users(id) ON DELETE SET NULL |
| `contactId` / `companyId` / `dealId` | `contact_id` / `company_id` / `deal_id` | `uuid` | так | складені FK NO ACTION, MATCH SIMPLE |
| `createdAt` / `updatedAt` | … | `timestamptz(3)` | ні | default `now()`; `@updatedAt` |
| `deletedAt` | `deleted_at` | `timestamptz(3)` | так | NULL = active |

```prisma
model Activity {
  // …поля за таблицею; Json? для payload
  author  User?    @relation(fields: [authorId], references: [id], onDelete: SetNull, onUpdate: NoAction)
  contact Contact? @relation(fields: [workspaceId, contactId], references: [workspaceId, id], onDelete: NoAction, onUpdate: NoAction)
  company Company? @relation(fields: [workspaceId, companyId], references: [workspaceId, id], onDelete: NoAction, onUpdate: NoAction)
  deal    Deal?    @relation(fields: [workspaceId, dealId],    references: [workspaceId, id], onDelete: NoAction, onUpdate: NoAction)
  // Feed indexes (ADR 0010): scanned backwards for created_at DESC, id DESC; also the referencing side of the FKs.
  @@index([workspaceId, contactId, createdAt, id])
  @@index([workspaceId, companyId, createdAt, id])
  @@index([workspaceId, dealId, createdAt, id])
  @@map("activities")
}
```
- Зворотні поля: `Workspace/User/Contact/Company/Deal.activities` (relation-читання не використовуються). Цілі вже мають
  `@@unique([workspaceId, id])`. Індекс на `author_id` не потрібен (користувачі не видаляються; SET NULL — страховка).
- **Вручну в міграції** (`migrate dev --create-only`, далі дописати; коментар у схемі над моделлю — drift їх не бачить):
  ```sql
  ALTER TABLE activities
    ADD CONSTRAINT activities_target_check CHECK (num_nonnulls(contact_id, company_id, deal_id) >= 1),
    ADD CONSTRAINT activities_kind_check CHECK ((type = 'note') = (body IS NOT NULL AND payload IS NULL)
                                                AND (type = 'note' OR (body IS NULL AND payload IS NOT NULL))),
    ADD CONSTRAINT activities_payload_check CHECK (payload IS NULL OR (jsonb_typeof(payload) = 'object'
                                                   AND octet_length(payload::text) <= 2048));
  ```
  Backfill немає (D11).

## 5. Сервіси

### 5.1 `src/activities/` (Controller → Service → Prisma, без raw SQL і транзакцій)

| Метод | Реалізація |
| --- | --- |
| `feed(ctx, q)` | 403 для `only`/member до БД; `where = { ...scoped(ws, state), <target>Id: id, <target>: { is: scoped(ws) }, ...keysetWhere(q.cursor) }`; `findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1, select })`; зріз, `nextCursor` з останнього; `withRefs` |
| `createNote(ctx, userId, b)` | `checkRefs` (паралельно `findFirst scoped` присутніх цілей; 404 у порядку AC1.4) → `activity.create({ data: { workspaceId, type: 'note', body, authorId: userId, …targets }, select })` (ADR 0007 п. 2) |
| `updateNote(ctx, userId, id, b)` | `updateManyAndReturn({ where: { ...scoped(ws), id, type: 'note', authorId: userId }, data: { body } })`; `[]` → `explain(ctx, id)` |
| `removeNote(ctx, userId, id)` | `updateMany({ where: { ...scoped(ws), id, type: 'note', ...(admin+ ? {} : { authorId: userId }) }, data: { deletedAt } })`; `0` → `explain` |
| `restore(ctx, id)` | `updateManyAndReturn({ where: { ...scoped(ws, 'deleted'), id, type: 'note' }, data: { deletedAt: null } })`; `[]` → 404 |
| `explain` (лише шлях помилки) | `findFirst({ ...scoped(ws), id }, select { type, authorId })`: немає → 404; не `note` → 409; інакше → 403 |

- Один умовний оператор на запис (ADR 0006 п. 3): гонка edit ∥ delete дає 200 або 404 (`explain` бачить уже видалений → 404).
- `withRefs` — як у задач: один `Promise.all` з `membership.findMany({ workspaceId, userId: { in } , select: { userId, user: { select: { email } } } })` і `contact/company/deal.findMany(scoped, id in)`; порожній набір — без запиту. Якщо код ідентичний задачам — винести завантаження contact/company/deal-рефів у `src/common/target-refs.ts` і використати в обох (без зміни поведінки задач).
- `userId` — з `@CurrentAuth()` у контролері.

### 5.2 Зміни в `src/deals/`
- `DealsService.create/move(ctx, actorId, …)`; контролер передає `auth.userId`.
- `createDealSql(ws, b, now, actorId)`: `st` додає `name`; новий CTE
  `ev AS (INSERT INTO activities (workspace_id, type, payload, author_id, deal_id, contact_id, company_id, created_at, updated_at)
  SELECT ${ws}, 'deal_created', jsonb_build_object('stage', jsonb_build_object('id', st.id, 'name', st.name)), ${actorId},
  ins.id, ins."contactId", ins."companyId", clock_timestamp(), clock_timestamp() FROM ins, st)`. Postgres виконує всі
  data-modifying CTE, навіть якщо фінальний SELECT їх не читає; FK `deal_id` перевіряється наприкінці оператора (рядок
  `ins` уже є) — підтвердити першим int-тестом.
- `moveDealSql(ws, dealId, stageId, now, actorId)`: `d` — `… FOR UPDATE` (spike 1); `upd` — `UPDATE deals … FROM st, facts f, d`
  з `RETURNING …, d."stageId" AS "fromStageId"`; `ev AS (INSERT … SELECT 'deal_stage_changed',
  jsonb_build_object('fromStage', (SELECT jsonb_build_object('id', id, 'name', name) FROM stages WHERE workspace_id = ws AND id = upd."fromStageId"),
  'toStage', jsonb_build_object('id', st.id, 'name', st.name)), … upd.id, upd."contactId", upd."companyId", clock_timestamp() … FROM upd, st)`
  (стадія «до» — будь-якого стану: її могли видалити). `DEAL_RETURNING` для `upd` не повертає `fromStageId` назовні —
  вибрати `row_to_json` лише з колонок угоди (окремий `RETURNING` список або `- 'fromStageId'` у `jsonb`).
  З `FOR UPDATE` гілка `deal = NULL` у move більше не виникає (d свіжий) — сервісне перечитування лишити як захист,
  коментар оновити; гілку знімка спростити (AC0.2).
- `restoreDealSql`, `update`, `remove` — без змін (D11).
- Порядок блокувань: advisory shared → row lock угоди. Інші записи угоди (PATCH/DELETE) беруть лише row lock, видалення
  стадії — лише advisory exclusive і не блокує рядки угод ⇒ нового циклу очікування немає (R1/R2 це підтверджують).

## 6. Ізоляція
Усі Prisma-виклики активностей і цілей — `scoped()` (`expectScopedCalls`), членство — `{ workspaceId: ws, … }`;
складені FK — інваріант БД для трьох цілей (навіть raw CTE угод не може записати подію з чужим контактом: FK
`(workspace_id, contact_id)`); у raw SQL `workspace_id = ${ws}` у кожній таблиці (вже правило `deal-statements.ts`).
Курсор — лише позиція (ADR 0010 п. 7). Email автора — лише поточних членів.

## 7. План для одного виконавця (`backend-developer`)
1. **S0** (AC0.1–0.2): `withRefs` угод → метод; прибрати `f."stageFound"`. Запустити `deals.service.spec`, `deal-statements.spec`.
2. **Міграція** `add_activities` (§4) + ручні CHECK + коментар у схемі; `schema.int-spec` (AC6.2); `db:drift`.
   Перевірити, що `test/support/prisma-schema-relations.ts` / `expectScopedCalls` / `prisma-fake` знають `Activity`.
3. **Код** (TDD): `src/common/cursor.ts` (+spec); `src/activities/*` (schemas, constants, service, controller, module;
   `app.module`); зміни deals (§5.2) + `deal-statements.spec`.
4. **Тести:** unit — `cursor.spec`, `activities.schemas.spec` (AC1.3, 4.1, 4.5), `activities.service.spec`
   (`guardedPrisma`: where стрічки й keyset, `take = limit+1`, `nextCursor`, `explain` 404/409/403, ≤ 4 запити);
   e2e — `activities.e2e-spec` (S1–S4, події через `POST /deals`/`move`), `activities-isolation.e2e-spec` (S5); int —
   `activities-concurrency.int-spec` (R1–R3, I-A). Хелпер `test/support/activities.ts` + `snapshotActivities`.
   Оновити наявні e2e/int угод лише там, де вони рахують рядки чи перевіряють SQL.
5. **Один раз перед handoff:** build, typecheck, lint, test, test:e2e, db:drift.

## 8. Матриця AC ↔ тести

| AC | Unit | E2E | Int |
| --- | --- | --- | --- |
| 0.1, 0.2 | `deals.service.spec`, `deal-statements.spec` | — | `deals-concurrency` (наявні) |
| 1.1, 1.2, 1.5 | `activities.schemas.spec` (1.2) | `activities.e2e` | — |
| 1.3 | `activities.schemas.spec` | `activities.e2e` (1 кейс/поле) | — |
| 1.4 | `activities.service.spec` (порядок) | `activities.e2e` | — |
| 2.1–2.5 | `activities.service.spec` (`explain`) | `activities.e2e` | — |
| 2.6, 2.7 | — | `activities.e2e` | — |
| 3.1–3.4 | `deal-statements.spec` (SQL містить `ev`, `FOR UPDATE`) | `activities.e2e` | `activities-concurrency` (I-A) |
| 4.1, 4.5 | `activities.schemas.spec`, `cursor.spec` | `activities.e2e` (по 1 кейсу) | — |
| 4.2, 4.3, 4.4 | `activities.service.spec` (where, orderBy, take) | `activities.e2e` (прохід ≥ 3 сторінок, вставка між сторінками, однаковий `createdAt` через фікстуру) | — |
| 4.6 | `activities.service.spec` (кількість запитів) | `activities.e2e` (видалена ціль, колишній член) | — |
| 5.1, 5.2 | — | `activities-isolation.e2e` | — |
| 6.1 | — | — | `activities-concurrency` |
| 6.2 | — | — | `schema.int` |
| 6.3 | — | `activities.e2e` (Swagger JSON) | — |

## 9. Ризики
- **Prisma `lt` на `@db.Uuid`** у keyset `where` — очікується `id < $1::uuid`; якщо Prisma порівнює інакше або план
  не бере індекс — замінити `findMany` стрічки на `$queryRaw` з `(created_at, id) < ($t, $i)` (перевірити першим у кроці 3, `EXPLAIN` на 10k рядків).
- **INSERT події в CTE поряд з INSERT угоди** — FK на `deals` у тому самому операторі: очікувано ок (RI-тригери в кінці
  оператора); перевірити першим int-тестом AC3.1.
- **`FOR UPDATE` у move** змінює блокування: довше чекання при паралельних PATCH тієї ж угоди; дедлоку немає (§5.2) — R1/R2.
- **CHECK-и й `payload` drift не бачить** — захищено `schema.int-spec` (AC6.2); майбутні міграції мусять їх зберегти.
- **Пропуск рядка при пізньому коміті** зі старішим `created_at` (ADR 0010 п. 8) — прийнято; тести не покладаються на
  порядок комітів між різними угодами.
- **Скоуп M/L:** якщо обсяг завеликий, S3 (події угод) — найлегше відокремлюваний шматок; рішення оркестратора, не
  перепроектування.

## 10. Питання до користувача
NEEDS-INPUT немає (див. §1). Платних сервісів, видалення даних, нових залежностей немає.
