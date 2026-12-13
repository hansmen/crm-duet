# CRM-005: Автентифікація (зріз 1) — register / login / me — Design

- **Автор:** @solution-architect, 2026-12-13
- **Вхід:** `brief.md`, `spec.md` (AC1.1–AC4.4, BR1–BR13), ADR 0001, ADR 0002, **ADR 0003 (accepted, варіант A)**,
  `apps/api/src/**`, `apps/api/prisma/schema.prisma`, рев'ю PR #5 (`docs/work/CRM-020-022-hardening/code-review.md`).
- **Скоуп:** лише зріз CRM-005. Refresh-ротація, reuse detection, logout, rate limit — CRM-023 (окремий PR).
- **Наступний етап:** @database-engineer (міграція) → @backend-developer.

Перевірено 2026-12-13 (`pnpm view`, у репо нічого не встановлено; Zod `prefault`/`transform`/`z.toJSONSchema` перевірено на встановленому zod): `@nestjs/jwt` 12.0.5 (peer `@nestjs/common ^12`,
залежить від `jsonwebtoken` 9.0.3), `@node-rs/argon2` 2.2.2 (prebuilt N-API, без install-скрипта), `@nestjs/throttler`
6.8.0 (для CRM-023). Spike на зібраному `dist` (NestJS 12.6.3, Express): невалідний JSON → 400, тіло > 100 KB → 413,
обидва в єдиному форматі `AllExceptionsFilter`; `app.enableCsrfProtection()` дає 403 у єдиному форматі на cross-origin
`POST` і пропускає запити без `Origin` та з довіреного origin.

## 0. Ключові рішення зрізу (коротко)

| # | Рішення | Чому |
| --- | --- | --- |
| D1 | **Таблиці `sessions` і `refresh_tokens` створюються вже в CRM-005**; register і login видають **обидві** cookie (`access_token`, `refresh_token`) | API з першого PR відповідає ADR 0003; `sid` у JWT посилається на реальний рядок; CRM-023 додає лише логіку й ендпойнти без міграції та без зміни контракту register/login; клієнти (Swagger/web) одразу отримують фінальний набір cookie. Ціна мізерна: +2 таблиці, +1 вкладений insert. Refresh-cookie до CRM-023 просто не використовується |
| D2 | Register = **один вкладений `prisma.user.create`** (user + membership + workspace + session + refresh token), без interactive `$transaction` | Атомарно (BR1), типізовано, одна точка мапінгу P2002 → 409; див. §8 R1 щодо `query_timeout` |
| D3 | Access-токен перевіряється **без** звернення до БД (guard); `me` читає user з БД і дає 401, якщо його немає | ADR 0003: stateless access; AC3.4 закривається в `me` |
| D4 | **Rehash-on-login — ні** в цьому зрізі | Параметри argon2 ще не змінювались; PHC-рядок їх зберігає, тож додати можна, коли зміняться. AC2.3 лишається суворим: хеш після login не змінюється |
| D5 | **Email-валідатор — `z.email()` Zod 4 (за замовчуванням)** після `normalizeEmail()`, max 254 | Практичний ASCII-шаблон: приймає `john.doe+crm@acme.test`, відхиляє `a@`, `a b@acme.test`, `x@localhost`, non-ASCII (`élodie@example.test` → 400; перевірено). IDN/Unicode-адреси — коли з'явиться підтвердження email (CRM-025) |
| D6 | **Ліміт тіла — стандартні 100 KB** body-parser у Nest 12 (явно не змінюємо) | Spike: > 100 KB → 413 `PAYLOAD_TOO_LARGE` у єдиному форматі, до валідації й хешування. 10 000-символьний пароль (AC1.20) < 100 KB → 400 від Zod |
| D7 | `app.enableCsrfProtection({ trustedOrigins: CORS_ORIGIN })` у `setupApp` вже в CRM-005 | Login/register — state-changing і ставлять cookie (login CSRF); ADR 0003 п.1 |
| D8 | Фіктивна argon2-верифікація для «email немає» і `passwordHash = null` | BR6/AC2.6: рівно одна `verify` з тими самими параметрами в усіх трьох випадках |

## 1. Огляд

Новий модуль `src/auth/`; зміни в `app.module.ts`, `setup-app.ts`, `config/env.schema.ts`, `prisma/prisma.service.ts`,
`health/health.controller.ts`, `prisma/schema.prisma` (+ міграція).

```
AuthController ──► AuthService ──► PrismaService (users, memberships, workspaces, sessions, refresh_tokens)
                     │  ├─► PasswordHasher  (@node-rs/argon2)
                     │  └─► TokenService    (@nestjs/jwt JwtService + node:crypto)
AccessTokenGuard (APP_GUARD, глобальний) ──► TokenService.verifyAccess
```

