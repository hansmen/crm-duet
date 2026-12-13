# CRM-023: Автентифікація (зріз 2) — refresh, logout, rate limit, перевірка сесій — Design

- **Автор:** @solution-architect, 2026-12-13 · **Розмір:** M (цей файл замінює brief.md + spec.md, ORCHESTRATION §2/§4)
- **Вхід:** BACKLOG CRM-023, ADR 0003 (accepted, варіант A), `docs/work/CRM-005-auth/{design,spec,security-review,code-review,handoff}.md`,
  `apps/api/src/auth/*`, `apps/api/prisma/schema.prisma`, roadmap §5 (exit check M5).
- **Spike-и (2026-12-13):** `pnpm view @nestjs/throttler` → **6.8.0** (`latest`, peer `@nestjs/common|core ^12`,
  engines `^20.19 || ^22.12 || >=24`); розпакований tarball 6.8.0 — ESM-імпорт іменованих експортів працює
  (`ThrottlerModule`, `ThrottlerGuard`, `Throttle`, `SkipThrottle`, `seconds()`, `minutes()`), `ttl` у **мс**,
  `Retry-After` у секундах, трекер за замовчуванням — `normalizeIp(req.ip)`, ключ = `sha256(Class-handler-name-tracker)`
  (лічильник окремий для кожного маршруту). Prisma 7.10.1 + adapter-pg на `crm_test` з логом запитів: пласкі
  `create`, `updateMany`, `findUnique`, `findMany` — **один SQL-оператор без транзакції**; вкладений `session.create`
  з `refreshTokens.create` — транзакція (`COMMIT` у лозі). Два паралельні `updateMany … where revokedAt null` → `count` 1 і 0.
  `findUnique` сесії за PK через Prisma — **≈0.54 мс** у середньому (200 запитів, localhost).

## 0. Brief

