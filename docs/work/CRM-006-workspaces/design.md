# CRM-006: Воркспейси, guard членства і ролей, шаблон ізоляції (зріз 1) — Design

- **Автор:** @solution-architect, 2026-12-13
- **Вхід:** `brief.md`, `spec.md` (AC1.x–AC7.x, BR1–BR16, 6 питань до архітектора), ADR 0001, ADR 0003 (п. 6 + amendment),
  `docs/work/CRM-005-auth/design.md` §3.4, `docs/work/CRM-023-refresh-logout/design.md` (D2, D4), `apps/api/src/auth/*`,
  `apps/api/prisma/schema.prisma`, `apps/api/test/support/*`.
- **ADR:** [`docs/adr/0004-workspace-selector-in-path.md`](../../adr/0004-workspace-selector-in-path.md) — **accepted**.
- **Наступний етап:** @backend-developer (етап @database-engineer — **skipped**: міграції немає, §3).

### Spike-и (2026-12-13, PostgreSQL 16.15 + Prisma 7.10.1/adapter-pg, окрема scratch-БД, видалена після)

| # | Що перевіряли | Результат |
| --- | --- | --- |
| S1 | Ліміт: **один** SQL-оператор `WITH l AS MATERIALIZED (SELECT pg_advisory_xact_lock(...)) … INSERT … WHERE count < 20` (18 власних, 5 паралельних) | **23** власних — гонку НЕ закриває: у READ COMMITTED снапшот береться на початку оператора, до отримання lock-а |
| S2 | Ліміт: транзакція з двох операторів `pg_advisory_xact_lock` → gated CTE-insert (5 паралельних psql) | рівно **20**, вставки 1,1,0,0,0 |
| S3 | Те саме через Prisma: `prisma.$transaction([$executeRaw lock, $queryRaw CTE], { isolationLevel: ReadCommitted })`, 5 × `Promise.all`, 4 прогони | щоразу **2 створено / 3 відхилено**, всього 20; `createdAt` приходить як `Date`, `id` — string; у лозі запитів: lock, CTE, `COMMIT` |
| S4 | Атомарність CTE (workspace + membership в одному операторі) при тригері-збої на `memberships` | `ERROR: forced`, `workspaces` без нових рядків |
| S5 | `prisma.workspace.update({ where: { id } })` | **один** `UPDATE … RETURNING`; відсутній id → `P2025` |
| S6 | `membership.findUnique` з uuid у ВЕРХНЬОМУ регістрі / з `'abc'` | верхній регістр знаходить рядок; `'abc'` → `P2007` (без перевірки був би 500) |

## 0. Відповіді на питання до архітектора (spec, «До solution-architect»)

