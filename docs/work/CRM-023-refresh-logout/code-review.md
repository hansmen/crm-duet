# CRM-023 — Code review

- **Рев'юер:** @code-reviewer, 2026-12-13 · **PR:** #7 · **Гілка:** `feature/CRM-023-refresh-logout` @ `397ccd3`
- **Diff:** `git diff origin/main...HEAD` — 34 файли, +2039 / −49 (з них ~1000 рядків тестів, ~400 — design/ADR/docs).
  Розмір прийнятний для M: зміни зосереджені в `src/auth`, кожен шар окремо.
- **Вхід:** `design.md` (D1–D8, AC-R/L/S/C/T), ADR 0003 Amendment, `log.md` (4 відхилення).

## Що добре

- **`SessionService`** — чиста межа: уся логіка сесій/refresh-токенів в одному сервісі, `AuthService` лише підписує
  access і віддає `AuthTokens`, контролер тонкий (cookie in/out). Prisma не викликається з контролера чи guard-а.
  `$transaction` немає, як вимагає D4; claim — умовний `updateMany … usedAt: null` з перевіркою `count`.
- **Алгоритм `rotate`** точно за §4.1: формат до БД → `findUnique` → перевірка сесії до перевірки `usedAt` (тож
  відкликана сесія не пише повторно) → claim → плаский `create`; `refreshTtlSeconds` — залишок, ротація не подовжує
  сесію. Обидві гілки reuse (`usedAt != null` і `count === 0`) ведуть в один `reuse()`, лог без токена/хеша.
- **Guard (D2):** одна умова `!auth || !(await isActive(auth))`, `@Public()` не чіпає БД, помилка БД пробрасується
  (fail closed) — і все це покрито unit-тестами, включно з «`req.auth` не виставлено».
- **Rate limit:** одна таблиця `AUTH_RATE_LIMITS` як джерело правди для коду, unit-тесту і e2e (пороги не захардкоджені
  в тестах); `@AuthRateLimit(route)` через `applyDecorators`; `emailTracker` безпечно обробляє недовірене тіло (guard іде
  до Zod) і має власний unit-тест.
- **Тести детерміновані там, де це важливо:** unit-тести `SessionService` на `vi.useFakeTimers()`/`setSystemTime`
  (включно з межею `expiresAt === now`); AC-R4 перевірено на трьох рівнях — unit (count 0), integration (N=10 паралельних
  `rotate` на реальній БД), e2e (`Promise.all`, рівно `{204, 401}`); AC-R5 перевіряє ідентичність тіла і незмінність БД
  снапшотом; e2e AC-C1 обчислює «найстарішу» тим самим порядком (`createdAt`, `id`), що й код, тож не залежить від
  збігу мілісекунд.
- **`createTestApp({ throttle, env })`:** за замовчуванням throttler нейтралізовано заглушкою `ThrottlerStorage`, тож
  наявні e2e не стали крихкими; окремий тест фіксує, що в спільному app 429 не буває, а `throttle: true` дає справжній
  `AppModule` зі свіжим in-memory сховищем на кожен app.
- **Env:** `TRUST_PROXY` — regex `0..5` + `prefault('0')`, є в `env.schema.ts`, `.env.example`, spec (без ехо значення).
  `true` свідомо заборонено — правильне рішення для `X-Forwarded-For`.
- **Залежність:** `@nestjs/throttler` **6.8.0** exact pin, у `package.json` і `pnpm-lock.yaml` (peer `^12` збігається
  з `@nestjs/common|core 12.6.3`), перший-партійний пакет згідно з `AGENTS.md`.
- **Swagger:** `addCookieAuth('refresh_token')`, `@ApiNoContentResponse`/`@ApiUnauthorizedResponse`/
  `@ApiForbiddenResponse`/`@ApiTooManyRequestsResponse` на нових маршрутах, 429 додано на register/login.
- ESM `.js`-імпорти, `vi.fn()`, немає `.only`/`.skip`/`console.log`/TODO.

## Оцінка 4 відхилень із `log.md`