| Файл | Що в ньому |
| --- | --- |
| `src/auth/auth.module.ts` | `imports: [JwtModule.registerAsync(...)]`; providers: `AuthService`, `PasswordHasher`, `TokenService`, `{ provide: APP_GUARD, useClass: AccessTokenGuard }`; controllers: `AuthController` |
| `src/auth/auth.controller.ts` | `POST register`, `POST login`, `GET me` (`@Controller('auth')` → `/v1/auth/...`); cookie виставляє через `@Res({ passthrough: true })` і `setAuthCookies()` |
| `src/auth/auth.service.ts` | `register()`, `login()`, `me()`, приватний `authResultSelect` (спільний Prisma `select`) і мапер у `AuthResult` |
| `src/auth/password-hasher.ts` | `PasswordHasher`: `hash(pw)`, `verify(hash \| null, pw)` (з фіктивним хешем), `ARGON2_OPTIONS`; NFKC тут |
| `src/auth/token.service.ts` | `signAccess({ userId, sessionId })`, `verifyAccess(token)` → `{ userId, sessionId } \| null`, `newRefreshToken()` → `{ token, hash }`, `hashRefreshToken(token)` (знадобиться CRM-023) |
| `src/auth/auth-cookies.ts` | Константи `ACCESS_COOKIE = 'access_token'`, `REFRESH_COOKIE = 'refresh_token'`, `REFRESH_COOKIE_PATH = '/v1/auth'`; `setAuthCookies(res, {...}, config)`; `clearAuthCookies(res)` (для CRM-023) |
| `src/auth/access-token.guard.ts` | Глобальний guard: `@Public()` → пропуск; інакше cookie → `verifyAccess` → `req.auth = { userId, sessionId }`, інакше `UnauthorizedException('Authentication required')` |
| `src/auth/public.decorator.ts` | `IS_PUBLIC_KEY`, `Public = () => SetMetadata(IS_PUBLIC_KEY, true)` |
| `src/auth/current-auth.decorator.ts` | `CurrentAuth` — `createParamDecorator` → `req.auth` (тип `AuthContext { userId: string; sessionId: string }`) |
| `src/auth/auth.schemas.ts` | Zod: `RegisterBody`, `LoginBody`, `AuthResult` (+ `codePoints()` helper) |
| `src/auth/*.spec.ts` | unit-тести поруч із кодом (§5) |

Без `@nestjs/passport` (ADR 0003 п.5).

## 2. API-контракт

| Метод | Шлях | Auth | Запит | Відповідь | Помилки |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/auth/register` | `@Public()` | `RegisterBody` | **201** `AuthResult` + `Set-Cookie` ×2 | 400, 403 (CSRF), 409, 413, 500 |
| POST | `/v1/auth/login` | `@Public()` | `LoginBody` | **200** `AuthResult` + `Set-Cookie` ×2 (`@HttpCode(200)`) | 400, 401, 403 (CSRF), 413 |
| GET | `/v1/auth/me` | cookie `access_token` | — | **200** `AuthResult` | 401 |

Помилки — завжди `{ statusCode, error, message, path, timestamp }`. Тексти `message`:
- 409: `Email is already registered`;
- 401 login (усі три випадки BR6): `Invalid credentials`;
- 401 guard і `me` (немає/зіпсована/прострочена cookie, видалений user): `Authentication required`;
- 400 Zod: масив `"<поле>: <повідомлення>"` (формат `StandardSchemaValidationPipe`);
- 500: `Internal server error` (деталі лише в лог, без аргументів запиту — див. `errorFormat`, §3.3).

`POST /v1/auth/me` → 404 (Nest, маршруту немає), AC3.9.

### 2.1 Zod-схеми (`src/auth/auth.schemas.ts`)

```ts
import { z } from 'zod';
import { normalizeEmail } from '../common/normalize-email.js';

/** Password length in Unicode code points (an emoji counts as 1), BR3. */
export const codePoints = (s: string): number => [...s].length;

// BR2: normalize first, then check the format (Zod 4 default email pattern, ASCII), max 254.
const Email = z.string().transform(normalizeEmail).pipe(z.email().max(254));

// BR3: 10..128 code points, never trimmed. `.max(512)` is a cheap UTF-16 bound before counting code points.
const NewPassword = z
  .string()
  .max(512, 'must be at most 128 characters')
  .refine((p) => codePoints(p) >= 10, 'must be at least 10 characters')
  .refine((p) => codePoints(p) <= 128, 'must be at most 128 characters');

// AC2.7: on login only "non-empty, ≤ 128"; a short password is a 401, not a 400.
const AnyPassword = z
  .string()
  .min(1, 'must not be empty')
  .max(512, 'must be at most 128 characters')
  .refine((p) => codePoints(p) <= 128, 'must be at most 128 characters');

// `.prefault({})`: a missing body is parsed as {} so the 400 names both fields (AC1.12).
// z.object strips unknown keys (spec decision 4, AC1.21).
export const RegisterBody = z.object({ email: Email, password: NewPassword }).prefault({});
export type RegisterBody = z.infer<typeof RegisterBody>;
export const LoginBody = z.object({ email: Email, password: AnyPassword }).prefault({});
export type LoginBody = z.infer<typeof LoginBody>;

