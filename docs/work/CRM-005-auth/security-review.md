# CRM-005 — Security review

**Рев'юер:** @security-reviewer · **PR:** #6 (`feature/CRM-005-auth`, HEAD `81d1dec`) · **Дата:** 2026-12-13

**Зона ураження** (`git diff origin/main...HEAD`, 44 файли): перша автентифікація в API —
`POST /v1/auth/register`, `POST /v1/auth/login`, `GET /v1/auth/me`; глобальний `AccessTokenGuard` (`APP_GUARD`) з
`@Public()`; JWT (HS256) у cookie `access_token`, opaque `refresh_token` (HMAC у БД); Argon2id (`@node-rs/argon2`);
`app.enableCsrfProtection()`; нові таблиці `sessions` / `refresh_tokens`; env-валідація TTL/секретів;
`errorFormat: 'minimal'` у Prisma. Нові залежності: `@nestjs/jwt` 12.0.5 (→ `jsonwebtoken` 9.0.3), `@node-rs/argon2` 2.2.2.

## Знахідки

| # | Серйозність | Файл:рядок | Проблема | Сценарій атаки | Рекомендація |
| --- | --- | --- | --- | --- | --- |
| 1 | **major** (прийнятий ризик, не блокує merge) | `apps/api/src/auth/auth.controller.ts:31-62` (register, login) | Немає rate limit на `register`/`login` (свідомо винесено в CRM-023, ADR 0003 §4, spec BR12). | (а) Онлайн-перебір паролів / credential stuffing без обмежень: ~20–50 мс на спробу, обмежено лише 4 потоками libuv. (б) CPU-DoS без автентифікації: кожен запит — одна Argon2id (19 MiB, t=2); кілька сотень req/s займають увесь threadpool, легітимні логіни й інші threadpool-операції (DNS для нових з'єднань `pg`, fs) стають у чергу. Пам'ять обмежена (≈4×19 MiB), тож OOM немає. (в) Спам `register` — необмежене зростання `users`/`workspaces`/`sessions`. | Прийнятно для merge, бо застосунок ніде не розгорнутий публічно, а CRM-023 — наступний зріз того ж майлстоуну. **Умова:** жодного публічного/спільного деплою до злиття CRM-023 (throttler на login/register/refresh за IP + email). Зафіксувати в BACKLOG/handoff. |
| 2 | minor | `apps/api/src/config/env.schema.ts:62-64, 102-111`; `apps/api/src/auth/auth-cookies.ts:20` | `NODE_ENV` за замовчуванням `development`. Від нього залежать і `Secure` на cookie, і заборона плейсхолдерів `replace_me…` у JWT-секретах (deny-list, як у CRM-004 #2). | Оператор розгортає без `NODE_ENV` (типово для разових запусків/контейнера без env), скопіювавши `.env.example`: секрет `replace_me_with_long_random_string_1` публічний (в git) ⇒ будь-хто підписує HS256-токен `{sub:<userId>, sid:<будь-який uuid>}` і проходить guard (sid у БД не перевіряється, ADR 0003). Seed-користувачі мають детерміновані UUID (CRM-004), тож `sub` відомий. Плюс cookie без `Secure` ⇒ витік по HTTP. Потребує двох помилок конфігурації — тому minor, але наслідок — повне захоплення акаунта. | Перед першим деплоєм (devops-тікет): відмовляти у старті, якщо секрет містить `replace_me` і `NODE_ENV` не `development`/`test` **явно задано**; або прибрати default у `NODE_ENV` для `pnpm start` (prod-скрипт). Мінімум — `Logger.warn` на старті, якщо `NODE_ENV` не задано. Додати перевірку мінімальної різноманітності символів (див. #6). |
| 3 | minor | `apps/api/src/auth/token.service.ts:13` (`AccessPayload`) | Payload не вимагає `exp`; `jsonwebtoken.verify` приймає токен без `exp` безстроково (перевірено: HS256-токен без `exp`, підписаний тим самим секретом, проходить `verify(..., {algorithms:['HS256']})`). | Лише за умови витоку `JWT_ACCESS_SECRET` (див. #2): підроблений токен без `exp` живе вічно, і зупинити його можна лише ротацією секрету. Самі ми завжди підписуємо з `exp`. Defence-in-depth. | `AccessPayload = z.object({ sub, sid, iat: z.number(), exp: z.number() })` і/або `verifyOptions.maxAge = JWT_ACCESS_TTL`. Для майбутніх JWT інших типів (CRM-024/025 reset/verify) — окремий секрет або `aud`/`typ`-claim, щоб унеможливити підміну типу токена. |
| 4 | minor | `apps/api/src/auth/auth.service.ts:82-89` | Кожен login створює новий рядок `sessions` + `refresh_tokens`; немає ліміту сесій на користувача і очищення прострочених. | Власник валідних облікових даних (або скрипт, що зберігає пароль) логіниться в циклі ⇒ необмежене зростання таблиць; разом із #1 — тиск на БД. | CRM-023: throttler + періодичне видалення `sessions` з `expires_at < now()` або `revoked_at` старше N днів; за бажання — кап активних сесій на користувача. |
| 5 | nit | `apps/api/src/health/health.controller.ts:11` | `@Public()` стоїть на **класі** контролера; `getAllAndOverride` (handler → class) не дає методу повернути захист. | Майбутній ендпойнт, доданий у `HealthController` (напр. діагностика), стане публічним непомітно. | Ставити `@Public()` на методи `health`/`ready`, або e2e «інвентар маршрутів»: перелік усіх публічних маршрутів дорівнює очікуваному (`/health`, `/ready`, `register`, `login`). |
| 6 | nit | `apps/api/src/config/env.schema.ts:69-70` | Секрети перевіряються лише на довжину ≥ 32; `'a'.repeat(32)` проходить. | Слабкий секрет HS256 ⇒ офлайн-перебір за перехопленим токеном. Без реального сценарію (секрет задає оператор). | Відхиляти секрети з < ~10 різних символів або рекомендувати ≥ 64 hex у `.env.example` (команда генерації там уже є). |
| 7 | nit | `apps/api/src/auth/auth.schemas.ts:10-16`; spec BR3 | Довжина рахується **до** NFKC; NFKC може розширити рядок (128 × U+FDFA → 2304 code points / 4224 байти UTF-8), тож твердження BR3 «≤ 512 байтів UTF-8 до хешера» неточне. | DoS немає: вартість Argon2 майже не залежить від довжини пароля (пароль лише входить у BLAKE2b H0). | Оновити формулювання в spec або рахувати ліміт після нормалізації. Код змінювати не обов'язково. |

Знахідок рівня **blocker** немає.

## Що перевірено (без знахідок)

**JWT** (`auth.module.ts`, `token.service.ts`, `@nestjs/jwt` 12.0.5 у `node_modules`)
- `signOptions: { algorithm: 'HS256', expiresIn: <секунди> }`, `verifyOptions: { algorithms: ['HS256'] }`. У
  `JwtService.mergeJwtOptions` опції виклику **зливаються** з модульними (`{...this.options[key], ...options}`), тож
  `signAsync(payload, { subject })` зберігає `algorithm`/`expiresIn`, а `verifyAsync(token)` — `algorithms` (pinning працює;
  `alg: none`, RS*, чужий секрет, підміна підпису, прострочений — 401, unit `token.service.spec.ts`).
- Секрет — `JWT_ACCESS_SECRET`; `JWT_REFRESH_SECRET` використовується тільки як ключ HMAC; env вимагає їх різними.
- Claims: `sub` (userId), `sid` (sessionId), `iat`, `exp`; без email/ролей/воркспейсу. Після verify — Zod-перевірка
  форми (`sub`, `sid` — UUID); будь-яка помилка ⇒ `null` ⇒ 401 з однаковим повідомленням.
- `sid` кладеться в `request.auth`, але в БД не перевіряється (свідомо, ADR 0003: відкликання ≤ `JWT_ACCESS_TTL`,
  обмеженого 60…3600 с). `me` читає користувача з БД — видалений користувач ⇒ 401.

**Cookie** (`auth-cookies.ts`): `access_token` — `HttpOnly; SameSite=Lax; Path=/; Max-Age=TTL`; `refresh_token` —
`HttpOnly; SameSite=Strict; Path=/v1/auth`; обидві host-only (без `Domain`), `Secure` у production (див. #2). Токени
ніколи не в тілі (e2e перевіряють `eyJ`, `access_token`, `refresh_token` у серіалізованій відповіді). Cookie не
ставляться при 400/401/403/409.

**CSRF** — перевірено реалізацію `@nestjs/core` 12.6.3 `security/cross-origin-protection.js` + `http-security-hook.js`:
алгоритм Go `CrossOriginProtection`: `GET/HEAD/OPTIONS` пропускаються; `Sec-Fetch-Site: same-origin|none` — дозволено;
`same-site`/`cross-site` — 403, якщо `Origin` не з `trustedOrigins`; без `Sec-Fetch-Site` і без `Origin` — дозволено
(не-браузерні клієнти); інакше `Origin` порівнюється з `Host`/`:authority`. Повторені заголовки склеюються (fail closed).
Хук реєструється як `use()`-middleware у позиції виклику (після helmet/cookie-parser/CORS, до роутингу), помилка йде
через `next(err)` у `AllExceptionsFilter` (403 у єдиному форматі — e2e `auth-security`). `trustedOrigins` = валідований
`CORS_ORIGIN` (env-схема вимагає точні origin-и). Login-CSRF через cross-site form POST заблоковано. Невеликий
залишковий ризик — дуже старі браузери без `Origin` на POST; прийнятно (SameSite + сучасні браузери).

**Non-enumerating login / timing** (`auth.service.ts:72-78`, `password-hasher.ts`): однаковий 401 `Invalid credentials`
для unknown email / wrong password / `passwordHash = null`; рівно одна `argon2.verify` у кожній гілці (dummy-хеш з тими
самими параметрами, створений у `onModuleInit`); запити до БД до перевірки однакові (один `findUnique`). E2E рахує
виклики `verify`. Виняток — `register` 409 (задокументований до CRM-025); на register хешування виконується до insert,
тож 409 і 201 не відрізняються за часом.

**CRM-004 вимоги закрито:** користувач з `passwordHash = null` не логіниться (e2e AC4.1 на всіх seed-акаунтах);
register на існуючий email — 409 і нічого не змінює (AC4.2, P2002 → 409, без `update`/`upsert` у `src/auth` — AC4.4).
`pnpm audit --prod` тепер чистий (знахідка #1 CRM-004 щодо `effect` більше не відтворюється).

**Argon2**: Argon2id (default `@node-rs/argon2`), `m=19456, t=2, p=1` (OWASP мінімум; e2e перевіряє PHC-префікс
`$argon2id$v=19$m=19456,t=2,p=1$`); NFKC перед hash і verify; ліміти: Zod `.max(512)` UTF-16 до підрахунку code
points, 10…128 code points (register), 1…128 (login); body ≤ 100 KB (413 до валідації). Хешування в libuv threadpool —
не блокує event loop.

**Mass assignment**: `z.object` відкидає зайві поля; `user.create` бере лише `email` і обчислений `passwordHash`
(e2e з `passwordHash: 'forged'` у body).

**Витік `passwordHash`/токенів**: `authResultSelect` — явний allow-list полів; login вибирає `passwordHash` лише
всередині сервісу; Prisma `errorFormat: 'minimal'` (без аргументів запиту в повідомленнях); 500 — generic,
stack лише в server-лог; e2e перевіряють відсутність пароля, хеша, секрету в тілах і логах.

**Refresh-токени**: 32 байти `randomBytes` (base64url), у БД — `HMAC-SHA256(JWT_REFRESH_SECRET)` hex, `UNIQUE`
індекс; FK `ON DELETE CASCADE` (user → sessions → refresh_tokens). Ендпойнтів refresh/logout ще немає — cookie
поки не споживається (CRM-023).

**Guard**: `APP_GUARD` (deny by default), `@Public()` — лише `register`, `login`, `HealthController` (див. #5).
`/docs`, `/docs-json` віддаються SwaggerModule поза роутером Nest (guard не застосовується — очікувано, як і було).
Cookie з префіксом `j:` (JSON-cookie у `cookie-parser`) відсікається перевіркою `typeof token === 'string'`.

**Tenant isolation**: нові таблиці user-scoped (ADR 0003, без `workspace_id`); `me` фільтрує членства за `userId` з
токена; e2e AC3.6 — A не бачить даних B. Ресурсів воркспейсу за `:id` у зрізі немає.

**Helmet / CORS**: `helmet()` без змін; CORS allow-list з `credentials: true` лише для валідованих origin-ів.

**Конфіг/секрети**: `.env` не в git; `.env.example` — лише плейсхолдери; TTL — обмежені тривалості
(access 60 с…1 год < refresh 1 год…90 д); повідомлення env-помилок не ехо-ують значення.

## Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm audit --prod` | ✅ No known vulnerabilities found |
| `pnpm test` (unit, apps/api) | ✅ 186/186, 12 файлів |
| Проба `jsonwebtoken` 9.0.3: HS256 без `exp` | ⚠️ приймається — знахідка #3 |
| Проба NFKC: 128 × U+FDFA | ℹ️ 2304 code points / 4224 B — знахідка #7 |
| Читання `@nestjs/core` CSRF і `@nestjs/jwt` merge-логіки в `node_modules` | ✅ поведінка відповідає ADR 0003 |
| `pnpm test:e2e` | ⏭ not run — паралельно працює QA зі спільною `crm_test` (TRUNCATE конфліктував би); backend-developer звітує зелений прогін |

## Вердикт: APPROVED

Блокерів немає. Умова merge-у: #1 (rate limit) — прийнятий ризик лише до CRM-023; публічний деплой до злиття CRM-023
заборонений. #2–#4 — у CRM-023 / devops-тікет перед першим деплоєм; #5–#7 — за бажанням.

## Re-review — 2026-12-13 10:22 (коміт `4ff1955`, `git diff dc5dbe5..HEAD -- apps`)

| # | Статус | Перевірка |
| --- | --- | --- |
| 3 (minor) | ✅ виправлено | `token.service.ts:14`: `AccessPayload` вимагає `exp` і `iat` (`z.number().int()`). Unit `security #3` перевіряє, що токен без `exp` і токен без `iat`, підписані правильним секретом, дають `null`. E2E `auth-me` додає кейс «no exp (correct secret)» → 401. |
| 5 (nit) | ✅ виправлено | `health.controller.ts`: `@Public()` перенесено з класу на методи `health` і `ready`. Нові методи контролера за замовчуванням захищені. |
| 1, 4 | ➡️ CRM-023 | Внесено в BACKLOG разом з умовою «без публічного деплою до злиття CRM-023». Прийнято. |
| 2, 6 | ➡️ CRM-029 | Пункт BACKLOG «перед першим деплоєм»: обов'язковий `NODE_ENV=production`, перевірка ентропії секретів. Прийнято. |
| 7 (nit) | — | Не змінювалось, як і рекомендовано («за бажанням»). |

**Інші зміни раунду (без нових знахідок):**
- `current-auth.decorator.ts`: `@CurrentAuth()` без `request.auth` кидає 401 і не передає `undefined` далі (fail closed). Це посилення захисту.
- E2E `auth-me` «QA G4»: сама cookie `refresh_token` не автентифікує `/me` (401).
- Swagger: задокументовано 413/500. Опис відповідей нічого не розкриває.
- `test/support/db.ts`: тригери для тестів атомарності використовують `$executeRawUnsafe`, але інтерполюються лише константи з union `FailureTable`, тож SQL-ін'єкції немає. Код лише тестовий. `resetDatabase` прибирає тригери вже після перевірки `_test`. Примітка (nit, без сценарію): `installFailureTrigger` сам не перевіряє ім'я БД і покладається на guard `createTestApp`.

**Перевірки:** `pnpm test` ✅ 187/187. `pnpm test:e2e` ⏭ не запускав, щоб не конкурувати з іншими агентами за спільну `crm_test`.

**Вердикт re-review: APPROVED.** Блокерів немає. Умова merge з основного рев'ю (без публічного деплою до CRM-023) лишається в силі.