| # | Відхилення | Оцінка |
| --- | --- | --- |
| 1 | IP-throttler названо `default`, а не `ip` | ✅ Прийнятно й обґрунтовано: AC-T1 вимагає стандартний `Retry-After`/`X-RateLimit-*`, а 6.8.0 додає суфікс для будь-якого іншого імені. Наслідок — блок за email віддає лише `Retry-After-email` (див. #3). ADR говорить про поведінку, не про ім'я, тож правок ADR не треба |
| 2 | `revoke(ids[])` приймає масив | ✅ Спрощує logout (два джерела `sid` → один `UPDATE … IN`) і витіснення; семантика `revokedAt: null` у `where` зберігає ідемпотентність |
| 3 | `rotate` у `SessionService` | ✅ Не відхилення по суті: design §4 «`SessionService` — уся логіка сесій» і §7 крок 3 саме так і кажуть; §4.1 лише назвав вхідну точку `AuthService.refresh`, яка лишилась |
| 4 | `createTestApp({ env })` через `ConfigService.set` | ⚠️ Працює (перевірив на `@nestjs/config` 12.1.1: `set` пише в `internalConfig` цього app, а `get` читає його першим; новий app бачить валідоване при імпорті значення), але має побічний ефект і неочевидне обмеження — див. #1 |

## Знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| 1 | minor | `apps/api/test/support/app.ts:25`, `:41-42` | `ConfigService.set` у `@nestjs/config` 12.1.1 також виконує `process.env[key] = value` (`setEnv`). Після `withApp({ env: { TRUST_PROXY: '1' } })` змінна лишається в `process.env` до кінця файлу. Зараз це нешкідливо (наступні app беруть значення з `validatedEnv`, яке зафіксоване при імпорті `AppModule`; AC-T6 після AC-T2 це підтверджує), але JSDoc «for this app only» обіцяє більше. Друге обмеження: `set` після `compile()` не впливає на значення, які провайдери прочитали під час ініціалізації (`JwtModule.registerAsync`, Prisma URL), — для них `env` мовчки не спрацює | Зберігати й відновлювати `process.env` для ключів `env` у `app.close`/`withApp` (або в самому `createTestApp` повернути `restore`), і в JSDoc явно написати: «лише для значень, які читаються після compile (наприклад, у `setupApp`), напр. `TRUST_PROXY`, `CORS_ORIGIN`» |
| 2 | minor | `apps/api/test/integration/session-rotation.int-spec.ts:73-76` | AC-C1 на рівні сервісу порівнює з порядком створення (`ids[0]`), а код сортує за `createdAt` (`timestamptz(3)`) з tie-breaker `id desc` (випадковий UUID). 11 `create` без Argon2 ідуть по ~1–3 мс; якщо `ids[0]` і `ids[1]` отримають однакову мілісекунду, витіснено буде будь-яку з двох → рідкісний флейк. (e2e-варіант AC-C1 від цього захищений, бо там Argon2 і порядок рахується тим самим `orderBy`) | Або виставляти `createdAt` явно (`prisma.session.update` з кроком 1 с після кожного `create`), або в тесті визначати очікувану «найстарішу» тим самим `orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]`, як у e2e |
| 3 | minor | `README.md:199`; `src/auth/auth-rate-limit.ts:5-11` | README обіцяє `429` з `Retry-After`, але при блоці за email (AC-T2) throttler 6.8.0 ставить лише `Retry-After-email` (тест це фіксує). Клієнт/проксі, що читає стандартний `Retry-After`, його не побачить | Мінімум — задокументувати в README (і в описі `@ApiTooManyRequestsResponse` для login): «email limit → `Retry-After-email`». Опційно — уніфікувати через `setHeaders`/власний `ThrottlerGuard.throwThrottlingException`, але це вже не обов'язково для M5 |
| 4 | minor | `apps/api/test/auth-security.e2e-spec.ts:104` | Design §3: «Перевірити `/docs-json`» для refresh/logout, але OpenAPI-тест досі перевіряє лише «three auth endpoints». Немає регресійного захисту для 204/401/403/429, `security: [{ refresh_token: [] }]` і схеми `refresh_token` у `components.securitySchemes`, а також 429 на register/login | Додати асерти в цей тест (або окремий `it`) для `/v1/auth/refresh`, `/v1/auth/logout` і 429 на register/login |
| 5 | minor | `PROJECT_STATUS.md:9`, `:82` | Факти застаріли: у тому ж реченні, яке PR переписує, лишилось «are in PR #6, awaiting merge», і чекбокс `[ ] CRM-005 … in review in PR #6`, хоча PR #6 злито (`log.md`, BACKLOG CRM-005 = `done`) | «… implemented in CRM-005 (PR #6, merged)», CRM-005 → `[x]` і перенести в «Completed» (або залишити оркестратору при закритті, але не в суперечливому вигляді) |
| 6 | nit | `README.md:175` | Таблиця cookie: lifetime `refresh_token` = `JWT_REFRESH_TTL (30 days)`; після refresh це вже залишок сесії (рядок нижче це пояснює, але таблиця вводить в оману) | «until the session ends (login + `JWT_REFRESH_TTL`)» |
| 7 | nit | `apps/api/src/auth/auth.service.ts:56` | Обчислення `expiresAt` сесії дублюється в `register` і `SessionService.create`. Design свідомо лишив register як є (атомарний nested write), тож не блокує | При нагоді — `SessionService.newSessionData()` (expiresAt + token), яким користуються обидва |
| 8 | nit | `apps/api/test/auth-sessions.e2e-spec.ts:8` | `import request from 'supertest'` стоїть посеред локальних імпортів | Перенести до інших сторонніх імпортів |
| 9 | nit | `apps/api/src/config/env.schema.spec.ts` (кінець файлу) | Зайвий порожній рядок наприкінці | — |

Blocker/major — **немає**. Коректність гонок (паралельний refresh, refresh ∥ logout, падіння між claim і create)
відповідає аналізу design §4.1, а всі AC мають тест за мапінгом §6.

## Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass (oxlint `--type-aware`, 0 попереджень) |
| `pnpm test` | ✅ 14 файлів, 246 тестів |
| `pnpm test:e2e` | ⏭ not run — за інструкцією оркестратора (QA паралельно використовує `crm_test`); у розробника 15 файлів / 182 тести зелені |
| `ConfigService.set` (scratch, `@nestjs/config` 12.1.1) | ✅ значення діє в цьому app; новий app бачить валідоване значення; `process.env` змінюється (→ #1) |

## Вердикт: approve

APPROVED з minor-зауваженнями (#1–#5); їх можна закрити в цьому PR одним fixup-комітом або винести в тех-борг.
Жодне не блокує злиття.

---

## Re-review — 2026-12-13 19:55 (`git diff 948ffe4..HEAD`, коміт `2a62a22`)

| # | Було | Статус | Як закрито |
| --- | --- | --- | --- |
| 1 | minor: `createTestApp({ env })` лишає змінну в `process.env`; JSDoc обіцяв більше | ✅ закрито | старі значення запам'ятовуються, `app.close` обгорнуто й відновлює/видаляє ключі; JSDoc явно каже, що діє лише на значення, які читаються після compile (`TRUST_PROXY`, `CORS_ORIGIN`), а не на JWT і Prisma |
| 2 | minor: флейк int AC-C1 через збіг мілісекунди | ✅ закрито | після кожного `create` виставляється `createdAt` = 2020-01-01 00:00:`i`. На 11-му `create` усі попередні мають різні часи, старіші за новий, тож витіснення детерміноване |
| 3 | minor: блок за email давав лише `Retry-After-email` | ✅ закрито (краще, ніж пропонував) | `AuthThrottlerGuard extends ThrottlerGuard` перевизначає `throwThrottlingException` (сигнатура збігається з 6.8.0 d.ts) і ставить стандартний `Retry-After` для будь-якого 429; email-throttler має `setHeaders: false` (security #3: лічильник спроб на адресу не розкривається). E2E: `retry-after` є, заголовків `*-email` немає (IP-блок, email-блок, звичайний login). README оновлено |
| 4 | minor: OpenAPI-тест без refresh/logout/429 | ✅ закрито | новий `it` в `auth-security.e2e-spec.ts`: схема `refresh_token`, 204/401/403/429 + security для refresh, 204/403/429 без 401 для logout, 429 на register/login, без 429 на `me` |
| 5 | minor: PROJECT_STATUS застарів щодо PR #6 | ✅ закрито | «merged (CRM-005, PR #6)», CRM-005 → `[x]` |

**Security #1/#3 (перевірено з погляду коду):**
- `Email = z.string().max(320).transform(normalizeEmail).pipe(z.email().max(254))`: сирий рядок обмежено до trim. `emailTracker` спершу нормалізує, потім перевіряє `<= 254`, тож ключ збігається з адресою, яку приймає `LoginBody` (unit-тест порівнює саме з `LoginBody.parse`). Обійти ключ через пробіли більше не можна: `≤320` → той самий ключ, `>320` → 400. Покрито unit- і e2e-тестами.
- Компроміс «email-ліміт = lockout, поки атакувальник шле ~1 запит/хв» чесно описано в ADR 0003 Amendment, design R3/§4.4 і README, follow-up — CRM-031 (є в BACKLOG).

**Нові дрібниці (nit, не блокують):**
- N1 `README.md:199`: абзац rate limits тепер один дуже довгий рядок (решта README перенесена приблизно на 120 символів).
- N2 `design.md` §4.4: опис декоратора досі `UseGuards(ThrottlerGuard)`, а тепер це `AuthThrottlerGuard`.
- Nit #6–#9 першого рев'ю лишились (таблиця cookie, дублювання `expiresAt`, порядок імпортів, порожній рядок) — їх можна не виправляти.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass, 0 попереджень |
| `pnpm test` | ✅ 14 файлів, 250 тестів |
| `pnpm test:e2e` | ⏭ not run — за інструкцією (його зараз ганяє @security-reviewer) |

### Вердикт re-review: approve

Усі мої minor #1–#5 закрито, нових blocker/major/minor немає.