export const AuthResult = z.object({
  user: z.object({ id: z.uuid(), email: z.string(), createdAt: z.iso.datetime() }),
  workspaces: z.array(
    z.object({ id: z.uuid(), name: z.string(), role: z.enum(['owner', 'admin', 'member']) }),
  ),
});
export type AuthResult = z.infer<typeof AuthResult>;
```

Примітки для backend:
- Пароль **не** trim-иться і не обрізається; NFKC застосовує `PasswordHasher`, довжина рахується **до** NFKC (BR3).
- `.prefault({})` — Zod 4 (на відміну від `.default()` значення проходить валідацію). Тіло `null` відхиляє вже
  body-parser (strict JSON) з 400. Якщо `prefault` заважатиме Swagger-генерації, альтернатива — `z.preprocess((v) => v ?? {}, ...)`.
- Swagger: `@Body({ schema: RegisterBody })` Nest Swagger 12 підхоплює як Standard Schema; відповіді —
  `@ApiResponse({ status, standardSchema: AuthResult })` (або `@ApiCreatedResponse`/`@ApiOkResponse` з тим самим).
  `me` — `@ApiCookieAuth('access_token')`. Перевірити, що `/docs-json` містить три шляхи й схеми тіла; якщо конвертер
  за замовчуванням не дає схему для `transform/pipe`, передати `standardSchemaConverter` з `z.toJSONSchema(schema, { io })`
  у `SwaggerModule.createDocument`.

### 2.2 Приклади

```http
POST /v1/auth/register
Content-Type: application/json

{ "email": "  Alice@ACME.test ", "password": "correct horse battery" }
```
```http
HTTP/1.1 201 Created
Set-Cookie: access_token=<jwt>; Max-Age=900; Path=/; Expires=...; HttpOnly; SameSite=Lax
Set-Cookie: refresh_token=<43 chars base64url>; Max-Age=2592000; Path=/v1/auth; Expires=...; HttpOnly; SameSite=Strict

{ "user": { "id": "0b6f…", "email": "alice@acme.test", "createdAt": "2026-12-13T10:00:00.000Z" },
  "workspaces": [ { "id": "7c1e…", "name": "Personal workspace", "role": "owner" } ] }
```
(у production до обох cookie додається `Secure`).

### 2.3 Cookie

| Cookie | Вміст | HttpOnly | Secure | SameSite | Path | Max-Age | Domain |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `access_token` | HS256 JWT `{ sub, sid, iat, exp }` | так | `NODE_ENV === 'production'` | `Lax` | `/` | `JWT_ACCESS_TTL` | не задається (host-only) |
| `refresh_token` | 32 випадкові байти, base64url | так | `NODE_ENV === 'production'` | `Strict` | `/v1/auth` | `JWT_REFRESH_TTL` (до `sessions.expires_at`) | не задається |

- `Secure` керується конфігурацією через `NODE_ENV` (BR9): dev/test на `http://localhost` працюють, production —
  лише HTTPS. Окремої env-змінної не вводимо.
- `Path=/v1/auth` — refresh-cookie не йде на бізнес-маршрути; вона потрапляє лише на `/v1/auth/*` (login/register/me
  її ігнорують, у CRM-023 її читають `refresh` і `logout`).
- Express: `res.cookie(name, value, { httpOnly: true, secure, sameSite: 'lax' | 'strict', path, maxAge: ms })`.
- Cookie ставляться **лише** після успішного запису в БД; при 400/401/409/500 `Set-Cookie` відсутній (BR9).
- Токени ніколи не потрапляють у тіло відповіді й у логи.

### 2.4 JWT

- `JwtModule.registerAsync({ inject: [ConfigService], useFactory })`: `secret = JWT_ACCESS_SECRET`,
  `signOptions: { algorithm: 'HS256', expiresIn: JWT_ACCESS_TTL /* секунди, number */ }`,
  `verifyOptions: { algorithms: ['HS256'] }` (pin `alg`, ніяких `none`/RS*).
- Payload: `{ sid }` + `subject: userId` (→ `sub`). Без email/ролей/воркспейсів (ADR 0003 п.6).
- `verifyAccess`: `jwtService.verifyAsync` у `try/catch` → будь-яка помилка (`TokenExpiredError`, `JsonWebTokenError`)
  дає `null`; потім Zod-перевірка форми payload (`sub`, `sid` — UUID). Повертає `{ userId, sessionId } | null`.
- Refresh: `token = randomBytes(32).toString('base64url')`;
  `hash = createHmac('sha256', JWT_REFRESH_SECRET).update(token).digest('hex')` (64 hex-символи). У БД — лише `hash`.

## 3. Модель даних, конфігурація, транзакції

### 3.1 Prisma-міграція `add_auth_sessions` (ТЗ для @database-engineer)

| Таблиця | Поле | Тип | Null | Default | Обмеження |
| --- | --- | --- | --- | --- | --- |
| `sessions` | `id` | uuid | ні | `gen_random_uuid()` | PK |
| | `user_id` | uuid | ні | — | FK → `users.id` **ON DELETE CASCADE** |
| | `created_at` | timestamptz(3) | ні | `now()` | |
| | `expires_at` | timestamptz(3) | ні | — (сервіс: `now + JWT_REFRESH_TTL`) | абсолютний строк життя сімейства |
| | `revoked_at` | timestamptz(3) | так | null | заповнює CRM-023 (logout / reuse) |
| `refresh_tokens` | `id` | uuid | ні | `gen_random_uuid()` | PK |
| | `session_id` | uuid | ні | — | FK → `sessions.id` **ON DELETE CASCADE** |
| | `token_hash` | varchar(64) | ні | — | **UNIQUE** (HMAC-SHA256 hex) |
| | `created_at` | timestamptz(3) | ні | `now()` | |
| | `used_at` | timestamptz(3) | так | null | CRM-023: умовний `UPDATE … WHERE used_at IS NULL` |

