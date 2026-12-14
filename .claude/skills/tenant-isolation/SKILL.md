---
name: tenant-isolation
description: Гарантії та тести ізоляції воркспейсів (multi-tenancy через workspace_id) — патерни коду й обов'язковий набір e2e-тестів для кожного ресурсу. Використовується backend-developer, qa-engineer, security-reviewer.
---

# Ізоляція воркспейсів

ADR 0001: спільні таблиці з `workspace_id`. Будь-який пропущений фільтр — це витік даних між клієнтами.

## Правила коду
1. Маршрути ресурсів — `/v1/workspaces/:workspaceId/<res>[/:id]` (ADR 0004). Контролер: `@Controller('workspaces/:workspaceId/<res>')` + `@WorkspaceScoped()` (guard членства). Мінімальна роль для admin/owner-дій — `@MinRole('admin' | 'owner')`, за замовчуванням `member`. Еталон: `src/workspaces/workspace.controller.ts`.
2. `workspaceId` береться **тільки** з `@CurrentWorkspace()` (перевірене в БД членство) і передається в сервіс; **ніколи** з body, query чи заголовка (Zod відкидає невідомі ключі). Роль теж лише з `@CurrentWorkspace()`.
3. Кожен `findMany`/`findFirst`/`update`/`delete` містить `workspaceId` (з `ctx.workspaceId`) у `where`. Для update/delete — `updateMany`/`deleteMany` з `{ id, workspaceId }` і перевіркою `count === 1`, або спершу `findFirst`.
4. Зв'язки (`companyId` у contact, `stageId` у deal) перевіряються на належність тому самому воркспейсу.
5. Чужий воркспейс (не-член, неіснуючий, колишній член, невалідний uuid) → **404** `Workspace not found` (робить guard; 403 лише членові з нижчою роллю). Чужий/невідомий/**невалідний** id запису при власному `workspaceId` → **404** `<Resource> not found` (сервіс; невалідний uuid параметра — 404, не 400: потрібен param-pipe «UUID або 404»: `UuidOrNotFoundPipe(message, aliases?)` з `src/common/uuid-or-not-found.pipe.ts`, напр. `@Param('userId', new UuidOrNotFoundPipe('Member not found', ['me']))`; еталон — `members.controller.ts`).
6. `findUnique({ where: { id } })` без `workspaceId` у бізнес-коді заборонено.
7. Порядок перевірок: 401 → 404 → 403 → 400 → бізнес-правила (guards Nest виконуються до pipes).

## Advisory lock-и (мутації членств і ліміт owned)
Реєстр і правило порядку — `src/common/advisory-locks.ts`. У транзакції lock-и беруться строго в порядку `workspaceMembers` (на воркспейс, кожна мутація членств існуючого W) → `ownedWorkspaces` (на користувача: створення воркспейсу або видача йому `owner`), не більше одного ключа кожного простору; тоді deadlock неможливий. Хелпери `workspaceMembersLock` / `ownedWorkspacesLock` (ключ `hashtext(id::uuid::text)`). Рішення «змінювати чи ні» — в одному CTE-операторі **після** lock-ів у batch `$transaction([...])` (ReadCommitted, без interactive-транзакції); еталон — `MembersService`. Будь-яка нова операція, що видає роль `owner`, бере lock ліміту.

## Обов'язковий набір e2e для кожного ресурсу (T1–T10)
Хелпери — `apps/api/test/support/tenancy.ts`: `createTenantFixture` (воркспейси A/B, актори `ownerA`, `adminA`, `memberA`, `ownerB`, `outsider`, `multi`), `workspaceRequest` (єдине місце, що знає форму селектора), `expectWorkspaceNotFound`, `expectForbiddenRole`, `expectUnauthorized`, `snapshotWorkspace`, `MALFORMED_IDS`, `addMember(prisma, workspaceId, role)` (безпарольний користувач-ціль для мутацій — мутуй його, а не спільних акторів; прибирається `cleanup()` фікстури) і `snapshotMemberships(prisma, workspaceId)` (усі колонки членств для перевірки «не змінилось»; аналог `snapshotWorkspace`). Приклад повного набору — `test/workspaces-isolation.e2e-spec.ts` (копіюй структуру).
```ts
describe('<resource> tenant isolation (ADR 0004, T1–T10)', () => {
  // Given: фікстура A/B; rB — запис ресурсу в B (створений через API від ownerB або прямо в БД)
  it('T1 non-member GET /:id of another workspace → 404, no data of B in the body')
  it('T2 non-member PATCH → 404, row unchanged (snapshot)')  // також: селектор A + id запису з B → 404
  it('T3 non-member DELETE → 404, row still exists')          // де є видалення
  it('T4 list in A never contains records of B')
  it('T5 create in A referencing an entity of B → 404/400 per AC, nothing created')
  it('T6 workspaceId/role/id in body or query are ignored')
  it('T7 role below @MinRole → 403 Insufficient role, row unchanged')
  it('T8 anonymous / bad cookie → 401 on every route')
  it('T9 revoked session (logout) → 401 on every route')
  it('T10 unknown and malformed workspaceId and resource id → the same 404 as a foreign one')
});
```
Для ресурсу дві осі 404: чужий `workspaceId` (guard, `Workspace not found`) і чужий/невідомий/невалідний id запису при власному `workspaceId` (сервіс, `<Resource> not found`). T1/T2/T3/T10 перевіряють обидві.

## Тест-сторож
`test/workspace-routes.e2e-spec.ts` перебирає маршрути з **роутера Express** (не зі Swagger, тому `@ApiExcludeController` / `@ApiExcludeEndpoint` маршрут не ховають) і перевіряє: (1) кожен шлях під `/v1/workspaces/` (крім самого списку `/v1/workspaces`) починається з `/v1/workspaces/:workspaceId` — параметр називається саме `workspaceId`, не `:id`/`:wsId`; `:workspaceId` не зустрічається деінде; (2) не-член отримує стандартний 404 на кожному такому маршруті: новий маршрут без `@WorkspaceScoped()` валить тест, дописувати його в сторож не треба; (3) жоден воркспейс-маршрут не прихований від OpenAPI (воркспейс-контролери **не виключаємо** зі Swagger). Самоперевірка в тому ж файлі на навмисно зламаних контролерах (без guard-а, з `:wsId`, з `@ApiExcludeController`).
`@MinRole()` на методі не знижує вимогу класу: guard бере найсуворішу з двох.

## Швидкий аудит
```bash
grep -rn "findUnique\|findFirst\|findMany\|update\|delete" apps/api/src --include=*.service.ts | grep -v workspaceId
```
Кожен рядок у виводі вимагає пояснення. Пояснені винятки: запити `memberships` за `userId` (рівень користувача: список воркспейсів, ліміт) і `workspaces` за `id = ctx.workspaceId` (рядок самого тенанта).
