# CRM-032: Керування членами воркспейсу (зріз 2 з 2) — Design

- **Автор:** @solution-architect, 2026-12-13
- **Розмір:** M (+ security review: ролі/доступ). Окремих `brief.md`/`spec.md` немає — розділи «Brief» і «Acceptance criteria» нижче (ORCHESTRATION §2, §4 DoR для M).
- **Вхід:** `docs/team/BACKLOG.md` (CRM-032, нотатка security review PR #8 minor #5), `docs/work/CRM-006-workspaces/{brief,spec,design,handoff,security-review}.md`, ADR 0001, 0003, 0004, `apps/api/src/workspaces/*`, `src/common/{advisory-locks,uuid}.ts`, `test/support/{tenancy,workspace-routes}.ts`, `prisma/schema.prisma`.
- **ADR:** [`docs/adr/0005-list-pagination-offset-envelope.md`](../../adr/0005-list-pagination-offset-envelope.md) — **accepted** (перша пагінація в проєкті).
- **Міграції немає** (§5) → етап @database-engineer — **skipped**. Наступний етап: **@backend-developer**.

### Spike-и (2026-12-13, PostgreSQL 16.15, scratch-БД `crm_spike_032`, видалена після)

| # | Що перевіряли | Результат |
| --- | --- | --- |
| S1 | Два owner-и (O1, O2) одночасно видаляють один одного **одним** умовним `DELETE … WHERE (role <> 'owner' OR owners > 1)` без lock-а (READ COMMITTED, tx1 тримає транзакцію 1 с) | обидва `deleted = 1` → **0 owner-ів**: рядки різні, row-lock-и не перетинаються, снапшот кожного бачить 2 owner-и. Умовний SQL сам по собі інваріант **не тримає** |
| S2 | Те саме з `pg_advisory_xact_lock(6032, hashtext(W))` першим оператором, далі той самий CTE окремим оператором | tx2 чекає, отримує свіжий снапшот: `caller_role = NULL` (O1 уже видалений) → `deleted = 0`; **1 owner** лишився |
| S3 | DELETE-CTE з діагностикою (`caller_role`, `target_role`, `owners`, `deleted`) на кейсах: member видаляє owner-а / неіснуючого / себе; owner виходить; останній owner виходить; видалений caller діє | `member|owner|2|0`, `member||2|0`, `member|member|2|1`, `owner|owner|2|1`, `owner|owner|1|0`, `|owner|1|0` — достатньо, щоб без другого запиту розрізнити 204/403/404/409 |
| S4 | PATCH-CTE (зміна ролі з перевіркою «≥ 1 owner» і ліміту owned для цільового): promote/demote/self-demote/останній owner/no-op owner→owner на межі ліміту | усі гілки дають очікуване `updated` і `RETURNING` з join на `users.email`; no-op на межі ліміту проходить (`t.role = 'owner'`) |
| S5 | Підвищення одного користувача T до owner **у двох різних воркспейсах** одночасно, T уже має `limit − 1` (ліміт 2): (а) лише workspace-lock; (б) workspace-lock → lock ліміту `(6006, hashtext(T))` | (а) T має **3** owned — ліміт протікає (різні workspace-lock-и); (б) рівно **2**, друга транзакція `owned = 2, updated = 0` |

## Brief

**Проблема.** Після CRM-006 ролі owner/admin/member існують і перевіряються guard-ом, але змінити їх через API неможливо: не можна побачити, хто в воркспейсі, змінити роль, прибрати людину чи вийти самому. Інваріант «у воркспейсу завжди ≥ 1 owner» зараз тримається лише тим, що немає операцій, які прибирають owner-а (CRM-006 BR16).

**Цінність.** Ролі стають керованими (roadmap M6 «owner/admin/member authorization» закривається разом із цим тікетом); формально вводиться інваріант «≥ 1 owner», стійкий до гонок; закривається security review PR #8 minor #5 (підвищення до owner — під тим самим advisory lock ліміту `MAX_OWNED_WORKSPACES`).

**Скоуп.**
1. Список членів воркспейсу (будь-який член) з пагінацією.
2. Зміна ролі члена (лише owner), включно з підвищенням до owner (ліміт owned) і самопониженням owner-а.
3. Видалення члена (owner — будь-кого; admin — лише `member`).
4. Вихід із воркспейсу (будь-який член), крім останнього owner-а.
5. Інваріант «≥ 1 owner» під гонкою; без interactive-транзакцій.

**Out of scope.** Запрошення і додавання за email (CRM-033: оракул існування акаунтів, ADR 0003); передача ownership як окрема операція і видалення воркспейсу (CRM-034); перегляд одного члена (`GET …/members/:userId` — немає AC, список достатній); аудит-журнал; rate limit на запис (CRM-035); примусове завершення сесій видаленого члена (сесії — рівня користувача, див. §4.4); фронтенд.

**Ролі після цього тікета.** До CRM-033 додати члена можна лише напряму в БД (тести/фікстура), тож на практиці операції стосуються членств, створених фікстурою.

## Acceptance criteria

Позначення: W — воркспейс, де викликач член; фікстура `createTenantFixture` (A: ownerA, adminA, memberA, multi=owner; B: ownerB, multi=member). `Member` = `{ userId, email, role, joinedAt }`. Помилки — формат `AllExceptionsFilter`. Перевірки йдуть у порядку 401 → 404 (воркспейс, guard) → 403 (`@MinRole`, guard) → 404 (невалідний `:userId`, pipe) → 400 (тіло/query) → 404/403/409 (сервіс, під lock-ом).

### Story 1 — список членів
- **AC1.1** Given член W (будь-яка роль) When `GET /v1/workspaces/W/members` Then 200 `{ items: Member[], total, limit, offset }`; для A: 4 елементи (ownerA, adminA, memberA, multi), впорядковані за `joinedAt` ↑, далі id членства; `total = 4`, `limit = 20`, `offset = 0`.
- **AC1.2** Given W When `?limit=2&offset=1` Then рівно 2 елементи, другий і третій за порядком AC1.1, `total` повний. `offset` за межею → `items: []`, той самий `total`.
- **AC1.3** Given W When `limit` ∈ {0, 101, -1, 1.5, abc} або `offset` ∈ {-1, 1000001, abc} Then 400 з полем у `message`. Невідомі ключі query (`workspaceId`, `role`, `page`) ігноруються.
- **AC1.4** Then елемент містить рівно `userId`, `email`, `role`, `joinedAt` (ISO 8601 UTC) — без `passwordHash`, id членства, `workspaceId`, `updatedAt`, даних сесій.
- **AC1.5** (ізоляція) список A не містить ownerB; `multi` у списку A має `owner`, у списку B — `member`.

### Story 2 — зміна ролі (`PATCH …/members/:userId`, лише owner)
- **AC2.1** Given ownerA When `PATCH /members/<memberA> { role: 'admin' }` Then 200 `Member` з новою роллю; наступний запит memberA `PATCH /v1/workspaces/A { name }` → 200 (роль діє з наступного запиту).
- **AC2.2** Given ownerA When підвищує adminA до `owner` Then 200; owner-ів у A стало 3.
- **AC2.3** Given ownerA і multi — owner-и A When ownerA понижує multi до `member` Then 200.
- **AC2.4** Given у A ≥ 2 owner-и When ownerA понижує сам себе (`:userId = me` або власний uuid) до `admin` Then 200; наступний `PATCH …/members/<x>` від ownerA → 403.
- **AC2.5** Given W з єдиним owner-ом O When O понижує себе Then **409** `A workspace must have at least one owner`; рядок без змін.
- **AC2.6** Given `MAX_OWNED_WORKSPACES = 3` (тестова конфігурація) і цільовий користувач уже owner у 3 воркспейсах When owner W підвищує його до owner Then **409** `The user already owns the maximum number of workspaces (3)`; без змін. На `limit − 1` → 200.
- **AC2.7** Given ціль уже має цю роль (у т.ч. `owner → owner` на межі ліміту) Then 200 (ідемпотентно).
- **AC2.8** Given adminA або memberA When `PATCH` будь-кого (включно із собою) Then **403** `Insufficient role` (навіть із невалідним тілом); рядки без змін.
- **AC2.9** Given ownerA When тіло без `role`, `role: 'OWNER' | 'guest' | null | 1`, порожнє/не-JSON Then 400; зайві ключі (`workspaceId`, `userId`) ігноруються.
- **AC2.10** Given ownerA When `:userId` — неіснуючий uuid, uuid користувача, що не член A (ownerB, outsider), або невалідний (`MALFORMED_IDS`, `ME`) Then **404** `Member not found`, однаковий для всіх.
- **AC2.11** (гонка, int) Given W з двома owner-ами O1, O2 When одночасно O1 понижує O2, а O2 понижує O1 (повтор ≥ 10 разів) Then рівно одна операція 200, друга 403/404/409; у W завжди ≥ 1 owner.
- **AC2.12** (гонка ліміту, int) Given T має `limit − 1` owned When одночасно: підвищення T до owner у W1, у W2 і `create()` воркспейсу від T Then рівно одна операція успішна, T має рівно `limit` owned; deadlock-ів (`40P01`) немає.

### Story 3 — видалення члена (`DELETE …/members/:userId`)
- **AC3.1** Given ownerA When видаляє memberA / adminA / multi (owner, бо ≥ 2 owner-и) Then 204 без тіла; членства немає; наступний запит видаленого до A → 404 `Workspace not found`; його сесія і інші воркспейси працюють (`GET /v1/workspaces` → 200 без A; `/v1/auth/me` без A).
- **AC3.2** Given adminA When видаляє memberA Then 204.
- **AC3.3** Given adminA When видаляє ownerA / multi / іншого admin Then 403; Given memberA When видаляє будь-кого іншого Then 403; рядки без змін.
- **AC3.4** Given ownerA When `:userId` неіснуючий / не-член A / невалідний Then 404 `Member not found`; повторний DELETE уже видаленого → 404 (не 204).

### Story 4 — вихід (`DELETE …/members/me` або власний uuid)
- **AC4.1** Given memberA / adminA When `DELETE /v1/workspaces/A/members/me` Then 204; наступний запит до A → 404; A зникає з `GET /v1/workspaces` і `me.workspaces`.
- **AC4.2** Given ownerA при ≥ 2 owner-ах When виходить Then 204.
- **AC4.3** Given єдиний owner When виходить (`me` або власний uuid) Then **409** `A workspace must have at least one owner`; членство є. Застосовується і до персонального воркспейсу.
- **AC4.4** (гонка, int) Given два owner-и When обидва виходять одночасно Then одна 204, друга 409; 1 owner лишився. Те саме для «O1 виходить ∥ O2 понижує себе» і «O1 видаляє O2 ∥ O2 видаляє O1».
- **AC4.5** (int) Given викликач видалений іншою транзакцією між guard-ом і операцією When його операція виконується під lock-ом Then 404 `Workspace not found`, змін немає.

### Story 5 — ізоляція і маршрути
- **AC5.1** T1–T10 (§7.2) для ресурсу `members`.
- **AC5.2** Сторож `test/workspace-routes.e2e-spec.ts` бачить `GET|PATCH|DELETE` під `/v1/workspaces/:workspaceId/members…` і всі вони дають не-членові 404 (без змін у самому сторожі, лише розширити перелік очікуваних маршрутів).
- **AC5.3** Swagger `/docs-json` містить три операції з відповідями 200/204, 400, 401, 403, 404, 409.

## 1. Огляд

Без нового Nest-модуля: членства — частина агрегату воркспейсу, все в `WorkspacesModule`.

```text
AccessTokenGuard (global)                  → 401
 └─ WorkspaceMembershipGuard (@WorkspaceScoped, клас)  → 404 Workspace not found / 403 (@MinRole('owner') на PATCH)
     └─ MemberIdPipe (@Param('userId'))     → 404 Member not found (не uuid і не 'me'), до БД
         └─ StandardSchemaValidationPipe     → 400 (body / query)
             └─ MembersController → MembersService → Prisma ($transaction batch: lock(и) + CTE)
                                                └─ decide*(facts) → 204/200 | 404 | 403 | 409
```

| Файл (`apps/api/src/`) | Що |
| --- | --- |
| `common/advisory-locks.ts` | `ADVISORY_LOCK_NS = { ownedWorkspaces: 6006, workspaceMembers: 6032 }` + коментар про **порядок lock-ів** (§4.3) |
| `common/uuid-or-not-found.pipe.ts` | `UuidOrNotFoundPipe(message, aliases = [])`: `isUuidShaped` → `toLowerCase()`; значення з `aliases` (точний збіг) — як є; інакше `NotFoundException(message)`. Перевикористовується CRM-007 («UUID або 404», tenant-isolation п. 5) |
| `common/pagination.ts` | `PaginationQuery` (Zod, ADR 0005), тип `Page<T>` |
| `workspaces/members.schemas.ts` | `ListMembersQuery`, `UpdateMemberBody`, `MemberView`, `MemberList` (§2.3) |
| `workspaces/member-rules.ts` | Чисті функції: `canRemove(callerRole, targetRole, self)`, `decideRemove(facts, self)`, `decideUpdate(facts, limit)` → результат або виняток (§4.2). Unit-тести повні |
| `workspaces/members.service.ts` | `list`, `updateRole`, `remove` (§3) |
| `workspaces/members.controller.ts` | `@Controller('workspaces/:workspaceId/members')` + `@WorkspaceScoped()` |
| `workspaces/workspaces.module.ts` | + `MembersController`, `MembersService` |
| `workspaces/workspaces.service.ts` | Без змін поведінки; опційно `create` бере lock через спільний хелпер `ownedWorkspacesLock(prisma, userId)` |

**Нових залежностей немає.**

## 2. API-контракт

Усі маршрути: cookie `access_token`, `Cache-Control: no-store`, CSRF (`enableCsrfProtection`) на PATCH/DELETE, помилки `{ statusCode, error, message, path, timestamp }`.

### 2.1 Ендпойнти

| Метод | Шлях | Роль | Запит | Відповідь | Помилки |
| --- | --- | --- | --- | --- | --- |
| GET | `/v1/workspaces/:workspaceId/members` | member+ | query `ListMembersQuery` | 200 `MemberList` | 400, 401, 404 |
| PATCH | `/v1/workspaces/:workspaceId/members/:userId` | **owner** (`@MinRole('owner')`) | `UpdateMemberBody` | 200 `MemberView` | 400, 401, 403, 404, 409 |
| DELETE | `/v1/workspaces/:workspaceId/members/:userId` | member+ (права за ціллю — у сервісі, §4.1) | — | 204 | 401, 403, 404, 409 |

`:userId` — uuid користувача (не id членства: клієнт знає `userId` зі списку і з `/v1/auth/me`) **або літерал `me`** = поточний користувач.

**Вихід = `DELETE …/members/me`** (те саме, що `DELETE …/members/<свій uuid>`). Чому не окремий маршрут (`POST …/leave` чи окремий `DELETE …/members/me`): в Express `members/me` і `members/:userId` — конкуруючі шляхи, результат залежить від порядку реєстрації; один handler з аліасом прибирає неоднозначність і дає одне правило: «ціль = я» ⇒ правила виходу, незалежно від того, як клієнт її назвав. Аліас `me` дозволений і в PATCH (самопониження owner-а).

Повідомлення помилок сервісу:

| Код | `message` | Коли |
| --- | --- | --- |
| 404 | `Workspace not found` | guard; або викликач перестав бути членом до моменту операції (під lock-ом) |
| 404 | `Member not found` | `:userId` не uuid/`me`; користувач не член цього W (неіснуючий і чужий — **однаково**) |
| 403 | `Insufficient role` | guard (`@MinRole`), або сервіс: роль викликача недостатня для цілі (§4.1) |
| 409 | `A workspace must have at least one owner` | операція прибрала б останнього owner-а |
| 409 | `The user already owns the maximum number of workspaces (${limit})` | підвищення до owner понад `MAX_OWNED_WORKSPACES` |

### 2.2 Приклади

```http
GET /v1/workspaces/7c0e…/members?limit=2&offset=0
200 { "items": [
  { "userId": "1f2a…", "email": "owner@acme.test", "role": "owner", "joinedAt": "2026-12-13T10:00:00.000Z" },
  { "userId": "9b31…", "email": "ann@acme.test",   "role": "admin", "joinedAt": "2026-12-13T10:05:00.000Z" } ],
  "total": 4, "limit": 2, "offset": 0 }

PATCH /v1/workspaces/7c0e…/members/9b31…   { "role": "member" }
200 { "userId": "9b31…", "email": "ann@acme.test", "role": "member", "joinedAt": "2026-12-13T10:05:00.000Z" }

DELETE /v1/workspaces/7c0e…/members/me     → 204
DELETE /v1/workspaces/7c0e…/members/me     (єдиний owner)
409 { "statusCode": 409, "error": "CONFLICT", "message": "A workspace must have at least one owner", "path": "…", "timestamp": "…" }
```

### 2.3 Zod-схеми

```ts
// src/common/pagination.ts (ADR 0005)
export const PaginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type PaginationQuery = z.infer<typeof PaginationQuery>;

// src/workspaces/members.schemas.ts
export const MemberRole = z.enum(['owner', 'admin', 'member']);
export const ListMembersQuery = PaginationQuery;                  // z.object → невідомі ключі відкидаються
export const UpdateMemberBody = z.object({ role: MemberRole }).prefault({} as never); // як CreateWorkspaceBody
export const MemberView = z.object({ userId: z.uuid(), email: z.string(), role: MemberRole, joinedAt: z.iso.datetime() });
export const MemberList = z.object({ items: z.array(MemberView), total: z.number().int(), limit: z.number().int(), offset: z.number().int() });
```

Нотатки: `z.coerce.number()` на `''` дає 0 → для `limit` це 400 (min 1), для `offset` — 0; прийнятно. `?limit=1&limit=2` (масив) → NaN → 400. Перевірити, що `@Query({ schema })` у Nest 12 віддає весь об'єкт query в схему (перше використання в проєкті).

### 2.4 Контролер (скелет)

```ts
@ApiTags('workspace members')
@Controller('workspaces/:workspaceId/members')
@WorkspaceScoped()
export class MembersController {
  @Get()             list(@CurrentWorkspace() ws, @Query({ schema: ListMembersQuery }) q)
  @Patch(':userId') @MinRole('owner')
  update(@CurrentWorkspace() ws, @CurrentAuth() auth,
         @Param('userId', new UuidOrNotFoundPipe('Member not found', ['me'])) userId: string,   // ПЕРЕД @Body:
         @Body({ schema: UpdateMemberBody }) body)                                                 // малформований id → 404, не 400
  @Delete(':userId') @HttpCode(204)
  remove(@CurrentWorkspace() ws, @CurrentAuth() auth, @Param('userId', new UuidOrNotFoundPipe('Member not found', ['me'])) userId: string)
}
```
Swagger: `@ApiParam({ name: 'userId', description: 'User id (uuid) or "me"' })`, `@ApiOkResponse/@ApiNoContentResponse/@ApiConflictResponse/@ApiForbiddenResponse/@ApiBadRequestResponse/@ApiPayloadTooLargeResponse`. Контролер **не** виключається зі Swagger (сторож).

## 3. Сервіс — `MembersService`

```ts
list(ctx: WorkspaceContext, page: PaginationQuery): Promise<MemberList>
updateRole(ctx: WorkspaceContext, callerId: string, target: string /* uuid | 'me' */, role: WorkspaceRole): Promise<MemberView>
remove(ctx: WorkspaceContext, callerId: string, target: string /* uuid | 'me' */): Promise<void>
```
`callerId` — з `@CurrentAuth()`; `targetId = target === 'me' ? callerId : target` (pipe уже привів uuid до нижнього регістру).

### 3.1 `list`
```ts
const where = { workspaceId: ctx.workspaceId };
const [rows, total] = await Promise.all([
  prisma.membership.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: offset, take: limit,
    select: { userId: true, role: true, createdAt: true, user: { select: { email: true } } } }),
  prisma.membership.count({ where }),
]);
return { items: rows.map(r => ({ userId: r.userId, email: r.user.email, role: r.role, joinedAt: r.createdAt.toISOString() })), total, limit, offset };
```
Дві незалежні операції читання (не транзакція) — `total` може розійтися з `items` на одну одночасну зміну; прийнятно (ADR 0005).

### 3.2 Мутації — batch-транзакція «lock(и) → один CTE з фактами»

Той самий підхід, що `WorkspacesService.create` (CRM-006 §5.2, spike S1–S3): **без interactive `$transaction`**, оператори в batch, явний `ReadCommitted`, CTE — окремим оператором **після** lock-ів (свіжий снапшот). Рішення «змінювати чи ні» приймає сам SQL (атомарно під lock-ом), а CTE повертає факти до зміни, з яких TS-функція `decide*` вибирає відповідь без другого запиту.

```ts
// remove
const [, rows] = await prisma.$transaction([
  workspaceMembersLock(prisma, ctx.workspaceId),            // SELECT pg_advisory_xact_lock(6032, hashtext(${ws}::uuid::text))
  prisma.$queryRaw<RemoveFacts[]>`
    WITH caller AS (SELECT role FROM memberships WHERE workspace_id = ${ws}::uuid AND user_id = ${callerId}::uuid),
         target AS (SELECT id, role FROM memberships WHERE workspace_id = ${ws}::uuid AND user_id = ${targetId}::uuid),
         owners AS (SELECT count(*)::int AS n FROM memberships WHERE workspace_id = ${ws}::uuid AND role = 'owner'),
         del AS (
           DELETE FROM memberships m USING target t, caller c, owners o
           WHERE m.id = t.id
             AND (${targetId}::uuid = ${callerId}::uuid OR c.role = 'owner' OR (c.role = 'admin' AND t.role = 'member'))
             AND (t.role <> 'owner' OR o.n > 1)
           RETURNING m.id)
    SELECT (SELECT role FROM caller)::text AS "callerRole", (SELECT role FROM target)::text AS "targetRole",
           (SELECT n FROM owners) AS owners, (SELECT count(*)::int FROM del) AS changed`,
], { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
decideRemove(rows[0], targetId === callerId);              // changed = 1 → void; інакше кидає 404/403/409
```

```ts
// updateRole
const limit = config.get('MAX_OWNED_WORKSPACES', { infer: true });       // на кожен виклик (як create)
const statements = [
  workspaceMembersLock(prisma, ws),                                      // 1-й: lock воркспейсу
  ...(role === 'owner' ? [ownedWorkspacesLock(prisma, targetId)] : []),  // 2-й: lock ліміту цільового (security #5)
  prisma.$queryRaw<UpdateFacts[]>`
    WITH caller AS (…як вище…), target AS (…), owners AS (…),
         owned  AS (SELECT count(*)::int AS n FROM memberships WHERE user_id = ${targetId}::uuid AND role = 'owner'),
         upd AS (
           UPDATE memberships m SET role = ${role}::membership_role, updated_at = now()
           FROM target t, caller c, owners o, owned u
           WHERE m.id = t.id
             AND c.role = 'owner'
             AND (t.role <> 'owner' OR ${role}::text = 'owner' OR o.n > 1)
             AND (${role}::text <> 'owner' OR t.role = 'owner' OR u.n < ${limit}::int)
           RETURNING m.user_id, m.role, m.created_at)
    SELECT (SELECT role FROM caller)::text AS "callerRole", (SELECT role FROM target)::text AS "targetRole",
           (SELECT n FROM owners) AS owners, (SELECT n FROM owned) AS owned, (SELECT count(*)::int FROM upd) AS changed,
           upd.user_id AS "userId", usr.email, upd.role::text AS role, upd.created_at AS "joinedAt"
    FROM (SELECT 1) one LEFT JOIN upd ON true LEFT JOIN users usr ON usr.id = upd.user_id`,
];
const results = await prisma.$transaction(statements, { isolationLevel: ReadCommitted });
return decideUpdate(results.at(-1)[0], limit, role);             // changed = 1 → MemberView; інакше кидає
```

Нотатки для реалізації:
- **Ключ lock-а — канонічний uuid:** `hashtext(${id}::uuid::text)`, а не `hashtext(${id})`. Інакше `9B31…` і `9b31…` дадуть **різні** ключі й ліміт протече (pipe приводить до нижнього регістру, але каст у SQL — пояс безпеки). Той самий вираз у `create` (там `userId` з БД, уже lowercase; привести до спільного хелпера).
- Усі значення — bind-параметри tagged template; явні касти `::uuid`, `::text`, `::int`, `::membership_role` (інакше PG може не вивести тип параметра в `${role} = 'owner'`). `count(*)::int` — щоб Prisma не повертав `BigInt`.
- `updated_at = now()` явно: `@updatedAt` Prisma на raw SQL не діє.
- `owner → owner` (no-op) проходить `UPDATE` (оновлює `updated_at`) — ідемпотентна відповідь 200, ліміт не перевіряється (`t.role = 'owner'`), spike S4.
- Помилка БД / timeout → 500, транзакція відкочена (як у CRM-006).

### 3.3 Чому так (альтернативи)

| Варіант | «≥ 1 owner» під гонкою | Ліміт owned | CRM-027 | Вердикт |
| --- | --- | --- | --- | --- |
| Interactive `$transaction(async tx => …)` | ✅ | ✅ | ❌ код застосунку між операторами | відхилено (правило D4 CRM-023) |
| Один умовний `UPDATE/DELETE … WHERE owners > 1` без lock-а | ❌ **S1: 0 owner-ів** | ❌ | ✅ | відхилено |
| `SELECT … FROM workspaces WHERE id = W FOR UPDATE` першим оператором замість advisory lock | ✅ | потрібен все одно lock на користувача | ✅ | рівноцінно за коректністю; відхилено: блокує `rename` того ж W і плутає «рядок тенанта» з «серіалізацією членств»; advisory lock — уже прийнятий у проєкті механізм |
| `SERIALIZABLE` + retry на `40001` | ✅ | ✅ | ✅ | відхилено: retry-цикл у застосунку, недетерміновані 500 без нього; гірше для навчання |
| Тригер / `CHECK` через функцію в БД (deferred constraint trigger «≥ 1 owner») | ✅ | — | ✅ | відхилено: логіка в БД, міграція, повідомлення помилки з тригера треба мапити |
| **Batch `[lock W, (lock owned T), CTE]`, ReadCommitted** | ✅ S2 | ✅ S5 | той самий прийнятий клас, що `create` | **обрано** |

## 4. Авторизація та ізоляція

### 4.1 Матриця прав

| Дія \ викликач | owner | admin | member |
| --- | --- | --- | --- |
| Список членів | ✅ | ✅ | ✅ |
| Змінити роль будь-кого (у т.ч. призначити `owner`) | ✅ (інваріант + ліміт) | ❌ 403 | ❌ 403 |
| Понизити себе | ✅ якщо є ще owner, інакше 409 | ❌ 403 (може вийти) | ❌ 403 |
| Видалити `member` | ✅ | ✅ | ❌ 403 |
| Видалити `admin` | ✅ | ❌ 403 | ❌ 403 |
| Видалити іншого `owner` | ✅ (лишається викликач-owner; під lock-ом перевіряється `owners > 1`) | ❌ 403 | ❌ 403 |
| Вийти (`DELETE …/members/me`) | ✅ якщо є ще owner, інакше 409 | ✅ | ✅ |

Обґрунтування:
- **Призначення ролей — лише owner.** Альтернатива «admin керує member-ами, включно з підвищенням до admin» створює пірів, яких цей admin не може понизити, і другий шлях ескалації, що потребує власних правил (admin → admin? понижувати admin-ів?). Для навчального API найпростіше безпечне правило: ролі змінює тільки owner. Admin лишаються оперативні права — прибрати `member`. Розширити можна неламно (403 → 200).
- **Owner-и рівні між собою** (можуть понижувати/видаляти один одного), бо окремої «головної» власності в моделі немає; передача ownership — CRM-034. Захист від «нуля owner-ів» — інваріант під lock-ом, не ієрархія.
- **Admin не понижує себе через PATCH** (маршрут `@MinRole('owner')`): йому доступний вихід; окремий шлях «самопониження admin-а» — зайва гілка без AC.
- Порядок помилок у DELETE для цілі: 404 `Member not found` (немає цілі) іде **перед** 403 (недостатньо прав щодо цілі). Це не розкриває нічого нового: кожен член і так бачить список членів.

### 4.2 Вибір відповіді (`member-rules.ts`)

```text
decideRemove({ callerRole, targetRole, owners, changed }, self):
  changed === 1                                   → ok (204)
  callerRole === null                             → 404 Workspace not found   // викликача прибрали між guard-ом і lock-ом (AC4.5)
  targetRole === null                             → 404 Member not found
  !canRemove(callerRole, targetRole, self)        → 403 Insufficient role     // у т.ч. роль змінилася після guard-а
  targetRole === 'owner' && owners <= 1           → 409 A workspace must have at least one owner
  else                                            → throw Error('member rules drift')  // 500: SQL і TS розійшлись — ловиться тестами

decideUpdate({ callerRole, targetRole, owners, owned, changed, …row }, limit, role):
  changed === 1 → MemberView
  callerRole === null → 404 Workspace not found;  targetRole === null → 404 Member not found
  callerRole !== 'owner' → 403
  targetRole === 'owner' && role !== 'owner' && owners <= 1 → 409 last owner
  role === 'owner' && targetRole !== 'owner' && owned >= limit → 409 limit
  else → drift (500)

canRemove(caller, target, self) = self || caller === 'owner' || (caller === 'admin' && target === 'member')
```
Правила існують у двох місцях (SQL-умова мутації і TS-вибір помилки) — це свідома ціна атомарності без interactive-транзакції. Гілка `drift` + повна матриця в int-тесті (3×3 ролі × self/не-self) роблять розбіжність видимою.

### 4.3 Advisory lock-и і порядок

| Простір (`ADVISORY_LOCK_NS`) | Ключ | Хто бере |
| --- | --- | --- |
| `workspaceMembers = 6032` (новий) | `hashtext(workspaceId::uuid::text)` | **кожна** мутація членств існуючого W: зміна ролі, видалення, вихід (CRM-034 — теж) |
| `ownedWorkspaces = 6006` (CRM-006) | `hashtext(userId::uuid::text)` | `create` (свій користувач); зміна ролі **на `owner`** (цільовий користувач); CRM-033/034 — будь-яка видача `owner` |

**Правило порядку (записати коментарем у `advisory-locks.ts` і в скіл `tenant-isolation`):** у транзакції lock-и беруться в порядку `workspaceMembers` → `ownedWorkspaces`, не більше одного ключа кожного простору. Тоді цикл очікування неможливий: `create` тримає лише `ownedWorkspaces`; дві зміни ролі в різних W на одного T беруть різні `workspaceMembers` і далі чекають на один `ownedWorkspaces(T)` (S5); у тому самому W серіалізуються вже на першому lock-у. Якщо CRM-034 знадобиться два користувачі (передача ownership A → B), він бере `ownedWorkspaces` лише для того, хто отримує owner.

Lock-и xact-рівня: знімаються на commit/rollback; тримаються мілісекунди; `statement_timeout` / `idle_in_transaction_session_timeout` страхують. Колізії `hashtext` лише зайво серіалізують.

### 4.4 Видалений член, сесії, доступ

- Членство — єдине джерело доступу (ADR 0003 п. 6, ADR 0004): наступний запит видаленого/вийшовшого до W → guard → 404 `Workspace not found`. **Сесії не відкликаються**: вони рівня користувача, людина лишається членом інших воркспейсів. Токени не містять ролей/воркспейсів — кешу, який треба інвалідувати, немає.
- Запит, що вже пройшов guard до видалення (TOCTOU, мілісекунди): читання може завершитися зі старим доступом (як у CRM-006 §4.1, прийнято); **мутації членств** перевіряють викликача повторно під lock-ом (CTE `caller`) → 404/403. Для майбутніх ресурсів CRM-007 це не поширюється (прийнятий ризик, §8).
- Пониження ролі діє з наступного запиту (guard читає роль з БД).

### 4.5 Email у списку (PII)

**Рішення: `email` бачать усі члени W (member+).** Обґрунтування: у моделі немає імені/нікнейма — email єдиний людський ідентифікатор; без нього список зводиться до uuid і керування (кого понизити/видалити) неможливе. Розкриття обмежене співчленами того самого W (не-член → 404 guard-а), відповідь — мінімальна (`userId`, `email`, `role`, `joinedAt`). Членство в W — спільний простір (у CRM-033 — через прийняте запрошення), де видимість співчленів очікувана (Slack/GitHub-модель). Альтернатива «email лише admin+» зберігає незручність для member-ів без реального захисту (member однаково бачить uuid-и). Рішення неламно звужується (поле лишається, значення маскується) — див. питання Q2.

### 4.6 Enumeration

- `:userId`, що не є членом W, неіснуючий користувач і невалідний рядок → **однаковий** 404 `Member not found`. Сервіс шукає лише `memberships (workspace_id, user_id)` — таблиця `users` у вирішенні не бере участі, тож відповідь і план запиту однакові для «є такий користувач деінде» і «немає взагалі». Невалідний рядок відсікає pipe без БД (розрізняє лише синтаксис — публічна інформація, як у CRM-006).
- Не-член W нічого не дізнається про членів W (guard → 404 до будь-якої роботи).
- Додавання за email відсутнє → оракул існування акаунтів не виникає (CRM-006 brief, Q2).
- 409 ліміту розкриває owner-у W, що цільовий член володіє N воркспейсами — лише співчленові, лише значення ліміту; прийнятно.

### 4.7 Ізоляція в сервісі (аудит grep-ом скіла)
Усі запити до `memberships` мають `workspace_id = ctx.workspaceId` (Prisma `where` або raw SQL), крім `owned` (`user_id = target AND role = 'owner'`) — пояснений виняток «рівень користувача: ліміт», як у `create`. `workspaceId` — лише з `@CurrentWorkspace()`, `callerId` — лише з `@CurrentAuth()`, `targetId` — зі шляху, але кожен запит за ним обмежений `workspace_id`.

## 5. Модель даних

**Без змін, міграції немає.**
- `memberships @@unique([workspaceId, userId])` (workspace_id першим) — обслуговує `caller`/`target` (точковий пошук), `owners` (префікс + фільтр role по кількох рядках) і список (`WHERE workspace_id`, сортування `created_at, id` — у пам'яті; членів у W зараз одиниці).
- `@@index([userId])` — обслуговує `owned`.
- Індекс `(workspace_id, created_at, id)` для глибокої пагінації — **не зараз**: до CRM-033 члени створюються лише в БД. Переглянути в CRM-033 (запрошення можуть дати сотні членів).
- `onDelete: Cascade` user → memberships не зачіпає інваріант у цьому тікеті: видалення акаунта в API немає. **Ризик на майбутнє** (§8): видалення користувача-єдиного owner-а каскадно лишить W без owner-а.

## 6. Мапінг AC → тести

| AC | Рівень | Файл |
| --- | --- | --- |
| AC1.1–AC1.4 | e2e | `test/workspace-members.e2e-spec.ts` |
| AC1.3 (межі query) | unit | `src/common/pagination.spec.ts`, `src/workspaces/members.schemas.spec.ts` |
| AC1.5, AC5.1 (T1–T10) | e2e | `test/workspace-members-isolation.e2e-spec.ts` |
| AC2.1–AC2.10 | e2e | `test/workspace-members.e2e-spec.ts` (AC2.6 — `createTestApp({ env: { MAX_OWNED_WORKSPACES: '3' } })`) |
| AC2.9 (тіло) | unit | `members.schemas.spec.ts` |
| AC2.11, AC2.12, AC4.4, AC4.5, повна матриця §4.1 (caller 3 ролі × target 3 ролі × self/інший × remove/update), drift-гілка неможлива | integration | `test/integration/workspace-members.int-spec.ts` (сервіс + PostgreSQL, як `workspace-limit.int-spec.ts`; гонки — `Promise.allSettled`, ≥ 10 повторів, без `sleep`) |
| `decideRemove` / `decideUpdate` / `canRemove` (усі гілки, включно з drift → Error) | unit | `src/workspaces/member-rules.spec.ts` |
| `UuidOrNotFoundPipe` (uuid будь-якого регістру → lowercase, `me`, `ME`/`MALFORMED_IDS` → 404 з заданим повідомленням) | unit | `src/common/uuid-or-not-found.pipe.spec.ts` |
| AC3.1–AC3.4 | e2e | `test/workspace-members.e2e-spec.ts` |
| AC4.1–AC4.3 | e2e | `test/workspace-members.e2e-spec.ts` |
| AC5.2 | e2e | `test/workspace-routes.e2e-spec.ts` (розширити `arrayContaining` трьома маршрутами) |
| AC5.3 | e2e | `test/workspace-members.e2e-spec.ts` (`/docs-json` містить шляхи і коди) |

**Фікстура.** Мутуючі тести не мають ламати спільну фікстуру: (а) read-only і T-тести — `beforeAll`; (б) для цілей мутацій — новий хелпер у `test/support/tenancy.ts`:
```ts
/** Adds a bare user (no password, no session) to a workspace with a role; returns { userId, email }. */
export async function addMember(prisma, workspaceId: string, role: WorkspaceRole): Promise<{ userId: string; email: string }>;
/** All memberships of a workspace (all columns, ordered) for "did not change" checks. */
export async function snapshotMemberships(prisma, workspaceId: string): Promise<unknown>;
```
(в) сценарії, що змінюють роль/членство самих акторів (ownerA виходить, ownerA понижує себе) — окремий `describe` з `beforeEach(createTenantFixture)` + `cleanup()` (ціна ~0.4 с/тест; таких тестів ≤ 6). `cleanup()` фікстури видаляє воркспейси акторів — `addMember`-користувачів прибрати теж (повернути їх у `cleanup` через реєстр у фікстурі або `afterAll` видаляти за суфіксом email).

## 7. Тести ізоляції

### 7.1 Сторож маршрутів
Змін у `test/support/workspace-routes.ts` не потрібно: три нові маршрути автоматично перебираються (`:userId` ← `randomUUID()`, PATCH з тілом `{}` — guard іде до pipe/валідації → 404). У спеці — додати три шляхи до `arrayContaining` (AC5.2).

### 7.2 T1–T10 для `members` (`test/workspace-members-isolation.e2e-spec.ts`, структура як `workspaces-isolation.e2e-spec.ts`)

Дві осі 404: чужий `workspaceId` (guard, `Workspace not found`) і ціль-не-член при власному `workspaceId` (сервіс/pipe, `Member not found`).

| T | Сценарій |
| --- | --- |
| T1 | outsider і ownerB: `GET /v1/workspaces/A/members` → `expectWorkspaceNotFound`, у тілі немає email/uuid членів A |
| T2 | outsider/ownerB `PATCH /A/members/<memberA> {role:'admin'}` → 404 WS, `snapshotMemberships(A)` без змін; ownerA `PATCH /A/members/<ownerB>` → 404 `Member not found`, `snapshotMemberships(B)` без змін; ownerA `PATCH /B/members/<multi>` (multi — член B, ownerA — ні) → 404 WS |
| T3 | те саме для `DELETE`: рядки на місці в A і B |
| T4 | список A не містить ownerB; multi в A = `owner`, у B (від ownerB) = `member`; список B не містить членів A, крім multi |
| T5 | n/a (створення членів немає — CRM-033); крос-посилання «селектор A + userId з B» покрито T2/T3 |
| T6 | ownerA `PATCH /A/members/<memberA>` з `{ role:'admin', workspaceId: B, userId: <ownerB> }` і `?workspaceId=B&role=member` → змінено лише memberA в A, B без змін; `GET /A/members?workspaceId=B` → список A |
| T7 | adminA/memberA `PATCH` → `expectForbiddenRole`, без змін; memberA `DELETE /A/members/<adminA>` → 403; adminA `DELETE /A/members/<ownerA>` → 403 |
| T8 | anonymous і зіпсований cookie → `expectUnauthorized` на GET/PATCH/DELETE (з валідним і невалідним `workspaceId`) |
| T9 | після `POST /v1/auth/logout` → 401 на трьох маршрутах |
| T10 | `workspaceId` ∈ {`randomUUID()`, `MALFORMED_IDS`} → той самий 404 WS, що для чужого; `:userId` ∈ {`randomUUID()`, `MALFORMED_IDS`, `ME`} при власному W → той самий 404 `Member not found`, що для ownerB (порівняння тіла без `path`/`timestamp`) |

## 8. План задач (@backend-developer; після кожного кроку — зелені `build/typecheck/lint/test`, після 5 і 8 — `test:e2e`)

1. [BE] `common/advisory-locks.ts`: `workspaceMembers: 6032`, коментар про порядок; хелпери `workspaceMembersLock(prisma, workspaceId)` і `ownedWorkspacesLock(prisma, userId)` (`hashtext(${id}::uuid::text)`); `WorkspacesService.create` — на хелпер (поведінка та сама; `workspace-limit.int-spec.ts` зелений).
2. [BE] `common/uuid-or-not-found.pipe.ts` + unit.
3. [BE] `common/pagination.ts` + `workspaces/members.schemas.ts` + unit.
4. [BE] `workspaces/member-rules.ts` (`canRemove`, `decideRemove`, `decideUpdate`) + unit на всі гілки (TDD першим).
5. [BE] `MembersService` (`list`, `remove`, `updateRole` за §3) + `test/integration/workspace-members.int-spec.ts`: матриця §4.1, інваріант, ліміт (`ConfigService` з `MAX_OWNED_WORKSPACES: 3`), гонки AC2.11/AC2.12/AC4.4, AC4.5 (видалити викликача прямо в БД перед викликом сервісу з «застарілим» ctx).
6. [BE] `MembersController` + реєстрація в `WorkspacesModule` + Swagger.
7. [BE] `test/support/tenancy.ts`: `addMember`, `snapshotMemberships` (+ прибирання).
8. [BE] e2e: `workspace-members.e2e-spec.ts` (AC1–AC4, AC5.3), `workspace-members-isolation.e2e-spec.ts` (T1–T10), розширити сторож (AC5.2).
9. [BE] Документація: README §Workspaces (members, `me`, коди 409, пагінація), `PROJECT_STATUS.md` (M6 завершено), скіл `api-contract` — посилання на ADR 0005 і `PaginationQuery`; скіл `tenant-isolation` — `UuidOrNotFoundPipe` як реалізація п. 5 і правило порядку advisory lock-ів (§4.3). Рядок CRM-034 у BACKLOG вже містить вимогу lock-а — без змін.
10. [BE] Усі п'ять перевірок + `db:drift` (має бути чисто — міграції немає).

## 9. Ризики та альтернативи

| Ризик | Мітигація |
| --- | --- |
| Правила прав у двох місцях (SQL-умова і `decide*`) розходяться | `drift` → 500 замість мовчазної неправильної відповіді; повна матриця в int-тесті; коментар у SQL із посиланням на `member-rules.ts` |
| Lock-ключ з uuid у різному регістрі → різні ключі → ліміт/інваріант протікає | `hashtext(x::uuid::text)` у хелпері + pipe lowercase; int-тест із верхнім регістром `targetId` |
| Deadlock при майбутніх операціях (CRM-033/034) з кількома lock-ами | правило порядку §4.3 у коді й скілі; int-тест AC2.12 з паралельним `create` |
| Raw SQL прив'язаний до імен таблиць/колонок і enum-у | int-тести ловлять; нотатка в `prisma-migration`-скілі вже є з CRM-006 |
| TOCTOU для ресурсів CRM-007: видалений член може завершити вже прийнятий запит | прийнято (мілісекунди, як у CRM-006); мутації членств перевіряють викликача під lock-ом |
| Каскадне видалення користувача-єдиного owner-а лишить W без owner-а | видалення акаунтів немає; врахувати в тікеті видалення акаунта / CRM-034 |
| Розкриття email співчленам | обмежено членами W; рішення Q2 неламно звужується |
| Користувач виходить з усіх воркспейсів (включно з персональним, якщо там є ще owner) | допустимо: `me.workspaces = []`, `POST /v1/workspaces` працює |
| Глибокий `offset` повільний | ≤ 1 000 000, фільтр за W; індекс — у CRM-033 |
| `@Query({ schema })` уперше в проєкті | крок 3/8 перевіряє e2e-тестами на 400 і дефолти |

## 10. ADR
- **0005** (новий, accepted): пагінація списків `limit/offset` + конверт `{ items, total, limit, offset }`.
- Advisory lock-и і інваріант — продовження рішень CRM-006 §5.2 (без нового ADR); правило порядку lock-ів — у коді та скілі `tenant-isolation`.

## 11. Питання до користувача (не блокують; працюємо з дефолтами, поки не змінено)
- **Q1.** Чи можуть admin-и змінювати ролі (напр., `member ↔ admin`)? Дефолт: **ні**, ролі змінює лише owner; admin може видаляти `member`-ів. Розширення неламне.
- **Q2.** Чи показувати `email` співчленів усім членам? Дефолт: **так** (єдиний людський ідентифікатор). Альтернатива: лише admin+.
- **Q3.** Чи може owner понижувати/видаляти інших owner-ів? Дефолт: **так** (owner-и рівні; захищає лише інваріант «≥ 1 owner»). Альтернатива: owner-а може прибрати лише він сам (вихід/самопониження) — до CRM-034.