- Індекси: `sessions(user_id)` (каскад, майбутній «вийти всюди»); `refresh_tokens(session_id)` (відкликання
  сімейства); `refresh_tokens(token_hash)` — через UNIQUE.
- Немає `workspace_id` (ADR 0003: auth-таблиці user-scoped, як `users`). Немає `updated_at`: рядки незмінні, крім
  одноразових `revoked_at`/`used_at`.
- У refresh-токена немає власного `expires_at`: він живе до `sessions.expires_at` (ротація не продовжує сімейство).
- `users` → додається зворотне поле `sessions Session[]`; `users` у БД не змінюється.
- Конвенції ADR 0002: snake_case через `@map`/`@@map`, `Timestamptz(3)`, `dbgenerated("gen_random_uuid()")`; міграція
  через `pnpm db:migrate:dev --name add_auth_sessions`, перевірити `migration.sql` (лише `CREATE TABLE`/`INDEX`/FK, без
  DROP), `pnpm db:drift` зелений.

```prisma
model Session {
  id            String         @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId        String         @map("user_id") @db.Uuid
  user          User           @relation(fields: [userId], references: [id], onDelete: Cascade)
  createdAt     DateTime       @default(now()) @map("created_at") @db.Timestamptz(3)
  // Absolute lifetime of the refresh-token family: login + JWT_REFRESH_TTL; rotation never extends it.
  expiresAt     DateTime       @map("expires_at") @db.Timestamptz(3)
  revokedAt     DateTime?      @map("revoked_at") @db.Timestamptz(3)
  refreshTokens RefreshToken[]

  @@index([userId])
  @@map("sessions")
}

model RefreshToken {
  id        String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  sessionId String    @map("session_id") @db.Uuid
  session   Session   @relation(fields: [sessionId], references: [id], onDelete: Cascade)
  // HMAC-SHA256(JWT_REFRESH_SECRET, token), hex. The token itself is never stored.
  tokenHash String    @unique @map("token_hash") @db.VarChar(64)
  createdAt DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  usedAt    DateTime? @map("used_at") @db.Timestamptz(3)

  @@index([sessionId])
  @@map("refresh_tokens")
}
```

Тестова підтримка: `resetDatabase()` у `apps/api/test/support/db.ts` — додати `sessions, refresh_tokens` у
`TRUNCATE` явно (каскад їх і так зачепить, але явність краща). Сид не змінюється (сид-користувачі без сесій).
Прибирання прострочених сесій — поза скоупом (кандидат у бекло́г після CRM-023).

### 3.2 Конфігурація (`src/config/env.schema.ts`)

Змінні вже є; посилюємо валідацію:

```ts
/** "900", "15m", "30d" → seconds. Units: s, m, h, d. */
const duration = (min: number, max: number) =>
  z.string().regex(/^\d+[smhd]?$/, 'must be a duration like 15m, 12h or 30d')
    .transform(toSeconds)
    .pipe(z.number().int().min(min).max(max));

JWT_ACCESS_TTL: duration(60, 3600).default('15m'),          // 1 min … 1 h
JWT_REFRESH_TTL: duration(3600, 90 * 86400).default('30d'),  // 1 h … 90 d
```
+ `superRefine` на рівні об'єкта: `JWT_ACCESS_TTL < JWT_REFRESH_TTL`; `JWT_ACCESS_SECRET !== JWT_REFRESH_SECRET`.
+ `CORS_ORIGIN`: кожен елемент після `split(',').map(trim)` — валідний origin (`new URL(o).origin === o`), інакше
  `enableCsrfProtection` впаде на старті з менш зрозумілою помилкою.
- Тип `Env['JWT_ACCESS_TTL']` стає `number` (секунди); `setAuthCookies` множить на 1000 для `maxAge`.
- Повідомлення помилок не відлунюють значень (як `postgresUrl`). Існуючі перевірки (≥ 32 символи, `replace_me` у
  production) лишаються. Оновити `env.schema.spec.ts`. `.env.example` і CI не змінюються (значення `15m`/`30d` валідні).

### 3.3 PrismaService

- `POOL_OPTIONS` += `idle_in_transaction_session_timeout: 20_000` (pg передає його як параметр сесії PostgreSQL): якщо
  клієнт «помер» посеред транзакції, сервер сам закриє її й звільнить блокування (напр. незакомічений unique email не
  блокуватиме наступну реєстрацію). Значення > `query_timeout` (15 с). Додати в тест інваріантів `POOL_OPTIONS`.
- `errorFormat: 'minimal'` у `super({ adapter, errorFormat: 'minimal' })`: повідомлення помилок Prisma без code frame і
  аргументів виклику, щоб `AllExceptionsFilter` не залогував `passwordHash` при 500 (AC1.22). Тест AC1.22 це перевіряє.

### 3.4 Транзакції і ризик `query_timeout` з рев'ю PR #5

Перевірено в `@prisma/adapter-pg` 7.10.1 (`dist/index.mjs`, `PrismaPgAdapter.startTransaction` / `PgTransaction`):
**усі** види транзакцій Prisma — interactive `$transaction(async tx => …)`, batch `$transaction([...])` і неявна
транзакція вкладеного запису (`create` з `create` усередині) — беруть окремий клієнт `pool.connect()` і після
`COMMIT`/`ROLLBACK` викликають `client.release()` **без помилки**. А `pg` після `query_timeout` лишає сокет відкритим
(`_queryable = true`), тож `pg-pool` поверне такий клієнт у пул. Отже **batch чи nested-write ризик не обходять** — він
у адаптері, не в API Prisma.