**Проблема.** CRM-005 видає `access_token` (JWT, 15 хв) і `refresh_token` (opaque, 30 д), але refresh-cookie ніде не
споживається: користувач розлогінюється через 15 хв, вийти неможливо, відкликати сесію неможливо, login/register без
rate limit (security review PR #6, #1 major — прийнятий ризик **лише до злиття CRM-023**), сесії ростуть без меж (#4).

**Цінність.** Закриває майлстоун 5 (exit check: «valid and invalid authentication, expired/reused credentials, and
session revocation»), знімає умову «без публічного деплою» з PR #6.

**Скоуп.**
1. `POST /v1/auth/refresh` — ротація refresh-токена, reuse detection (повторне використання → відкликання всієї сесії).
2. `POST /v1/auth/logout` — відкликання сесії, очищення обох cookie, ідемпотентний.
3. Звірка access-JWT із `sessions` у глобальному guard-і (відкликана/прострочена/чужа сесія → 401 навіть із валідним JWT).
4. Ліміт активних сесій на користувача (10; найстаріші витісняються).
5. Rate limit `@nestjs/throttler` 6.8.0 (in-memory) на register/login/refresh/logout; login — ще й за email;
   `TRUST_PROXY` для коректного IP за реверс-проксі.
6. Тести exit check M5.

**Поза скоупом.** Прибирання старих сесій/токенів (CRM-028), password reset (CRM-024), email confirmation (CRM-025),
Redis-сховище throttler-а (майлстоун 8), «вийти на всіх пристроях»/список сесій, `NODE_ENV`/ентропія секретів (CRM-029),
обгортка adapter-pg (CRM-027), зміни контракту register/login/me.

## 1. Рішення (коротко)

| # | Рішення | Чому |
| --- | --- | --- |
| D1 | **Міграції немає.** `sessions(expires_at, revoked_at)`, `refresh_tokens(token_hash unique, used_at)` + індекси `sessions(user_id)`, `refresh_tokens(session_id)` уже є (CRM-005 D1) | Усі запити CRM-023 — за PK, за `token_hash` (unique) або за `user_id` (індекс). Етап @database-engineer — **skipped** |
| D2 | **Guard звіряє `sid` із `sessions` на кожному захищеному запиті** | Ціна — один PK-lookup ≈0.5 мс (spike) + з'єднання з пулу; CRM-006 і так читатиме `memberships` на кожен запит. Виграш: logout/reuse/витіснення діють **миттєво**, а не через ≤15 хв; підроблений токен із вигаданим `sid` (security review #2 — витік секрету через `replace_me`) більше не проходить; `sub` має збігатися з власником сесії. ADR 0003 це передбачав («If immediate revocation becomes a requirement, the guard adds a `sid` lookup») — фіксується як amendment до ADR 0003 |
| D3 | **Без grace window** при конкурентному refresh: другий запит тим самим токеном = reuse → сесію відкликано | Сховище містить лише HMAC токенів, тож «віддати той самий наступний токен» неможливо; grace-вікно з видачею другого нащадка розгалужує сім'ю й дає вікно, у якому вкрадений токен не детектується. ADR 0003 (рішення власника) прямо каже: «two parallel refreshes revoke the family by design; clients must serialise refresh». Ціна — клієнт мусить робити refresh single-flight; втрачена відповідь на refresh = повторний логін (fail-safe) |
| D4 | **Без interactive-транзакцій.** Кожен крок — один SQL-оператор (`findUnique`, `updateMany` з умовою, плаский `create`) | Ризик CRM-027 (adapter-pg повертає в пул клієнт транзакції після `query_timeout`) стосується лише транзакційного шляху; пласкі оператори йдуть через `pool.query` (spike). Атомарність claim-у дає умовний `UPDATE … WHERE used_at IS NULL` (рівно один переможець) |
| D5 | Ліміт активних сесій **10**, при логіні **витісняються найстаріші** (revoke), логін не відхиляється | Відхилення логіну дало б DoS власнику акаунта (і викрадачеві пароля — перевагу); витіснення — стандарт; межа росту таблиці = 10 активних + відкликані до CRM-028 |
| D6 | Rate limit — `@UseGuards(ThrottlerGuard)` **на рівні методів** auth-контролера, не `APP_GUARD` | ADR 0003 §4: лише auth-маршрути. Глобальний `AccessTokenGuard` іде першим і на `@Public()` не чіпає БД |
| D7 | `TRUST_PROXY` (кількість довірених проксі-хопів, `0` за замовчуванням) → `trust proxy` Express | Без нього за проксі всі клієнти мають один IP (спільний ліміт = самоDoS); `true` не дозволяємо — `X-Forwarded-For` підробляється клієнтом |
| D8 | Refresh/logout — `204 No Content`, токени лише в cookie | Тіла не потрібні; клієнт оновлює токен за 401 від захищеного маршруту |

## 2. Acceptance criteria

Позначення: «сесія» = рядок `sessions`; «активна» = `revoked_at IS NULL AND expires_at > now()`.
Помилки — формат `AllExceptionsFilter` `{ statusCode, error, message, path, timestamp }`.
«Cookie очищено» = `Set-Cookie` для `access_token` (`Path=/`) і `refresh_token` (`Path=/v1/auth`) з `Expires` у минулому
(Express `clearCookie`), з тими самими `HttpOnly`/`SameSite`/`Secure`, що й при видачі.

### Refresh

- **AC-R1 (успіх, ротація).** Given користувач залогінений (cookie `refresh_token` = T1), When `POST /v1/auth/refresh`
  з cookie T1, Then `204` без тіла; `Set-Cookie` містить новий `access_token` (атрибути як у login) і новий
  `refresh_token` T2 ≠ T1 (`HttpOnly; SameSite=Strict; Path=/v1/auth`, `Max-Age` ≤ залишок життя сесії); у БД
  `refresh_tokens(T1).used_at` ≠ null, є рядок T2 у **тій самій** сесії з `used_at` null; `GET /v1/auth/me` з новим
  access → 200 той самий user.
- **AC-R2 (ланцюжок, абсолютний TTL).** Given AC-R1, When refresh з T2, потім з T3, Then обидва 204; `sessions.expires_at`
  не змінився від логіну (ротація не подовжує сесію); у сесії 3 використані + 1 невикористаний токен.
- **AC-R3 (reuse).** Given T1 уже обміняно на T2 (AC-R1), When refresh з T1 ще раз, Then `401` `Invalid refresh token`,
  cookie очищено; `sessions.revoked_at` ≠ null; потім refresh з T2 → 401; `me` з access-токеном, виданим при ротації,
  → 401 (D2); у лозі `warn` про reuse із `sessionId`, без токена й хеша.
- **AC-R4 (конкурентний refresh, D3).** Given активна сесія з токеном T1, When два `POST /v1/auth/refresh` з T1
  паралельно, Then статуси рівно `{204, 401}`; після обох — сесію відкликано; токен із відповіді 204 при refresh → 401.
  Те саме на рівні сервісу: N=10 паралельних `rotate(T1)` → рівно 1 успіх, 9 × reuse, `used_at` T1 записано один раз.
- **AC-R5 (немає/сміття/невідомий).** Given refresh-cookie відсутня, порожня, не base64url-43 (`abc`, 10 KB рядок,
  `j:{...}`), або коректного формату, але невідома, When refresh, Then `401` з однаковим тілом (крім `timestamp`),
  cookie очищено; кількість рядків і `used_at` у `sessions`/`refresh_tokens` незмінні; для некоректного формату — жодного
  запиту до БД (unit).
- **AC-R6 (прострочена сесія).** Given `sessions.expires_at` < now (виставлено в БД), When refresh з невикористаним
  токеном цієї сесії, Then 401, cookie очищено, нового рядка `refresh_tokens` немає.
- **AC-R7 (відкликана сесія).** Given сесію відкликано (logout або reuse), When refresh з її невикористаним токеном,
  Then 401, нових токенів немає.
- **AC-R8 (не потрібен access).** Given лише cookie `refresh_token` (access відсутній або прострочений), When refresh,
  Then 204. Сам `refresh_token` не автентифікує `me` (CRM-005 QA G4 лишається).
- **AC-R9 (без витоків).** Тіла й логи refresh (успіх, 401, reuse) не містять значень токенів, хешів, `JWT_*_SECRET`.
- **AC-R10 (CSRF).** `POST /v1/auth/refresh` з `Origin: https://evil.test` + `Sec-Fetch-Site: cross-site` → 403,
  без `Set-Cookie`, токен не використано.

### Logout

- **AC-L1 (успіх, миттєве відкликання).** Given залогінений користувач, When `POST /v1/auth/logout` з обома cookie,
  Then `204`, обидві cookie очищено, `sessions.revoked_at` ≠ null; потім `me` зі старим access → 401, refresh зі старим
  refresh → 401.
- **AC-L2 (ідемпотентність, без cookie).** When logout без cookie або повторно після AC-L1, Then 204, cookie очищено,
  БД без змін.
- **AC-L3 (лише access / сміття).** Given лише валідна cookie `access_token`, When logout, Then 204 і відкликано сесію
  `sid` цього токена. Given сміття/прострочений access і невідомий refresh, Then 204, БД без змін.
- **AC-L4 (лише поточна сесія).** Given той самий користувач залогінений двічі (сесії S1, S2), When logout у S1,
  Then у S2 `me` 200 і refresh 204.
- **AC-L5 (уже використаний refresh).** Given T1 обміняно на T2, When logout з cookie T1, Then 204 і сесію відкликано.
- **AC-L6 (CSRF).** Cross-origin logout → 403, сесія лишається активною.

### Перевірка сесії в guard-і (D2)

- **AC-S1.** Given access-JWT із правильним підписом і `exp` у майбутньому, але сесію відкликано, When `GET /v1/auth/me`,
  Then 401 `Authentication required`.
- **AC-S2.** Given сесію з `expires_at` < now, валідний JWT, When `me`, Then 401.
- **AC-S3.** Given JWT, підписаний правильним секретом, з `sid` = випадковий UUID, або з `sub` = A і `sid` = сесія B,
  When `me`, Then 401.
- **AC-S4.** Видалений user → 401 (CRM-005 AC3.4 лишається зеленим; сесії видаляються каскадом).
- **AC-S5.** `@Public()`-маршрути (`/health`, `/ready`, register, login, refresh, logout) не роблять lookup сесії (unit guard-а).

### Ліміт сесій (D5)

- **AC-C1.** Given у користувача 10 активних сесій, When 11-й login, Then 200; активних сесій 10; найстарішу
  (`created_at`) відкликано — її refresh → 401, її access → 401; найновіша працює.
- **AC-C2.** Відкликані й прострочені сесії не рахуються: 10 логінів + logout однієї + 1 логін → жодну не витіснено.

### Rate limit (D6, D7) — значення в §4.4

- **AC-T1 (login за IP).** Given 10 запитів `POST /v1/auth/login` з одного IP протягом 60 с (будь-який результат),
  When 11-й (навіть із правильним паролем), Then `429`, `error: 'TOO_MANY_REQUESTS'`,
  `message: 'Too many requests, try again later'`, заголовок `Retry-After` (секунди), без `Set-Cookie`;
  `PasswordHasher.verify` для 11-го не викликався.
- **AC-T2 (login за email).** Given 10 спроб login на `alice@acme.test` з різних IP (тест з `TRUST_PROXY=1`, різні
  `X-Forwarded-For`; email у різному регістрі/з пробілами) за 15 хв, When 11-та з нового IP, Then 429; login іншого
  email з того ж нового IP → не 429.
- **AC-T3 (register).** 11-й register з одного IP за годину → 429, user не створено.
- **AC-T4 (refresh, logout).** 31-й refresh / 31-й logout з одного IP за 60 с → 429.
- **AC-T5 (окремі лічильники, без throttling деінде).** Вичерпаний ліміт login не блокує refresh/register;
  `me`, `/health`, `/ready`, `/docs-json` не обмежуються і не мають заголовків `X-RateLimit-*`.
- **AC-T6 (спуфінг).** Given `TRUST_PROXY=0` (default), When 11 login-запитів із різними `X-Forwarded-For`, Then 11-й → 429.
- **AC-T7 (env).** `TRUST_PROXY`: відсутня → 0; `0..5` → число; `-1`, `6`, `abc`, `true` → помилка старту без ехо значення.

### Exit check M5 → AC

| Вимога roadmap §5 | AC |
| --- | --- |
| valid / invalid authentication | CRM-005 AC1–AC4 + AC-R1, AC-R5, AC-S3 |
| expired credentials | CRM-005 AC3.3 (прострочений JWT) + AC-R6, AC-S2 |
| reused credentials | AC-R3, AC-R4, AC-L5 |
| session revocation | AC-L1, AC-L4, AC-S1, AC-C1 |
| rate limits | AC-T1…AC-T6 |

## 3. API-контракт

| Метод | Шлях | Auth | Запит | Відповідь | Помилки |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/auth/refresh` | `@Public()`, cookie `refresh_token` | без тіла (ігнорується) | `204`, `Set-Cookie: access_token, refresh_token` | 401 (+ очищення cookie), 403 CSRF, 429 |
| POST | `/v1/auth/logout` | `@Public()`, cookie `refresh_token` та/або `access_token` (необов'язкові) | без тіла | `204`, обидві cookie очищено | 403 CSRF, 429 |
| POST | `/v1/auth/register` | без змін (+ throttling) | — | — | + 429 |
| POST | `/v1/auth/login` | без змін (+ throttling, + витіснення сесій) | — | — | + 429 |
| GET | `/v1/auth/me` | без змін (+ перевірка сесії) | — | — | — |

- 401 refresh: `message: 'Invalid refresh token'` — **однаковий** для відсутнього, сміття, невідомого, простроченого,
  відкликаного й повторно використаного токена (не підказуємо, що сталося).
- 401 guard: як і було, `Authentication required`.
- 429: `{ statusCode: 429, error: 'TOO_MANY_REQUESTS', message: 'Too many requests, try again later', path, timestamp }`
  (через `ThrottlerModule` `errorMessage`), заголовки `Retry-After[-<name>]` (сек) і `X-RateLimit-Limit/Remaining/Reset[-<name>]`
  на обмежених маршрутах (стандартна поведінка 6.8.0, суфікс — ім'я throttler-а, якщо не `default`).
- Cookie: атрибути з `auth-cookies.ts` без змін. На refresh `refresh_token` `Max-Age` = `ceil((session.expiresAt − now)/1000)`
  (ADR 0003: «remaining session lifetime»; поле `AuthTokens.refreshTtlSeconds` отримує залишок), `access_token` —
  `JWT_ACCESS_TTL`.
- Нових Zod-схем немає (тіл немає). Формат refresh-cookie перевіряється в сервісі: `/^[A-Za-z0-9_-]{43}$/`
  (`randomBytes(32).toString('base64url')`) — константа поруч із `newRefreshToken()`.
- Swagger: `DocumentBuilder.addCookieAuth('refresh_token', …, 'refresh_token')`; на refresh/logout
  `@ApiCookieAuth('refresh_token')`, `@ApiNoContentResponse`, `@ApiUnauthorizedResponse` (refresh), `@ApiForbiddenResponse`
  (CSRF), `@ApiTooManyRequestsResponse`; 429 додати і на register/login. Перевірити `/docs-json`.

## 4. Алгоритми

Новий `SessionService` (`src/auth/session.service.ts`) — уся логіка сесій; `AuthService` і guard його використовують.
Контролер → `AuthService` → `SessionService` → Prisma. Жодного `$transaction`.

### 4.1 Refresh — `AuthService.refresh(rawToken: unknown): Promise<AuthTokens>`

```text
1. if typeof rawToken !== 'string' || !REFRESH_TOKEN_FORMAT.test(rawToken) → 401   (без БД)
2. hash = tokens.hashRefreshToken(rawToken)
3. row = refreshToken.findUnique({ where: { tokenHash: hash },
        select: { id, usedAt, session: { select: { id, userId, expiresAt, revokedAt } } } })
4. row == null                                         → 401
5. row.session.revokedAt != null || expiresAt <= now   → 401   (нічого не пишемо)
6. row.usedAt != null                                  → reuse(row.session.id) → 401
7. { count } = refreshToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } })
   count === 0                                         → reuse(row.session.id) → 401   (програв гонку, D3)