| # | Питання | Рішення |
| --- | --- | --- |
| 4 | Селектор воркспейсу | **Сегмент шляху** `/v1/workspaces/:workspaceId/...` — ADR 0004 (accepted). Варіанти не рівноцінні: шлях виграє за кешуванням (URL = ключ кешу, без ризику `Vary`), Swagger (обов'язковий path-параметр, сторож може перебрати маршрути з OpenAPI), єдиним механізмом для самого воркспейсу і його ресурсів, логами/посиланнями. Заголовок дає лише коротші URL і маргінальний CSRF-бонус, який уже покриває Fetch Metadata (ADR 0003) |
| 5 | Невалідний uuid → 404 чи 400 | **404**, як у BR6/AC3.6. `ParseUUIDPipe`/Zod на параметрі не використовуємо: guard сам перевіряє форму UUID **до** запиту в БД і кидає той самий `404 Workspace not found`. Порядок 401 → 404 → 403 → 400 виходить природно (guards Nest виконуються до pipes) |
| 6 | Форма списку | **Конверт `{ items: WorkspaceView[] }`** (не голий масив). Причина: скіл `api-contract` вимагає однаковий конверт для всіх списків; коли CRM-032/033 додадуть пагінацію (BR12), додавання `total/limit/offset` буде неламною зміною, а перехід масив → об'єкт — ламною. Параметри `limit/offset/page` зараз ігноруються. **Зміна до spec:** у AC1.1, AC1.2, AC1.6 «тіло — масив» читати як «`body.items` — масив»; AC1.4 порівнює `body.items` з `me.workspaces` |
| 7 | Env-змінна і статус ліміту | **`MAX_OWNED_WORKSPACES`**, ціле 1…1000, дефолт `20`, некоректне значення → застосунок не стартує (`env.schema.ts`). Читається **на кожен виклик** `create()` (не в конструкторі), тож AC2.12 працює через наявний `createTestApp({ env: { MAX_OWNED_WORKSPACES: '3' } })`. Статус **409** підтверджено (422 — це помилка тіла запиту, а тут тіло валідне; 403 зарезервовано під ролі; 429 — rate limit) |
| 8 | Методи/URL, міграція, гонка ліміту, `query_timeout` | `GET /v1/workspaces/:workspaceId`, **`PATCH`** `/v1/workspaces/:workspaceId` (часткова зміна ресурсу, єдине змінюване поле `name`; `PUT` означав би повну заміну, а `id/createdAt/role` клієнт не задає). **Міграції немає** (§3). Гонка — advisory lock + gated insert у **batch-транзакції з двох операторів** (§5.2, spike S1–S3). CRM-027: batch без коду застосунку між операторами — той самий клас ризику, що вкладений `create` у register (CRM-005 §3.4), прийнято; interactive `$transaction` не використовуємо |
| 9 | `Cache-Control` | **`Cache-Control: no-store` на всі відповіді** — один middleware у `setupApp` (ADR 0004 п. 5). Дані тенанта не мають осідати в кешах браузера/проксі; заголовок однаковий для 404-відповідей (AC3.5 «набір заголовків» не порушується) |

Ще дві дрібні зміни до spec, що випливають із вибору шляху (для QA):
- **AC3.6, «відсутній селектор»:** `GET /v1/workspaces/` (порожній сегмент) — це маршрут **списку** (Express не строгий до
  кінцевого `/`) → 200 зі своїм списком, нічого чужого; `PATCH /v1/workspaces/` → 404 від Nest (маршруту немає). Жодного 500.
- **BR16:** `DELETE /v1/workspaces/:id` → 404 від Nest (`Cannot DELETE …`), однаково для членів і не-членів.

## 1. Огляд

Новий модуль `src/workspaces/` (у `AppModule` після `AuthModule`). Схема: Controller → `WorkspacesService` → `PrismaService`.

```text
AccessTokenGuard (global, APP_GUARD, CRM-005/023)      → 401; кладе req.auth = { userId, sessionId }
  └─ WorkspaceMembershipGuard (controller, @WorkspaceScoped) → 404 / 403; кладе req.workspace = { workspaceId, role }
       └─ StandardSchemaValidationPipe (global)           → 400
            └─ Controller (@CurrentAuth / @CurrentWorkspace) → WorkspacesService → Prisma
```

Порядок Nest: глобальні guards → guards контролера → guards методу → interceptors → pipes. Тому BR7 (401 → 404 → 403 →
400 → 409) гарантує сам фреймворк; окремий guard ролей не потрібен — **membership і роль перевіряє один guard** (одна
вибірка `memberships`, порядок 404 → 403 всередині), а мінімальна роль задається декоратором `@MinRole()`.

Файли (`apps/api/src/`):

| Файл | Що |
| --- | --- |
| `common/uuid.ts` | `isUuidShaped(value): value is string` — `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i` (будь-яка версія; те, що приймає тип `uuid` PostgreSQL у канонічній формі) |
| `common/code-points.ts` | `codePoints()` переноситься з `auth/auth.schemas.ts` (там — імпорт звідси) |
| `common/advisory-locks.ts` | `ADVISORY_LOCK_NS = { ownedWorkspaces: 6006 } as const` — реєстр просторів ключів `pg_advisory_xact_lock(int4, int4)` |
| `workspaces/workspace-context.ts` | `type WorkspaceRole = 'owner'\|'admin'\|'member'`; `interface WorkspaceContext { workspaceId: string; role: WorkspaceRole }`; `type WorkspaceRequest = AuthenticatedRequest & { workspace?: WorkspaceContext }` |
| `workspaces/min-role.decorator.ts` | `ROLE_RANK = { member: 1, admin: 2, owner: 3 }`; `hasRole(actual: unknown, min: unknown): boolean` (fail closed); `MIN_ROLE_KEY`; `MinRole(role: WorkspaceRole)` = `SetMetadata` |
| `workspaces/workspace-membership.guard.ts` | guard (§4) |
| `workspaces/current-workspace.decorator.ts` | `@CurrentWorkspace()` → `WorkspaceContext`; якщо його немає (guard не застосовано) — `throw new Error('WorkspaceMembershipGuard is missing on this route')` → 500 (баг конфігурації, нічого не розкриває; сторож AC5.5 його ловить) |
| `workspaces/workspace-scoped.decorator.ts` | `WorkspaceScoped()` = `applyDecorators(UseGuards(WorkspaceMembershipGuard), ApiCookieAuth('access_token'), ApiParam({ name: 'workspaceId', format: 'uuid', description }), ApiUnauthorizedResponse, ApiNotFoundResponse)` |
| `workspaces/workspaces.schemas.ts` | Zod (§2.3) |
| `workspaces/workspaces.service.ts` | `list`, `create`, `get`, `rename` (§5) |
| `workspaces/workspaces.controller.ts` | `@Controller('workspaces')`: `GET` список, `POST` створення (рівень користувача) |
| `workspaces/workspace.controller.ts` | `@Controller('workspaces/:workspaceId')` + `@WorkspaceScoped()`: `GET`, `PATCH` + `@MinRole('admin')` — **еталон для CRM-007** |
| `workspaces/workspaces.module.ts` | controllers + `WorkspacesService` + `WorkspaceMembershipGuard` у providers |
| `config/env.schema.ts` | `MAX_OWNED_WORKSPACES` |
| `setup-app.ts` | middleware `Cache-Control: no-store` (першим після `helmet`) |

Guard використовується через `@UseGuards` у модулях майбутніх ресурсів: його залежності — `Reflector` і глобальний
`PrismaService`, тож експорт із `WorkspacesModule` не потрібен (Nest інстанціює guard в інжекторі модуля-споживача).

**Нових залежностей немає.**

## 2. API-контракт

Усі маршрути — під глобальним `AccessTokenGuard`, cookie `access_token`, помилки — формат `AllExceptionsFilter`
`{ statusCode, error, message, path, timestamp }`. Усі відповіді мають `Cache-Control: no-store`.

### 2.1 Ендпойнти

| Метод | Шлях | Роль | Запит | Відповідь | Помилки |
| --- | --- | --- | --- | --- | --- |
| GET | `/v1/workspaces` | будь-який автентифікований | — (query ігнорується) | 200 `WorkspaceList` | 401 |
| POST | `/v1/workspaces` | будь-який автентифікований | `CreateWorkspaceBody` | 201 `WorkspaceView` (`role: "owner"`) | 400, 401, 403 (CSRF), 409 (ліміт), 413 |
| GET | `/v1/workspaces/:workspaceId` | член (member+) | — | 200 `WorkspaceView` | 401, 404 |
| PATCH | `/v1/workspaces/:workspaceId` | admin+ | `RenameWorkspaceBody` | 200 `WorkspaceView` | 400, 401, 403 (роль / CSRF), 404, 413 |

Тексти помилок (стабільні, тести на них спираються):

| Статус | `error` | `message` |
| --- | --- | --- |
| 401 | `UNAUTHORIZED` | `Authentication required` (наявний guard) |
| 404 | `NOT_FOUND` | `Workspace not found` — **один** текст для не-члена, неіснуючого, колишнього членства, невалідного uuid |
| 403 | `FORBIDDEN` | `Insufficient role` (без назви потрібної ролі) |
| 409 | `CONFLICT` | `` `Workspace limit reached: you can own at most ${limit} workspaces` `` |
| 400 | `BAD_REQUEST` | масив рядків, кожен починається з `name` (як у auth) |

### 2.2 Приклади

```http
GET /v1/workspaces
200 { "items": [ { "id": "8c0e…", "name": "Personal workspace", "role": "owner", "createdAt": "2026-12-13T20:05:00.000Z" } ] }

POST /v1/workspaces            { "name": "  Acme Sales ", "workspaceId": "<WB>", "role": "member" }
201 { "id": "f1a2…", "name": "Acme Sales", "role": "owner", "createdAt": "…" }      # зайві поля відкинуто (BR8)

PATCH /v1/workspaces/<WB>      (не член)  → 404 { "statusCode": 404, "error": "NOT_FOUND", "message": "Workspace not found", "path": "/v1/workspaces/<WB>", "timestamp": "…" }
PATCH /v1/workspaces/<WA>      (member)   → 403 { …, "error": "FORBIDDEN", "message": "Insufficient role" }
GET   /v1/workspaces/abc                  → 404 (те саме тіло, що для <WB>)
```

### 2.3 Zod-схеми — `src/workspaces/workspaces.schemas.ts`

```ts
import { z } from 'zod';
import { codePoints } from '../common/code-points.js';

// BR1. String.prototype.trim (усередині z.trim) прибирає всі WhiteSpace/LineTerminator ECMAScript: \t \n \r, NBSP,
// U+2000–U+200A, U+3000, U+FEFF… — це «усі Unicode-пробіли» зі spec. Довжина — code points, не UTF-16.
// Порядок refine-ів: порожнє → задовге → керуючі; кожне повідомлення починається з `name` через шлях поля.
export const WorkspaceName = z
  .string()
  .trim()
  .refine((s) => codePoints(s) >= 1, 'must not be empty')
  .refine((s) => codePoints(s) <= 100, 'must be at most 100 characters')
  .refine((s) => !/\p{Cc}/u.test(s), 'must not contain control characters');

// prefault({}): порожнє/не-JSON тіло дає 400 з `name` (як RegisterBody). z.object відкидає невідомі ключі (BR8).
export const CreateWorkspaceBody = z.object({ name: WorkspaceName }).prefault({} as never);
export type CreateWorkspaceBody = z.infer<typeof CreateWorkspaceBody>;
export const RenameWorkspaceBody = CreateWorkspaceBody;
export type RenameWorkspaceBody = CreateWorkspaceBody;

export const WorkspaceView = z.object({
  id: z.uuid(),
  name: z.string(),
  role: z.enum(['owner', 'admin', 'member']),
  createdAt: z.iso.datetime(),
});
export type WorkspaceView = z.infer<typeof WorkspaceView>;
export const WorkspaceList = z.object({ items: z.array(WorkspaceView) });
export type WorkspaceList = z.infer<typeof WorkspaceList>;
```

- `workspaceId` **не** має Zod-схеми параметра (тоді невалідний uuid став би 400); його перевіряє guard (§4).
- 100 KB → 413 дає наявний глобальний ліміт тіла (CRM-005 BR8); окремої межі сирого рядка не треба — trim/підрахунок
  ≤ 100 KB дешеві.
- Якщо реальне форматування повідомлень pipe-а не починається з `name` для `prefault`-випадку — орієнтуйся на
  наявний тест register (AC1.12 CRM-005), поведінка має бути та сама.

### 2.4 Контролери (скелет)

```ts
@ApiTags('workspaces') @ApiCookieAuth('access_token') @Controller('workspaces')
export class WorkspacesController {
  @Get()  list(@CurrentAuth() auth: AuthContext): Promise<WorkspaceList>               // 200
  @Post() create(@CurrentAuth() auth: AuthContext,
                 @Body({ schema: CreateWorkspaceBody }) body: CreateWorkspaceBody): Promise<WorkspaceView>  // 201
}

@ApiTags('workspaces') @Controller('workspaces/:workspaceId') @WorkspaceScoped()
export class WorkspaceController {
  @Get()   get(@CurrentWorkspace() ws: WorkspaceContext): Promise<WorkspaceView>
  @Patch() @MinRole('admin')
           rename(@CurrentWorkspace() ws: WorkspaceContext,
                  @Body({ schema: RenameWorkspaceBody }) body: RenameWorkspaceBody): Promise<WorkspaceView>
}
```

Swagger: `@ApiOperation`, `@ApiOkResponse/@ApiCreatedResponse({ standardSchema })`, `@ApiBadRequestResponse`,
`@ApiForbiddenResponse` (для PATCH: «Insufficient role, or cross-origin request rejected»; для POST — лише CSRF),
`@ApiConflictResponse` (POST), `@ApiPayloadTooLargeResponse`. Перевірка: `/docs-json` містить
`/v1/workspaces` і `/v1/workspaces/{workspaceId}` з path-параметром `workspaceId` (`format: uuid`) і cookie-схемою.

## 3. Модель даних

**Без змін, без міграції.** Таблиці `workspaces`, `memberships`, enum `membership_role` (CRM-004) покривають зріз.

| Запит | Індекс |
| --- | --- |
| guard: membership за (`workspace_id`, `user_id`) | `memberships_workspace_id_user_id_key` (unique) |
| список і `me`: memberships за `user_id`, сортування `created_at, id` | `memberships_user_id_idx` (≤ 20+ рядків на користувача — сортування в пам'яті дешеве) |
| ліміт: `count(*) … WHERE user_id = ? AND role = 'owner'` | `memberships_user_id_idx` |
| view/rename: `workspaces` за PK | `workspaces_pkey` |

Складений індекс `(user_id, role)` або `(user_id, created_at, id)` — **не додаємо**: кардинальність на користувача
обмежена (BR9), виграшу немає. Переглянути в CRM-032, коли з'являться масові членства.

`workspaces.name` — `TEXT` без обмеження в БД; межу 100 code points тримає Zod (так само, як email/password в auth).
`updated_at` має DB default `now()` — CTE-insert (§5.2) його не задає явно; Prisma `update` ставить його сам (S5).

## 4. Авторизація та ізоляція

### 4.1 `WorkspaceMembershipGuard.canActivate(ctx)`

```text
req = ctx.switchToHttp().getRequest<WorkspaceRequest>()
auth = req.auth
if (!auth) throw new UnauthorizedException('Authentication required')   // fail closed; глобальний guard завжди раніше
raw = req.params['workspaceId']
if (!isUuidShaped(raw)) throw notFound()                               // до БД: 'abc', '', SQL-сміття, зайвий символ → 404, не P2007/500
workspaceId = raw.toLowerCase()                                        // канонічна форма для сервісів і порівнянь
m = prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: auth.userId } }, select: { role: true } })
if (!m) throw notFound()                                               // не член = не існує = колишній член
min = reflector.getAllAndOverride<WorkspaceRole | undefined>(MIN_ROLE_KEY, [handler, class]) ?? 'member'
if (!hasRole(m.role, min)) throw new ForbiddenException('Insufficient role')
req.workspace = { workspaceId, role: m.role }
return true

notFound = () => new NotFoundException('Workspace not found')
hasRole(actual, min) = ROLE_RANK[actual] !== undefined && ROLE_RANK[min] !== undefined && ROLE_RANK[actual] >= ROLE_RANK[min]
                       // через Object.hasOwn — '__proto__'/'toString' не проходять (AC6.6 fail closed)
```

- Роль/членство читаються з БД на **кожен** запит, не кешуються (ADR 0003 п. 6) → AC3.7, AC4.11.
- Роль з body/query/заголовків/cookie guard не читає взагалі (AC6.3).
- Вартість воркспейс-запиту: `sessions` PK (CRM-023) + `memberships` unique + сама операція.
- TOCTOU між guard-ом і операцією (роль знята за мілісекунди до `UPDATE`) — прийнятно: наступний запит уже бачить нову роль.

### 4.2 Deny-by-default (AC5.5)

Guard застосовується **явно** декоратором `@WorkspaceScoped()` на контролері, чий шлях містить `:workspaceId`.
Альтернатива — глобальний `APP_GUARD`, що вмикається за наявністю `req.params.workspaceId` — відхилена: порядок кількох
`APP_GUARD` з різних модулів у Nest неявний (залежить від порядку сканування модулів), а membership-guard мусить іти
строго після `AccessTokenGuard`; controller-scoped guards гарантовано йдуть після глобальних.

Захист від забутого декоратора — **тест-сторож** `test/workspace-routes.e2e-spec.ts`:
1. `SwaggerModule.createDocument(app, new DocumentBuilder().build())` → усі `paths`, що містять `{workspaceId}`, × їхні методи.
2. Для кожного: `workspaceId` = id воркспейсу B, інші параметри = `randomUUID()`, тіло `{}`, cookie `outsider` →
   очікується 404 з тілом `Workspace not found`. Також `ownerB` на ті ж маршрути з `workspaceId` = A → 404.
3. Захист від «порожнього» сторожа: `expect(routes.length).toBeGreaterThanOrEqual(2)` і перелік містить
   `GET|PATCH /v1/workspaces/{workspaceId}`.
4. Конвенція: жоден шлях поза префіксом `/v1/workspaces/{workspaceId}` не містить `{workspaceId}` (інакше — fail).
5. Самоперевірка сторожа (unit, `test/support/workspace-routes.spec.ts` або в тому ж файлі): `Test.createTestingModule`
   з навмисно незахищеним `@Controller('workspaces/:workspaceId/probe')` (повертає 200 `{ ok: true }`) → функція
   сторожа `findUnguardedWorkspaceRoutes()` повертає цей маршрут. Сторож — функція в `test/support/workspace-routes.ts`.

Контролер, виключений із Swagger (`@ApiExcludeController`), сторож не побачить — правило для рев'ю: воркспейс-контролери
не виключаються зі Swagger (записати в скіл).

### 4.3 Ізоляція в сервісі

- `workspaceId` береться лише з `WorkspaceContext` (guard) або з результату власного INSERT; `userId` — лише з `CurrentAuth`.
- Запити `workspaces` за `id = ctx.workspaceId` — це і є фільтр за воркспейсом (виняток для аудиту grep-ом скіла:
  таблиця самого тенанта). `memberships` за `userId` — запити рівня користувача (пояснений виняток, AC5.6).

## 5. Сервіс — `WorkspacesService`

```ts
list(userId: string): Promise<WorkspaceList>
create(userId: string, name: string): Promise<WorkspaceView>
get(ctx: WorkspaceContext): Promise<WorkspaceView>
rename(ctx: WorkspaceContext, name: string): Promise<WorkspaceView>
```

### 5.1 `list`
Один запит без N+1:
`membership.findMany({ where: { userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { role, workspace: { select: { id, name, createdAt } } } })`
→ `{ items: rows.map(r => ({ id, name, role, createdAt: createdAt.toISOString() })) }`. Порядок той самий, що в `me`
(`authResultSelect`) — AC1.4. `AuthService.me` не змінюється.

### 5.2 `create` — ліміт без interactive-транзакції

```ts
const limit = this.config.get('MAX_OWNED_WORKSPACES', { infer: true });   // на кожен виклик (AC2.12)
const [, rows] = await this.prisma.$transaction(
  [
    // Серіалізує create-и ОДНОГО користувача; різні користувачі не блокують одне одного.
    this.prisma.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCK_NS.ownedWorkspaces}, hashtext(${userId}::text))`,
    // Окремий оператор → новий снапшот ПІСЛЯ lock-а (READ COMMITTED). Workspace + owner-membership — один оператор,
    // атомарно (BR2): або обидва рядки, або жодного.
    this.prisma.$queryRaw<{ id: string; name: string; createdAt: Date }[]>`
      WITH ws AS (
        INSERT INTO workspaces (name)
        SELECT ${name}
        WHERE (SELECT count(*) FROM memberships WHERE user_id = ${userId}::uuid AND role = 'owner') < ${limit}
        RETURNING id, name, created_at
      ), m AS (
        INSERT INTO memberships (user_id, workspace_id, role)
        SELECT ${userId}::uuid, id, 'owner'::membership_role FROM ws
      )
      SELECT id, name, created_at AS "createdAt" FROM ws`,
  ],
  // Явно: у REPEATABLE READ/SERIALIZABLE снапшот брався б першим оператором (до lock-а) і ліміт знову «протікав» би.
  { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
);
const row = rows[0];
if (!row) throw new ConflictException(`Workspace limit reached: you can own at most ${limit} workspaces`);
return { id: row.id, name: row.name, role: 'owner', createdAt: row.createdAt.toISOString() };
```

Чому так (оцінка варіантів):

| Варіант | Гонка (AC2.15) | Атомарність (BR2) | CRM-027 | Вердикт |
| --- | --- | --- | --- | --- |
| Interactive `$transaction(async tx => { lock; count; create })` | ✅ | ✅ | ❌ найгірший випадок (код застосунку між операторами) | відхилено правилом D4 CRM-023 |
| `count` + вкладений `workspace.create({ memberships: { create } })` без lock-а | ❌ (5 паралельних при 18 → до 23) | ✅ | як register | відхилено |
| **Один** оператор: advisory lock у CTE + gated insert | ❌ **spike S1: 23** (снапшот до lock-а) | ✅ | ✅ (без транзакції) | відхилено |
| Unique/check-constraint | ліміт конфігурований env-ом, constraint його не виразить без тригера/слотів | — | — | відхилено |
| Лічильник `users.owned_workspace_count` + умовний `UPDATE … WHERE count < L` | ✅ | ❌ компенсація при збої create; денормалізація, яку мусять підтримувати CRM-032/034 | частково | відхилено (міграція + дрейф) |
| PL/pgSQL-функція в міграції | ✅ (volatile-функція бере снапшот на кожен оператор) | ✅ | ✅ | відхилено: логіка в БД, міграція, гірше для навчання/тестів |
| **Batch `$transaction([lock, gated CTE], ReadCommitted)`** | ✅ spike S2/S3: рівно 20 | ✅ S4 | той самий клас, що вкладений `create` у register (транзакційний шлях адаптера, але без коду застосунку між операторами), прийнято в CRM-005 §3.4 | **обрано** |

Нотатки для реалізації:
- `${limit}` і `${name}` — параметри (`$n`), не інтерполяція рядків; SQL-ін'єкція неможлива (AC2.6). NUL у назві не дійде
  до БД — його відсіює Zod (AC2.5).
- Raw SQL прив'язаний до імен таблиць/колонок: при їх перейменуванні Prisma його не перевірить — integration-тест
  ліміту (§6) це ловить; запис для `prisma-migration`-скіла (§9).
- `hashtext` → int4, колізії між користувачами лише зайво серіалізують їх create-и (безпечно).
- Помилка БД (тригер, timeout) → необроблений виняток → 500 `Internal server error` (AllExceptionsFilter), транзакцію
  відкочено (AC2.10).
- Lock тримається мілісекунди; черга з 5 запитів одного користувача — в межах `statement_timeout` 10 с.
- Ліміт рахує лише `role = 'owner'` (AC2.13); CRM-032 (зміна ролі на owner) ліміт не перевіряє — BR9 обмежує спам
  створення, не кількість членств (зафіксувати в design CRM-032).

### 5.3 `get`
`workspace.findUnique({ where: { id: ctx.workspaceId }, select: { id, name, createdAt } })` → `{ ...ws, role: ctx.role }`;
`null` (воркспейс зник між guard-ом і запитом) → `NotFoundException('Workspace not found')`.

### 5.4 `rename`
`workspace.update({ where: { id: ctx.workspaceId }, data: { name }, select: { id, name, createdAt } })` — один
`UPDATE … RETURNING` (S5), без транзакції; `P2025` → 404 `Workspace not found`. Повертає `role: ctx.role`.
Конкурентні перейменування (AC4.14) — last write wins, рядок цілий. Те саме ім'я (AC4.7) — звичайний update.

## 6. Мапінг AC → тести

Файли: unit — поруч із кодом; e2e — `apps/api/test/`.
`ws.e2e` = `test/workspaces.e2e-spec.ts`, `iso.e2e` = `test/workspaces-isolation.e2e-spec.ts` (шаблон T1–T10 на фікстурі),
`routes.e2e` = `test/workspace-routes.e2e-spec.ts` (сторож), `limit.int` = `test/integration/workspace-limit.int-spec.ts`.

| AC | Рівень | Де / як |
| --- | --- | --- |
| AC1.1, AC1.9, AC1.10 | e2e | `ws.e2e`: `body.items` = 1 елемент, рівно 4 ключі; лічильники/`updated_at` таблиць до/після |
| AC1.2, AC7.5 | e2e | `ws.e2e` / `iso.e2e`: фікстура `multi` + прямі membership у БД, порядок `createdAt, id` |
| AC1.3 (T4) | e2e | `iso.e2e`: список `ownerA` не містить `B.id`/`B.name`, JSON-рядок тіла не містить email/id `ownerB` |
| AC1.4, AC2.16 | e2e | `ws.e2e`: `items.map({id,name,role})` deepEqual `me.workspaces` |
| AC1.5 | e2e | `ws.e2e` |
| AC1.6 | e2e | `ws.e2e`: 20 membership у БД, `?limit=1&offset=5&page=2` → 20 |
| AC1.7, AC2.9, AC3.8, AC4.13 (T8) | e2e | `iso.e2e`: без cookie / сміття / прострочений / підроблений (генератори з `auth-me.e2e`) × 4 маршрути → 401 `Authentication required`, БД без змін |
| AC1.8, AC5.7 (T9) | e2e | `iso.e2e`: `POST /v1/auth/logout`, стара access → 401 на всіх 4 маршрутах |
| AC2.1–AC2.7 | unit + e2e | `workspaces.schemas.spec.ts` (BR1: межі 0/1/100/101, емодзі, NBSP/em space, `\t\n` по краях vs усередині, `\u0000`, не-рядки); `ws.e2e`: happy + по одному представнику кожного класу + «у БД без нових рядків» |
| AC2.8, AC4.9, AC4.10, AC5.4 (T6) | e2e | `iso.e2e` |
| AC2.10 | e2e або int | `limit.int`: `installFailureTrigger(prisma, 'memberships')` і `'workspaces'` → 500 без деталей, лічильники незмінні; `dropFailureTriggers` → 201 |
| AC2.11, AC2.13, AC2.14 | e2e | `ws.e2e`: membership-и створюються прямо в БД |
| AC2.12 | e2e | `ws.e2e`: окремий `createTestApp({ env: { MAX_OWNED_WORKSPACES: '3' } })` |
| AC2.15 | int + e2e | `limit.int`: 18 власних, `Promise.all` 5 × `service.create` (і варіант 10 паралельних) → 2 успіхи, 3 `ConflictException`, рівно 20; `ws.e2e`: те саме через HTTP (5 × `POST`) → 2×201, 3×409, 0×500 |
| AC2.17, AC4.15 | e2e | `ws.e2e`: 101 KB → 413, БД без змін |
| AC3.1–AC3.3, AC3.9, AC3.10, AC5.1 | e2e | `ws.e2e` / `iso.e2e` (`role` саме цього користувача) |
| AC3.4, AC3.5, AC4.4 (T1, T2, T10) | e2e | `iso.e2e`: чужий / неіснуючий / колишній (membership видалено) / `abc`, `123`, `%27%3B%20DROP%20TABLE`, uuid+символ, uuid у ВЕРХНЬОМУ регістрі (→ 200 для члена) — тіла рівні без `path`/`timestamp`, однакові заголовки (крім `date`, `etag`, `content-length`) |
| AC3.6 | unit + e2e | `workspace-membership.guard.spec.ts`: не-uuid → 404 **без виклику Prisma**; e2e як вище + `GET /v1/workspaces/` → список, `PATCH /v1/workspaces/` → 404 |
| AC3.7, AC4.11 | e2e | `iso.e2e`: зміна/видалення membership у БД, той самий токен |
| AC4.1–AC4.3, AC4.5–AC4.8, AC4.12 | e2e | `ws.e2e` |
| AC4.3, AC5.3, AC6.4 (T7, порядок) | e2e | `iso.e2e`: анонім+невалідне тіло → 401; не-член+невалідне → 404; member+невалідне → 403; owner+невалідне → 400 |
| AC4.14 | e2e | `ws.e2e`: 2 паралельні PATCH → обидва 200, назва ∈ {A, B} |
| AC5.2, AC5.5 | e2e + unit | `routes.e2e` (§4.2) |
| AC5.6 | review | grep зі скіла `tenant-isolation`; винятки пояснені в §4.3 |
| AC6.1, AC6.6 | unit | `min-role.decorator.spec.ts`: матриця 3×3, невідома роль / невідомий мінімум / `__proto__` → false; guard spec: невідома роль у membership → 403 |
| AC6.2, AC6.3, AC6.5 | e2e | `iso.e2e`: `?role=owner`, `x-role: owner`, `Cookie: role=owner` для member → 403 `Insufficient role` |
| AC7.1–AC7.4 | e2e + docs | `test/support/tenancy.ts` + `iso.e2e` + оновлений скіл `tenant-isolation` |
| NFR `Cache-Control` | e2e | `app.e2e-spec.ts`/`ws.e2e`: `no-store` на 200 і 404 |
| NFR Swagger | e2e | `/docs-json` містить обидва шляхи, `workspaceId` `format: uuid`, cookie-схему |
| CSRF | e2e | `ws.e2e`: `PATCH` з `Origin: https://evil.test` → 403 (не плутати з role-403), з дозволеним Origin → 200 |

## 7. Фікстура ізоляції і шаблон T1–T10 для CRM-007

### 7.1 `apps/api/test/support/tenancy.ts`

```ts
export type ActorName = 'ownerA' | 'adminA' | 'memberA' | 'ownerB' | 'outsider' | 'multi';
export interface Actor { name: ActorName; userId: string; email: string; access: string; refresh: string; cookie: string }
export interface TenantFixture {
  A: { id: string; name: string };
  B: { id: string; name: string };
  actors: Record<ActorName, Actor>;
  cleanup(): Promise<void>;             // видаляє лише свої workspaces і users (cascade)
}

/** Два воркспейси й шість акторів (AC7.1). Унікальні email на виклик → не залежить від порядку тестів. */
export async function createTenantFixture(server: App, prisma: PrismaService): Promise<TenantFixture>;

/** Єдине місце, що знає форму селектора (ADR 0004): `/v1/workspaces/${workspaceId}${path}` з cookie актора. */
export function workspaceRequest(server: App, actor: Actor | null, method: 'get'|'post'|'patch'|'put'|'delete',
                                 workspaceId: string, path = ''): request.Test;

/** Стандартна 404 відповідь guard-а: статус, error, message; повертає тіло без path/timestamp для порівнянь. */
export function expectWorkspaceNotFound(res: request.Response): Record<string, unknown>;
export function expectForbiddenRole(res: request.Response): void;           // 403 Insufficient role
export function expectUnauthorized(res: request.Response): void;            // 401 Authentication required

/** Знімок рядка для перевірки «не змінився» (T2/T3/T7): усі колонки, включно з updated_at. */
export async function snapshotWorkspace(prisma: PrismaService, id: string): Promise<unknown>;
export const MALFORMED_IDS: readonly string[];  // 'abc', '123', `'; DROP TABLE`, `${uuid}x`, …  (URL-кодувати при підстановці)
```

Побудова: `register()` з `test/support/auth.ts` для кожного актора (`<name>-<randomUUID()>@fixture.test`; дає cookie);
`A` = персональний воркспейс `ownerA` (перейменований у БД на `Workspace A`), `B` = персональний `ownerB`;
прямі записи `memberships`: `adminA`→A `admin`, `memberA`→A `member`, `multi`→A `owner`, `multi`→B `member`
(порядок створення фіксований — для AC1.2). Throttler у `createTestApp` за замовчуванням не блокує. Ціна — 6 реєстрацій
(argon2) ≈ 0.3–0.5 с: для read-only сценаріїв — `beforeAll`, для змінних — `beforeEach` або свіжий фікстур у тесті.
`cleanup()` + `resetDatabase()` у наявних наборах сумісні.

### 7.2 Шаблон для ресурсу (CRM-007 копіює; для воркспейсу — `iso.e2e`)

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

Для ресурсу є **дві** осі 404: чужий `workspaceId` (guard, `Workspace not found`) і чужий/невідомий/невалідний id
запису при власному `workspaceId` (сервіс, `<Resource> not found`). T1/T2/T3/T10 перевіряють обидві.

### 7.3 Зміни скілів (робить @backend-developer у цьому PR або @tech-writer наприкінці; мова — як у самих скілах, українська)

`.claude/skills/tenant-isolation/SKILL.md`:
1. «Правила коду»: додати ADR 0004 — маршрути ресурсів `/v1/workspaces/:workspaceId/<res>[/:id]`, контролер
   `@Controller('workspaces/:workspaceId/<res>')` + `@WorkspaceScoped()`, `@MinRole(...)` для admin/owner-дій,
   `@CurrentWorkspace()` → `ctx.workspaceId` у кожен `where`; `workspaceId` ніколи з body/query/заголовка.
2. Правило 4 уточнити: чужий воркспейс → 404 `Workspace not found` (guard); чужий/невідомий/**невалідний** id запису → 404
   `<Resource> not found` (сервіс; невалідний uuid параметра — 404, не 400: param-pipe «UUID або 404» з CRM-007).
3. Замінити блок «Обов'язковий набір e2e» на T1–T10 (§7.2) з посиланням на `test/support/tenancy.ts`
   (`createTenantFixture`, `workspaceRequest`, `expectWorkspaceNotFound`, `snapshotWorkspace`, `MALFORMED_IDS`) і
   `test/workspaces-isolation.e2e-spec.ts` як приклад.
4. Додати: тест-сторож `test/workspace-routes.e2e-spec.ts` автоматично покриває нові маршрути; воркспейс-контролери не
   виключати зі Swagger.
5. «Швидкий аудит»: пояснені винятки — `memberships` за `userId` (рівень користувача), `workspaces` за `id = ctx.workspaceId`.

`.claude/skills/api-contract/SKILL.md`: рядок «Воркспейс береться з auth-контексту… Обраний варіант фіксуй в ADR один
раз» замінити на «Воркспейс-скоупні ресурси — `/v1/workspaces/:workspaceId/<res>` (ADR 0004); список — конверт
`{ items }` (+ `total/limit/offset`, коли є пагінація)»; приклад таблиці `POST /v1/contacts` → `POST
/v1/workspaces/:workspaceId/contacts`; додати `Cache-Control: no-store`.

`.claude/skills/prisma-migration/SKILL.md` (одним рядком): «перейменування таблиць/колонок — перевір raw SQL
(`grep -rn '\$queryRaw\|\$executeRaw' apps/api/src`), Prisma його не валідує».

## 8. План задач

| # | Хто | Крок | Перевірка |
| --- | --- | --- | --- |
| 0 | DB | **Skipped** — міграції немає (§3) | — |
| 1 | BE | `common/uuid.ts` (+spec), `common/code-points.ts` (перенос, auth імпортує звідси), `common/advisory-locks.ts` | `pnpm test`, `typecheck` |
| 2 | BE | `MAX_OWNED_WORKSPACES` у `env.schema.ts` (+spec: дефолт 20, `0`/`abc`/`1.5`/`1001` → помилка) і `.env.example` | `pnpm test` |
| 3 | BE | `Cache-Control: no-store` middleware у `setupApp` (+ e2e-перевірка в `app.e2e-spec.ts`) | `pnpm test:e2e` |
| 4 | BE | `workspace-context.ts`, `min-role.decorator.ts`, `current-workspace.decorator.ts`, `workspace-membership.guard.ts`, `workspace-scoped.decorator.ts` + unit-спеки (guard з мок-Prisma і мок-Reflector: 401 без auth, 404 не-uuid без запиту в БД, 404 без membership, 403 нижча/невідома роль, контекст у нижньому регістрі) | `pnpm test` |
| 5 | BE | `workspaces.schemas.ts` + spec (BR1) | `pnpm test` |
| 6 | BE | `WorkspacesService` (§5) + unit-спек на мапінг (порожній `rows` → 409 з лімітом; `P2025` → 404) | `pnpm test` |
| 7 | BE | Контролери, `WorkspacesModule`, `AppModule`, Swagger | `pnpm build`, `/docs-json` |
| 8 | BE | `test/support/tenancy.ts`, `test/support/workspace-routes.ts` | — |
| 9 | BE | `test/integration/workspace-limit.int-spec.ts` (AC2.10, AC2.15) | `pnpm test:e2e` |
| 10 | BE | `test/workspaces.e2e-spec.ts`, `test/workspaces-isolation.e2e-spec.ts`, `test/workspace-routes.e2e-spec.ts` (§6) | `pnpm test:e2e` |
| 11 | BE / tech-writer | Оновлення скілів (§7.3) | рев'ю |
| 12 | BE | Усі п'ять перевірок: `build`, `typecheck`, `lint`, `test`, `test:e2e` | зелені |

Етап `@frontend-developer` / `@devops-engineer` — не потрібні (CI не змінюється: нова env-змінна має дефолт).

## 9. Ризики та альтернативи

| # | Ризик | Пом'якшення |
| --- | --- | --- |
| R1 | Забутий `@WorkspaceScoped()` на новому маршруті | Тест-сторож §4.2 (перебір OpenAPI) + самоперевірка сторожа; `@CurrentWorkspace()` без guard-а → 500, а не тихий `undefined` |
| R2 | CRM-027: batch-транзакція ліміту йде транзакційним шляхом adapter-pg | Без коду застосунку між операторами, lock мілісекунди; той самий клас, що вкладений `create` у register (прийнято в CRM-005 §3.4); `idle_in_transaction_session_timeout` 20 с звільняє lock, якщо клієнт «помер». Остаточно ризик закриє CRM-027 (обгортка адаптера) |
| R3 | Хтось змінить isolation level на RR/Serializable або злиє два оператори в один | Явний `isolationLevel: ReadCommitted` + коментар із посиланням на spike S1; `limit.int` (AC2.15) падає при регресії |
| R4 | Raw SQL розходиться зі схемою після перейменування колонок | `limit.int` + рядок у скілі `prisma-migration` (§7.3) |
| R5 | Невалідний uuid доходить до БД (P2007 → 500) | Перевірка форми в guard-і до запиту; unit-тест «Prisma не викликано» |
| R6 | 403 vs 404 розкриває існування воркспейсу | Membership перевіряється раніше за роль; один текст 404 для всіх випадків; тест рівності тіл і заголовків (AC3.5) |
| R7 | Список росте після CRM-032/033 | Конверт `{ items }` уже готовий до неламного додавання пагінації |
| R8 | Повільна фікстура (6 × argon2) | `beforeAll` для read-only; змінні сценарії — свіжий фікстур; унікальні email |
| R9 | Кінцевий `/` (`GET /v1/workspaces/`) | Задокументовано (§0): це список; тест у `ws.e2e` |
| R10 | `Cache-Control: no-store` на всіх відповідях прибирає кешування Swagger-статики | Прийнятно для dev-інструменту; бізнес-даних кешування не стосується |

**Розглянуті альтернативи:** заголовок `X-Workspace-Id`, серверний «поточний воркспейс», claim у токені, субдомен —
ADR 0004; окремий `RolesGuard` (дві вибірки або передача стану між guard-ами — без виграшу, один guard дає порядок
404 → 403 «з коробки»); глобальний membership-guard (неявний порядок `APP_GUARD`, §4.2); `ParseUUIDPipe` (400 замість
404); голий масив у списку (§0, п. 6); `PUT` (§0, п. 8); варіанти ліміту (§5.2).

## 10. ADR

- **ADR 0004 — Workspace selector in the path** (accepted, 2026-12-13): `docs/adr/0004-workspace-selector-in-path.md`.
- Пагінація (формат `{ items, total, limit, offset }` vs cursor) — ADR при першому використанні (CRM-007), не тут.