Рішення:
1. **Register і login — один вкладений `create`**, без interactive-транзакцій: немає коду застосунку між запитами,
   транзакція коротка, менше вікно; вкладений запис атомарний (BR1) і типізований.
2. `idle_in_transaction_session_timeout` (§3.3) захищає БД від «завислої» транзакції.
3. Залишковий ризик обмежений і самовиліковний: «завислий» клієнт, виданий наступному запиту, змусить той запит чекати
   до власного `query_timeout`; поза транзакцією адаптер іде через `pool.query`, який робить `release(err)` і знищує
   клієнт. Тобто максимум один зайвий невдалий запит на такий клієнт, лише при «чорній дірі» в мережі
   (`statement_timeout` на живому з'єднанні повертає звичайну помилку, сокет не зависає).
4. Single-statement SQL (CTE `WITH … INSERT … RETURNING`) через `$queryRaw` справді обійшов би транзакційний шлях,
   але втрачає типізацію й мапінг P2002 (ADR 0002: raw-помилки приходять як P2010) — відхилено.
5. Рекомендую оркестратору завести tech-тікет: «adapter-pg: знищувати клієнт транзакції після помилки
   `query_timeout`» (обгортка над `PrismaPg`/issue upstream) — не блокує CRM-005.

### 3.5 Алгоритми сервісу

**register(body)**
1. `hash = await hasher.hash(body.password)` (NFKC → argon2id).
2. `refresh = tokens.newRefreshToken()`; `expiresAt = now + JWT_REFRESH_TTL`.
3. Один запит:
   ```ts
   prisma.user.create({
     data: {
       email: body.email,               // already normalized by the schema
       passwordHash: hash,
       memberships: { create: { role: 'owner', workspace: { create: { name: 'Personal workspace' } } } },
       sessions: { create: { expiresAt, refreshTokens: { create: { tokenHash: refresh.hash } } } },
     },
     select: { ...authResultSelect, sessions: { select: { id: true } } },
   });
   ```
   `Prisma.PrismaClientKnownRequestError` з `code === 'P2002'` → `ConflictException('Email is already registered')`
   (покриває дубль, інший регістр через citext, гонку AC1.11). Існуючий user ніколи не оновлюється (`create`, не
   `upsert`) — AC1.9/AC1.10/AC4.4.
4. `access = await tokens.signAccess({ userId, sessionId })`; cookie; 201 `AuthResult`.

**login(body)**
1. `user = prisma.user.findUnique({ where: { email }, select: { id: true, passwordHash: true } })`.
2. `ok = await hasher.verify(user?.passwordHash ?? null, body.password)` — **рівно один** виклик (AC2.6).
3. `if (!user || !user.passwordHash || !ok) throw new UnauthorizedException('Invalid credentials')`.
4. `prisma.session.create({ data: { userId, expiresAt, refreshTokens: { create: { tokenHash } } }, select: { id: true } })`.
5. `AuthResult` через `me(userId)`; cookie; 200. Хеш пароля не переписується (D4). Попередні сесії не чіпаються (AC2.9).

**me(userId)** — `prisma.user.findUnique({ where: { id }, select: authResultSelect })`; `null` → `UnauthorizedException('Authentication required')`.

```ts
const authResultSelect = {
  id: true, email: true, createdAt: true,
  memberships: {
    select: { role: true, workspace: { select: { id: true, name: true } } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],   // BR7, AC3.7
  },
} satisfies Prisma.UserSelect;
```
Мапер → `{ user: { id, email, createdAt: createdAt.toISOString() }, workspaces: [{ id, name, role }] }` — лише ці ключі
(AC3.5).

**PasswordHasher**
- `ARGON2_OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 }` (ADR 0003). `algorithm` **не** передавати і
  `Algorithm` не імпортувати: це ambient `const enum`, а в `tsconfig` `isolatedModules: true`; за замовчуванням —
  Argon2id (unit-тест перевіряє префікс `$argon2id$v=19$m=19456,t=2,p=1$`).
- Конструктор приймає опції (DI-токен або `new PasswordHasher(cheap)` у unit-тестах). e2e — production-параметри
  (≈ 40–90 мс на хеш; прийнятно).
- `onModuleInit`: `this.dummyHash = await hash(randomBytes(32).toString('hex'), opts)` — один раз на старті, щоб перший
  «невідомий email» не робив два argon2-виклики (timing).
- `verify(stored, pw)`: `argon2.verify(stored ?? this.dummyHash, pw.normalize('NFKC'))`; для фіктивного хеша результат
  завжди ігнорується (сервіс однаково повертає 401). Пошкоджений хеш у БД → `false` (catch), без логування значення.

**AccessTokenGuard**
- `Reflector.getAllAndOverride(IS_PUBLIC_KEY, [handler, class])` → `true` пропускає.
- Інакше: `req.cookies?.access_token` (рядок) → `verifyAccess` → `null` ⇒ 401 `Authentication required`.
- `@Public()` отримують: `HealthController` (клас), `AuthController.register`, `AuthController.login`. Swagger UI
  (`/docs`, `/docs-json`) — middleware, guard його не зачіпає (e2e `serves the OpenAPI document` має лишатися зеленим).

### 3.6 `setupApp`

```ts
const origins = config.get('CORS_ORIGIN', { infer: true }).split(',').map((o) => o.trim());
app.use(helmet());
app.use(cookieParser());
app.enableCors({ origin: origins, credentials: true });
app.enableCsrfProtection({ trustedOrigins: origins });   // Nest ≥ 12.1; 403 through AllExceptionsFilter
```
e2e-тести через supertest не шлють `Origin` — проходять. Окремі e2e на CSRF — §5.

## 4. Авторизація та ізоляція

- Ідентичність — лише `userId` (`sub`) і `sessionId` (`sid`) з access-токена. Воркспейс/роль у токені немає; CRM-006
  визначає активний воркспейс і перевіряє membership у БД.
- `me` не приймає параметрів; повертає лише членства `userId` з токена (AC3.6, BR13).
- `sessions`/`refresh_tokens` — без `workspace_id` (ADR 0003); тест ізоляції для них — «user A не бачить даних B через
  `me`» (AC3.6).
- Видалений user: каскадом зникають його сесії й членства; access-токен формально валідний ≤ 15 хв, але `me` → 401
  (AC3.4), а бізнес-маршрути CRM-006 відмовлять через відсутність membership.

## 5. Мапінг AC → тести

Рівні: **unit** — `src/**/*.spec.ts` (`pnpm test`, без БД); **int** — `test/integration/*.int-spec.ts` (тестова БД);
**e2e** — `test/*.e2e-spec.ts` (HTTP + тестова БД). Файли:
`test/auth-register.e2e-spec.ts`, `test/auth-login.e2e-spec.ts`, `test/auth-me.e2e-spec.ts`, `test/auth-security.e2e-spec.ts`
(CSRF, логи, сид-акаунти), `test/integration/auth-register.int-spec.ts`, unit: `auth.schemas.spec.ts`,
`password-hasher.spec.ts`, `token.service.spec.ts`, `access-token.guard.spec.ts`, `auth.service.spec.ts`,
`auth-cookies.spec.ts`, `config/env.schema.spec.ts`, `prisma/prisma.service.spec.ts`.

| AC | Рівень | Де / як |
| --- | --- | --- |
| AC1.1 | e2e | register → 201, форма `AuthResult` (`AuthResult.parse(body)`), `Personal workspace`/`owner` |
| AC1.2 | e2e | після AC1.1 лічильники й id у БД через `createTestPrisma()` |
| AC1.3 | e2e | `Set-Cookie` містить `access_token=…; HttpOnly` і `refresh_token=…; Path=/v1/auth; HttpOnly; SameSite=Strict`; `request.agent` → `me` 200 той самий id |
| AC1.4 | e2e + unit | БД: `password_hash` починається з `$argon2id$`, ≠ і не містить пароль; unit `password-hasher.spec` — префікс і параметри |
| AC1.5 | e2e | серіалізовані тіло + заголовки (крім значень cookie) не містять `passwordHash`, `password_hash`, `$argon2`, пароля; тіло без токенів |
| AC1.6 | e2e | два register → різні workspace id, 2 memberships, без перехресних зв'язків |
| AC1.7 | e2e + unit | `"  Alice@ACME.test "` → `alice@acme.test`; unit `auth.schemas.spec` для `Email` |
| AC1.8 | e2e | `ALICE@Acme.Test` → 409, лічильники без змін |
| AC1.9 | e2e | 409, `message = 'Email is already registered'`, без `Set-Cookie`, хеш до/після рівний |
| AC1.10 | e2e | сид-подібний user з `passwordHash = null` (створити в тесті) → 409, хеш `null`, потім login → 401 |
| AC1.11 | int | `Promise.all` двох `AuthService.register` (і/або HTTP) з `race@`/`RACE@` → один 201, один `ConflictException`; 1/1/1 рядків |
| AC1.12 | e2e + unit | без тіла / `{}` → 400, `message` згадує `email` і `password`; `null` → 400 (body-parser) |
| AC1.13 | e2e | тіло `{` → 400 у єдиному форматі |
| AC1.14 | unit + e2e | unit — увесь список значень `email`, включно з 255 символами; e2e — 2–3 представники |
| AC1.15 | unit + e2e | типи й 9 символів → 400 з `password` |
| AC1.16 | e2e | 10 → 201, 128 → 201 і login 200, 129 → 400 і spy хешера: 0 викликів |
| AC1.17 | e2e | пароль із крайніми пробілами: login тим самим → 200, без пробілів → 401 |
| AC1.18 | unit + e2e | `codePoints`; 9 code points з емодзі (≥ 10 UTF-16) → 400; unicode-пароль register/login |
| AC1.19 | unit + e2e | NFC при register, NFD при login → 200; unit `PasswordHasher.verify` NFC/NFD |
| AC1.20 | e2e | 10 000 символів → 400 і spy `PasswordHasher.hash` 0 викликів; тіло 200 KB → 413 у єдиному форматі |
| AC1.21 | e2e | зайві поля → 201, id з БД ≠ id з тіла, `owner`, `Personal workspace`, хеш від `password` |
| AC1.22 | e2e | spy на `Logger.prototype.*` і `process.stdout.write`/`stderr.write` під час AC1.9–AC1.21 і AC1.23 → немає пароля/`$argon2` |
| AC1.23 | int + e2e | у тесті `CREATE TRIGGER … BEFORE INSERT ON memberships` (і окремо `ON workspaces`) з `RAISE EXCEPTION`; register → 500 без деталей і без `Set-Cookie`; лічильники users/workspaces/memberships/sessions незмінні; `DROP TRIGGER` в `afterEach`; повтор → 201 |
| AC2.1 | e2e | login → 200, `AuthResult`, обидві cookie, `me` 200 |
| AC2.2 | e2e | `"  ALICE@Acme.Test "` → 200, той самий id |
| AC2.3 | e2e | лічильники users/workspaces/memberships і `password_hash` незмінні (D4); `sessions` +1 — очікувано |
| AC2.4 | e2e | три випадки → 401, тіла рівні без `timestamp`, без `Set-Cookie`, однаковий набір заголовків (крім `date`, `content-length`) |
| AC2.5 | e2e | user з `null`-хешем × паролі `""`?, `"null"`, `"undefined"`, довгий → 401 (порожній `""` → 400 за AC2.7 — очікувано) |
| AC2.6 | unit | `auth.service.spec`: мок Prisma + spy `PasswordHasher.verify` → рівно 1 виклик у трьох випадках, для двох — з `null` (фіктивний хеш); `password-hasher.spec`: `verify(null, …)` використовує dummy з тими самими параметрами |
| AC2.7 | unit + e2e | `LoginBody`: `{}`, не-рядки, `""`, 129 code points → 400; 5 символів → 401 (e2e) |
| AC2.8 | e2e | однакова невалідна форма для існуючого й неіснуючого email → однакові 400-тіла |
| AC2.9 | e2e | login двічі через `agent` → обидва 200, нові cookie, `me` 200 |
| AC2.10 | e2e | як AC1.5/AC1.22 для login (успіх і невдача) |
| AC3.1 | e2e | `me` після register і після login → 200, значення = БД |
| AC3.2 | e2e | без cookie → 401 `UNAUTHORIZED`, `Authentication required`, без `Set-Cookie` |
| AC3.3 | e2e + unit | порожня, сміття, змінений підпис, `alg: none`, прострочений (підписати з `exp` у минулому тим самим секретом), чужий секрет → однакові 401; unit `token.service.spec`/`access-token.guard.spec` |
| AC3.4 | e2e | login → `DELETE` user у БД → `me` 401 |
| AC3.5 | e2e | ключі верхнього рівня рівно `user`, `workspaces`; `user` рівно `id`, `email`, `createdAt` |
| AC3.6 | e2e | два користувачі з власними agent-ами → кожен бачить лише свій воркспейс |
| AC3.7 | e2e | додати membership `member` у WX через Prisma → 2 елементи, порядок за `created_at`, потім `id` |
| AC3.8 | e2e | лічильники/`updated_at` незмінні після `me` |
| AC3.9 | e2e | `POST /v1/auth/me` → 404 у єдиному форматі |
| AC4.1 | e2e | `pnpm db:seed`-еквівалент (функція сиду з `prisma/seed-data.ts` проти тестової БД) × 5 паролів → 401, без cookie |
| AC4.2 | e2e | register для 5 сид-email → 409; усі хеші `null`; workspaces/memberships = 2/6 |
| AC4.3 | e2e | `me` без cookie → 401 |
| AC4.4 | review + e2e | AC1.9, AC1.10, AC4.2; у коді `user.update` з `passwordHash` відсутній |
| ADR: CSRF | e2e | `POST /v1/auth/login` з `Origin: https://evil.test` + `Sec-Fetch-Site: cross-site` → 403, без `Set-Cookie`; з `Origin` з `CORS_ORIGIN` → проходить; без `Origin` → проходить |
| ADR: guard | e2e | `/health`, `/ready`, `/docs-json` → 200 без cookie (наявні тести лишаються зеленими) |
| Env | unit | `env.schema.spec`: `15m`→900, `30d`→2592000, `abc`/`0m`/`2h` для access → помилка; access ≥ refresh → помилка; однакові секрети → помилка; невалідний `CORS_ORIGIN` → помилка |
| Pool | unit | `prisma.service.spec`: `idle_in_transaction_session_timeout` > `query_timeout`; `errorFormat: 'minimal'` |

Примітка до AC2.5: `""` на login — це 400 (AC2.7 має пріоритет: порожній рядок — помилка форми). Тест має очікувати 400
для `""` і 401 для решти; QA варто підтвердити це тлумачення з BA (не блокер).

## 6. План задач

Кожен крок закінчується зеленими `pnpm build`, `typecheck`, `lint`, `test` (і `test:e2e`, де є БД-зміни).

1. **[DB] @database-engineer** — моделі `Session`, `RefreshToken` + `User.sessions` у `schema.prisma` за §3.1; міграція
   `add_auth_sessions`; перевірити `migration.sql`; `pnpm db:test:migrate`, `pnpm db:drift`; `resetDatabase()` +
   `sessions, refresh_tokens`; int-тест у `test/integration/schema.int-spec.ts`: FK/каскад (видалення user видаляє
   сесії й токени), UNIQUE `token_hash`.
2. **[BE] конфіг і пул** — `env.schema.ts` (§3.2) + spec; `POOL_OPTIONS.idle_in_transaction_session_timeout`,
   `errorFormat: 'minimal'` (§3.3) + spec.
3. **[BE] залежності** — `pnpm --filter @crm/api add -E @nestjs/jwt@12.0.5 @node-rs/argon2@2.2.2`; переконатися, що
   `pnpm install` не пише «Ignored build scripts» для них, lockfile містить платформні optional-пакети.
4. **[BE] `PasswordHasher`** + `password-hasher.spec.ts` (префікс/параметри, verify true/false, NFKC, dummy, пошкоджений хеш).
5. **[BE] `TokenService`, `auth-cookies.ts`** + spec (підпис/перевірка, прострочений, чужий секрет, `alg`, форма payload;
   HMAC-хеш 64 hex; атрибути cookie для `production`/`development`).
6. **[BE] `AccessTokenGuard`, `@Public()`, `@CurrentAuth()`**, `APP_GUARD` в `AuthModule`; `@Public()` на
   `HealthController`; spec guard-а. Наявні e2e (`/health`, `/ready`, `/docs-json`, 404) зелені.
7. **[BE] `auth.schemas.ts`** + spec (AC1.12–AC1.19, AC2.7).
8. **[BE] `AuthService` + `AuthController`** (register/login/me, §3.5), Swagger-декоратори; `auth.service.spec.ts` (AC2.6, мапінг P2002).
9. **[BE] `setupApp`: `enableCsrfProtection`** (§3.6).
10. **[BE] e2e/int-тести** за §5 (register, login, me, security, атомарність через тригери, гонка).
11. **[BE] Документація коду** — `.env.example` без змін; коротко в README розділ «Auth» (cookie, Swagger: як залогінитись
    у Swagger UI — `POST /v1/auth/login` у тому ж origin ставить cookie) — або передати @tech-writer.

Залежності кроків: 1 → 8/10; 2 → 5; 3 → 4, 5; 4–7 → 8 → 9 → 10.

## 7. Нові залежності

| Пакет | Навіщо | Альтернатива `@nestjs/*` |
| --- | --- | --- |
| `@nestjs/jwt` 12.0.5 (exact pin) | підпис/перевірка HS256 access-токена, DI-інтеграція | `@nestjs/authentication` (`JwtSigner`/`JwtVerifier`) — відхилено в ADR 0003 (варіант B, bearer-орієнтований, 1.0.0) |
| `@node-rs/argon2` 2.2.2 (exact pin) | Argon2id | first-party argon2 немає; scrypt `@nestjs/authentication` / `node:crypto` — фолбек (ADR 0003) |

`@nestjs/throttler` — у CRM-023, не тут.

## 8. Ризики та альтернативи

| # | Ризик | Мітигація |
| --- | --- | --- |
| R1 | adapter-pg повертає клієнт у пул після `query_timeout` у транзакції (рев'ю PR #5) | §3.4: вкладений запис без interactive-транзакцій, `idle_in_transaction_session_timeout`, самовиліковність; рекомендований tech-тікет |
| R2 | Prisma-помилка при 500 логує аргументи (хеш) | `errorFormat: 'minimal'` + тест AC1.22 |
| R3 | Swagger не згенерує схему для Zod `transform`/`pipe`/`prefault` | Перевірка `/docs-json` у кроці 8; `standardSchemaConverter` з `z.toJSONSchema(…, { io: 'input' })` |
| R4 | Час e2e через argon2 (production-параметри) | ≈ 40–90 мс/хеш; якщо `test:e2e` стане помітно довшим — DI-опції хешера для `NODE_ENV=test` (`memoryCost` 4096, `timeCost` 1), алгоритм той самий (spec НФВ дозволяє) |
| R5 | Access-токен діє ≤ 15 хв після видалення user / (у CRM-023) logout | Прийнято в ADR 0003; `me` і membership-guard CRM-006 читають БД |
| R6 | Refresh-cookie видається, але до CRM-023 її нема де використати | Свідомо (D1); CRM-023 іде наступним |
| R7 | Сесії накопичуються (кожен login — новий рядок) | Обсяг мізерний; прибирання — бекло́г після CRM-023 |
| R8 | Enumeration через 409 на register | Відома межа (brief/spec) до CRM-025; rate limit — CRM-023 |
| R9 | `Secure` прив'язаний до `NODE_ENV=production`: staging по HTTP з `production` не отримає cookie | Документувати: production лише за HTTPS |
| R10 | Тригери AC1.23 у тестовій БД можуть залишитись після падіння тесту | `afterEach` з `DROP TRIGGER IF EXISTS`; `db:drift` у CI іде до тестів |

Розглянуті альтернативи: interactive `$transaction` для register (більше коду, той самий ризик R1); окремий login після
register (spec обрав автологін); видавати лише access-cookie в CRM-005 і додати refresh у CRM-023 (змінює контракт
login/register і вимагає міграції в CRM-023 — відхилено, D1); перевірка `sid` у guard-і на кожному запиті (ADR 0003 —
ні); `@nestjs/passport` (ні).

## 9. ADR

- ADR 0003 `docs/adr/0003-authentication-sessions.md` — **accepted** (варіант A, рішення власника проєкту 2026-12-13).
- Нового ADR не потрібно: §3.4 (транзакції) — локальне рішення в межах ADR 0002.