8. next = tokens.newRefreshToken()
   refreshToken.create({ data: { sessionId, tokenHash: next.hash }, select: { id: true } })   // плаский INSERT
9. access = tokens.signAccess({ userId, sessionId }); return { access, next.token, accessTtl, remainingSeconds }

reuse(sessionId): session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: now } });
                  logger.warn(`Refresh token reuse detected; session ${sessionId} revoked`)   // без токена/хеша
```

Контролер: `try { tokens = await auth.refresh(req.cookies?.refresh_token); setAuthCookies(...) }
catch (e) { if (e instanceof UnauthorizedException) clearAuthCookies(res, nodeEnv); throw e; }` — cookie, виставлені на
`res` до винятку, `AllExceptionsFilter` не скидає (той самий `res`).

Гонки (без транзакцій, D4):
- Два паралельні refresh T1: рівно один `updateMany` повертає 1 (PostgreSQL row lock на `UPDATE`, повторна перевірка
  `WHERE` після очікування). Переможець видає T2 і 204; той, хто програв (або прочитав `usedAt` уже після claim-у),
  відкликає сесію → 401; T2 і новий access переможця далі не працюють (D2). Двох 401 бути не може: програвший може
  побачити `usedAt`/count 0 лише після claim-у переможця, а переможець перевірив сесію (крок 5) ще до того.
- Refresh ∥ logout/reuse: якщо revoke пройде між кроками 5 і 8, переможець створить токен у відкликаній сесії й
  поверне 204 — нешкідливо: наступний refresh зупиниться на кроці 5, access — у guard-і (D2).
- Падіння між 7 і 8: T1 використано, T2 не створено → користувач перелогінюється (fail-closed). Прийнятно.

### 4.2 Logout — `AuthService.logout(refreshRaw: unknown, accessRaw: unknown): Promise<void>`

```text
ids = Set()
if refreshRaw відповідає формату: row = refreshToken.findUnique({ where: { tokenHash }, select: { sessionId } }); row && ids.add(row.sessionId)
   // навіть якщо токен уже використаний (AC-L5): відкликати — безпечний напрям
if accessRaw — непорожній рядок: auth = tokens.verifyAccess(accessRaw); auth && ids.add(auth.sessionId)
if ids.size: session.updateMany({ where: { id: { in: [...ids] }, revokedAt: null }, data: { revokedAt: now } })
```
Контролер завжди `clearAuthCookies` + `204` (`@HttpCode(204)`), також для порожнього `ids`. Помилка БД → 500 (cookie не
очищаються — клієнт повторить).

### 4.3 Guard — `AccessTokenGuard` (D2)

Після `verifyAccess` → `sessions.isActive(auth)`:
`session.findUnique({ where: { id: sid }, select: { userId: true, expiresAt: true, revokedAt: true } })`;
активна ⇔ знайдена ∧ `userId === sub` ∧ `revokedAt === null` ∧ `expiresAt > now`. Інакше 401 `Authentication required`.
Помилка БД — пробрасується (500, fail closed). На `@Public()` lookup не виконується. Коментар «Stateless: it never touches
the database» у guard-і замінити.

### 4.4 Rate limit (D6, D7)

`ThrottlerModule.forRoot({ throttlers, errorMessage: 'Too many requests, try again later' })` в `AuthModule`;
сховище — стандартне in-memory `ThrottlerStorageService` (на інстанс; скидається при рестарті).

| Маршрут | Throttler `ip` (трекер — `req.ip`) | Throttler `email` (трекер — нормалізований email) |
| --- | --- | --- |
| `POST /v1/auth/login` | 10 / 1 хв | 10 / 15 хв |
| `POST /v1/auth/register` | 10 / 1 год | — (skip) |
| `POST /v1/auth/refresh` | 30 / 1 хв | — |
| `POST /v1/auth/logout` | 30 / 1 хв | — |
| `GET /v1/auth/me`, health, ready, docs | не обмежуються (guard не навішується) | — |

- Значення — одна константа `AUTH_RATE_LIMITS` у `src/auth/auth-rate-limit.ts`; декоратор
  `@AuthRateLimit('login' | 'register' | 'refresh' | 'logout')` = `applyDecorators(UseGuards(ThrottlerGuard),
  Throttle({ ip: …, email: … }), SkipThrottle({ email: route !== 'login' }))`. `blockDuration` = `ttl` (default).
- Лічильник рахує **кожен** запит до валідації (guard іде до pipe-ів): 400, 401 і успіх однаково.
- Email-трекер (лише login): `req.body?.email` — рядок → `normalizeEmail` (як схема), потім довжина ≤ 254 → `'email:' + normalized`; інакше
  `'ip:' + req.ip` (некоректне тіло отримає 400 від Zod). Значення email не логуються (у ключі — sha256). Схема `Email` обмежує сирий рядок `.max(320)` до trim (security review #1). Throttler `email` має `setHeaders: false`; стандартний `Retry-After` виставляє `AuthThrottlerGuard` при будь-якому 429.
- **Компроміс email-ліміту:** атакувальник може **утримувати** логін жертви заблокованим, поки шле запити (блок 15 хв не подовжується, але ~1 запит/хв на акаунт знову його вмикає; лічильник рахує і успішні входи) — follow-up CRM-031; натомість
  розподілений перебір пароля одного акаунта обмежено ~960 спроб/добу. Прийнято (ADR 0003 §4 вимагає email-трекер).
- **IP за проксі (D7):** env `TRUST_PROXY` — ціле `0…5`, default `0`; `setupApp`:
  `app.getHttpAdapter().getInstance().set('trust proxy', hops)` (Express 5: число = кількість хопів праворуч у
  `X-Forwarded-For`). `0` → `req.ip` = адреса сокета, `X-Forwarded-For` ігнорується (AC-T6). За одним реверс-проксі —
  `1`. Значення `true`/списки підмереж не підтримуємо. IPv6 групується по /64 (default throttler-а), IPv4-mapped → IPv4.
  `.env.example`: `TRUST_PROXY=0` з коментарем.
- **Обмеження:** ліміти на інстанс (до Redis-сховища в майлстоуні 8) — задокументувати в README «Authentication».
- **Тести:** `createTestApp({ throttle?: boolean; env?: Record<string,string> })` — за замовчуванням `throttle: false`
  (`overrideProvider(ThrottlerStorage)` заглушкою, що ніколи не блокує: наявні e2e реєструють десятки користувачів з
  127.0.0.1); `test/auth-rate-limit.e2e-spec.ts` створює app з `throttle: true` (свіже in-memory сховище на кожен app)
  і читає пороги з `AUTH_RATE_LIMITS`. Окремий тест перевіряє, що в реальному `AppModule` (без override) 11-й login → 429.

### 4.5 Ліміт сесій (D5) — `SessionService.create(userId)` для login

```text
s = session.create({ data: { userId, expiresAt, refreshTokens: { create: { tokenHash } } }, select: { id: true } })
    // як зараз у login: вкладений запис (неявна транзакція, прийнято в CRM-005 §3.4)
old = session.findMany({ where: { userId, revokedAt: null, expiresAt: { gt: now } },
                         orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: MAX_ACTIVE_SESSIONS, select: { id: true } })
old.length && session.updateMany({ where: { id: { in: old.map(o => o.id) }, revokedAt: null }, data: { revokedAt: now } })
```
`MAX_ACTIVE_SESSIONS = 10` (константа). Паралельні логіни можуть на мить дати 11 активних — межа «приблизна», цього
досить проти росту таблиці. Register сесію створює як і раніше (новий user — ліміт не потрібен).

## 5. Модель даних

Змін схеми й міграції **немає** (D1). Перевірено: `sessions.id` PK (guard), `refresh_tokens.token_hash` UNIQUE (refresh,
logout), `sessions_user_id_idx` (ліміт сесій), `refresh_tokens_session_id_idx`; каскади user → sessions → refresh_tokens.
`resetDatabase()` уже чистить обидві таблиці. Таблиці user-scoped, без `workspace_id` (ADR 0003). Ізоляція між
користувачами — AC-S3 (чужий `sid`), AC-L4.

## 6. Мапінг AC → тести

| AC | Рівень | Файл |
| --- | --- | --- |
| R1, R2, R3, R5, R6, R7, R8, R9, R10 | e2e | `test/auth-refresh.e2e-spec.ts` |
| R4 | e2e + integration | `test/auth-refresh.e2e-spec.ts` (`Promise.all` двох запитів); `test/integration/session-rotation.int-spec.ts` (10 паралельних `rotate` на реальній БД) |
| R3, R4, R5 (гілки, «0 запитів до БД») | unit | `src/auth/session.service.spec.ts`, `auth.service.spec.ts` (мок Prisma: count 0 → revoke; формат → без виклику Prisma) |
| L1–L6 | e2e | `test/auth-logout.e2e-spec.ts` |
| S1–S3 | e2e + unit | `test/auth-sessions.e2e-spec.ts`; `access-token.guard.spec.ts` (мок `SessionService`) |
| S4 | e2e | наявний `auth-me` AC3.4 |
| S5 | unit | `access-token.guard.spec.ts` |
| C1, C2 | e2e | `test/auth-sessions.e2e-spec.ts` |
| T1–T6 | e2e | `test/auth-rate-limit.e2e-spec.ts` |
| T7 | unit | `src/config/env.schema.spec.ts` |
| Cookie-атрибути refresh/clear | unit | `auth-cookies.spec.ts` (`clearAuthCookies` для production/development; `Max-Age` = залишок) |
| Регресія CRM-005 | e2e | усі наявні `auth-*.e2e-spec.ts` зелені з guard-ом D2 і `throttle: false` |

## 7. План задач (@backend-developer; @database-engineer — skipped, міграції немає)

Кожен крок закінчується зеленими `pnpm build`, `typecheck`, `lint`, `test` (+ `test:e2e`, де зачеплено HTTP/БД). TDD.

1. **Залежність:** `pnpm --filter @crm/api add -E @nestjs/throttler@6.8.0`; lockfile оновлено, без «Ignored build scripts».
2. **Env/setup:** `TRUST_PROXY` в `env.schema.ts` + spec (AC-T7); `.env.example`; `setupApp` — `trust proxy`;
   `addCookieAuth('refresh_token')`.
3. **`SessionService`** (`create` з лімітом, `rotate`, `revokeByRefreshToken`/`revoke`, `isActive`) + unit-spec;
   `test/integration/session-rotation.int-spec.ts` (AC-R4 на БД). Константи `MAX_ACTIVE_SESSIONS`, `REFRESH_TOKEN_FORMAT`.
4. **Guard D2:** `AccessTokenGuard` → `SessionService.isActive`; оновити `access-token.guard.spec.ts`; прогнати наявні e2e.
5. **`AuthService.refresh/logout`**, login через `SessionService.create`; контролер `refresh`/`logout`
   (`@Public()`, `@HttpCode(204)`, очищення cookie на 401), Swagger; `auth-cookies.ts` — оновити коментар `clearAuthCookies`.
6. **Rate limit:** `ThrottlerModule` в `AuthModule`, `auth-rate-limit.ts` (константи, декоратор, email-трекер),
   `errorMessage`; `createTestApp({ throttle, env })` у `test/support/app.ts`.
7. **E2E:** `auth-refresh`, `auth-logout`, `auth-sessions`, `auth-rate-limit` за §6; `captureLogs` для AC-R9.
8. **Документація (M — без tech-writer):** README «Authentication» (refresh/logout, single-flight refresh для клієнтів,
   rate limits і `TRUST_PROXY`, ліміти на інстанс), `PROJECT_STATUS.md` (M5 закрито, крім CRM-024 password reset — P1),
   BACKLOG CRM-023 → зняти умову «без публічного деплою» в handoff.

Порядок: 1 → 6; 2 → 6; 3 → 4 → 5 → 7; 6 → 7 → 8.

## 8. Нові залежності

| Пакет | Навіщо | Альтернатива |
| --- | --- | --- |
| `@nestjs/throttler` **6.8.0** (exact pin, як інші auth-залежності) | rate limit, перший-партійний, обраний в ADR 0003 §4 | власний middleware — більше коду, без переваг |

## 9. Ризики та альтернативи

| # | Ризик | Мітигація |
| --- | --- | --- |
| R1 | Конкурентний refresh (дві вкладки, ретрай після втраченої відповіді) розлогінює користувача (D3) | Свідомо (ADR 0003). README: клієнт робить refresh single-flight; повторний логін — fail-safe |
| R2 | +1 запит до БД на кожен захищений запит (D2) | ≈0.5 мс PK-lookup; кешування не робимо (знищило б миттєве відкликання). Переглянути, якщо p95 стане проблемою (тоді — короткий in-memory кеш негативних результатів або Redis у М8) |
| R3 | Email-throttler дозволяє утримувати логін жертви заблокованим, поки атакувальник шле запити (~1 запит/хв на акаунт; чинні сесії працюють) | Прийнято (§4.4); IP-ліміт обмежує швидкість з однієї адреси; ключ (email, IP) / device cookie / CAPTCHA / Redis — CRM-031 |
| R4 | In-memory ліміти: per-instance, скидаються при рестарті | Задокументовано; Redis-сховище в майлстоуні 8 |
| R5 | Неправильний `TRUST_PROXY` за проксі: `0` → спільний ліміт для всіх; завеликий → підробка IP | Default `0` безпечний для прямого доступу; значення = точна кількість проксі; задокументувати в README/CRM-029 |
| R6 | Відкликані/використані рядки накопичуються | ≤10 активних сесій на user + throttling; очищення — CRM-028 |
| R7 | Ризик CRM-027 (adapter-pg, `query_timeout` у транзакції) | Нові операції — пласкі оператори без транзакції (spike); лише login зберігає вкладений `session.create` (як у CRM-005) |
| R8 | Падіння між claim (крок 7) і create (крок 8) | Fail-closed: перелогін; без транзакції свідомо (R7) |
| R9 | Наявні e2e підписують JWT із довільним `sid` і чекають 200 | Перевірено: `auth-me` бере `sid` з реальної сесії; при потребі тести створюють сесію в БД |

**Розглянуті альтернативи:** grace window 5–30 с (відхилено, D3); кеш сесій у guard-і (відхилено, R2); interactive
`$transaction` для rotate (відхилено, D4/CRM-027); одним `$queryRaw` CTE (втрата типізації, ADR 0002); відхиляти login
при 10 сесіях (DoS власника, D5); throttler як `APP_GUARD` + `@SkipThrottle` скрізь (суперечить ADR 0003 §4 «лише auth»,
легко забути skip); `trust proxy = true` (підробка `X-Forwarded-For`).

## 10. ADR

Нового ADR не потрібно. До ADR 0003 додано розділ **Amendment (CRM-023)**: guard звіряє `sid` із `sessions`
(передбачений ADR шлях), без grace window, ліміт 10 активних сесій, `TRUST_PROXY`, значення лімітів throttler-а.
