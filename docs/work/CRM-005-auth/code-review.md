# CRM-005 — Code review

- **Рев'юер:** @code-reviewer, 2026-12-13
- **PR:** #6 `feature/CRM-005-auth` (HEAD `81d1dec`; код — `e51c245`, міграція — `8e8063b`)
- **Вхід:** `git diff origin/main...HEAD` (44 файли, +3795/−30), ADR 0003, `spec.md`, `design.md`, `log.md` (відхилення бекенду).
- **Перевірки рев'юера:** `pnpm typecheck` ✅, `pnpm lint` ✅ (0 warnings), `pnpm test` ✅ (12 файлів / 186 тестів).
  `pnpm test:e2e` ⏭ не запускав локально: тестова БД спільна, паралельно працюють QA і security-reviewer (`TRUNCATE` і
  DDL-тригери зіпсували б чужі прогони) — покладаюсь на CI (`build / typecheck / lint / test / e2e` на `81d1dec` — in progress на момент рев'ю) і звіт backend (141/141).

## Що добре

- **Шари чисті.** Контролер тонкий: Zod-тіло → `AuthService` → `setAuthCookies`. Prisma лише в `AuthService`. Сервіс повертає
  `{ result, tokens }` і нічого не знає про `Response` — це краще за дизайн (§1 передбачав cookie через сервіс-обв'язку), і
  `auth.service.spec.ts` через це тестується без HTTP.
- **Register — один вкладений `create`** (D2) з єдиною точкою мапінгу P2002 → 409; `create`, а не `upsert` (AC4.4) — і це
  ще й зафіксовано статичним тестом.
- **BR6/AC2.6 зроблено акуратно:** `PasswordHasher.verify` завжди робить рівно одну argon2-верифікацію, dummy-хеш рахується
  в `onModuleInit` з тими самими параметрами, `ok && !useDummy` + перевірка `!user.passwordHash` у сервісі — подвійний захист
  (є навіть тест «buggy true verify»). Покрито і unit, і e2e (spy на реальному провайдері).
- **JWT:** `alg` запінено в `verifyOptions`, payload додатково валідується Zod-ом (`sub`/`sid` — UUID), будь-яка помилка → `null`
  → однаковий 401. e2e AC3.3 перевіряє 8 видів поганих токенів, включно з `alg: none` і токеном, підписаним refresh-секретом.
- **env-схема:** `prefault('15m')` замість `default` — правильно (у Zod 4 `default` обійшов би `transform`, і в `Env` опинився б рядок);
  `superRefine` без ехо значень, і це перевірено тестом. `CORS_ORIGIN` валідується як список origin — `enableCsrfProtection` не впаде
  на старті з незрозумілою помилкою.
- **Swagger:** помічено й виправлено тиху помилку `addCookieAuth` (схема називалась `cookie`); e2e перевіряє `security`,
  `securitySchemes.access_token`, коди відповідей і схеми тіла.
- **Тести поведінкові**, без `.only/.skip`, `vi.fn()`, ESM-імпорти `.js`. Лічильники всіх 5 таблиць у кожному негативному сценарії,
  перевірка відсутності `Set-Cookie`, порівняння тіл 401 без `timestamp` — саме те, що вимагає spec.
- **Залежності:** `@nestjs/jwt 12.0.5`, `@node-rs/argon2 2.2.2` — exact pin, у `package.json` і lockfile, платформні optional-пакети
  argon2 на місці, install-скриптів немає (`onlyBuiltDependencies` не чіпали). `@nestjs/passport` не взяли (ADR 0003).
- `log.md` чесно описує відхилення й обмеження (`errorFormat` не те, що ловить AC1.22; TDD не скрізь) — так і треба.

## Оцінка відхилень від дизайну (`log.md`)

| # | Відхилення | Оцінка |
| --- | --- | --- |
| 1 | Exact pin замість `^` | ✅ Прийнято (вказівка оркестратора, відтворюваність). Варто виправити `design.md` §6/§7, щоб не розходились (nit N6) |
| 2 | `PasswordHasher` через `useFactory` | ✅ Прийнятно й прокоментовано. Альтернатива — `@Optional() @Inject(ARGON2_OPTIONS_TOKEN)`, що дало б підмінити параметри в e2e через DI (R4), але зараз не потрібно |
| 3 | `.prefault({} as never)`, `Array.from` | ⚠️ Працює, каст прокоментовано. `as never` глушить перевірку типу аргументу; див. nit N2 |
| 4 | Сервіс повертає `{ result, tokens }`, cookie ставить контролер | ✅ Покращення (див. «Що добре»). Дрібниця з розміщенням типу — nit N3 |
| 5 | Без `standardSchemaConverter` | ✅ Підтверджено e2e-тестом `/docs-json` |
| 6 | `errorFormat: 'minimal'` не прибирає аргументи з validation-помилок Prisma | ⚠️ Прийнятно як defense-in-depth, але залишковий ризик реальний — minor M2 |
| 7 | TDD не скрізь «червоний-зелений» | ✅ Прийнятно для навчального проєкту; покриття AC повне |

## Знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| M1 | minor | `apps/api/test/auth-register.e2e-spec.ts:300-305`, `:337-348`; `apps/api/test/integration/auth-register.int-spec.ts:38-42` | **Детермінізм тригерів AC1.23.** Прибирання є лише в `afterEach` (і `finally`). Якщо прогін убито посеред тесту (Ctrl-C, OOM, таймаут воркера), тригер `BEFORE INSERT ON memberships/workspaces` лишається в тестовій БД, і наступний прогін падає не в AC1.23, а вже в AC1.1/login `beforeEach` (500 на register) — з неочевидною причиною. Мітигація R10 у дизайні («`db:drift` у CI іде до тестів») не працює: `prisma migrate diff` не моделює тригери й функції, тож drift їх не бачить; `migrate deploy` у `global-setup` теж. У CI БД свіжа, тож проблема лише локальна. Додатково: дві пари імен (`crm_test_fail*` в e2e і `crm_int_fail*` в int) — при падінні одного файлу інший свої не прибере | Робити той самий `DROP TRIGGER IF EXISTS … / DROP FUNCTION IF EXISTS …` ідемпотентно **перед** тестами — найпростіше в `resetDatabase()` (або в `global-setup.ts`), з одним спільним хелпером `dropFailureTriggers()` / `installFailureTrigger(table)` у `test/support/db.ts` замість трьох копій SQL. Виправити R10 у `design.md` |
| M2 | minor | `apps/api/src/prisma/prisma.service.ts:39-40`; `apps/api/src/common/all-exceptions.filter.ts:37` | `AllExceptionsFilter` логує `exception.stack` для 500. З `errorFormat: 'minimal'` `PrismaClientValidationError` усе одно містить аргументи виклику (бекенд сам це зафіксував, п.6 log.md) — для `user.create` це `passwordHash`. Зараз недосяжно (запит повністю типізований), але AC1.22 тримається на «у нас немає validation-помилок», а не на гарантії. Тест AC1.22 цей шлях не покриває | Не блокує CRM-005. Завести tech-тікет: у фільтрі для `Prisma.PrismaClient*Error` логувати `name`/`code`/`meta` без `message`, або редагувати `message`. Передаю на оцінку @security-reviewer |
| M3 | minor | `apps/api/src/auth/auth.controller.ts:35-37,52-54`; `apps/api/test/auth-security.e2e-spec.ts:263-278` | Swagger не документує `413` (register/login) і `500` (register), хоча вони в контракті `design.md` §2. Клієнт, що генерує SDK з `/docs-json`, їх не побачить | `@ApiPayloadTooLargeResponse()` на обидва POST, `@ApiInternalServerErrorResponse()` на register; додати `'413'` у `arrayContaining` e2e-тесту |
| N1 | nit | `apps/api/src/config/env.schema.ts:62-64,102-111` | Переформатовано незмінені рядки (`NODE_ENV`, перевірка `replace_me`) — шум у diff, ускладнює рев'ю й `git blame` | Форматувати лише змінене (або окремий `style:`-коміт) |
| N2 | nit | `apps/api/src/auth/auth.schemas.ts:28,30` | `.prefault({} as never)` — `never` приймає будь-що, тобто опечатку в аргументі компілятор теж пропустить | `z.preprocess((v) => v ?? {}, z.object(...))` (альтернатива з `design.md` §2.1), або вужчий каст `{} as z.input<typeof …>` |
| N3 | nit | `apps/api/src/auth/auth.service.ts:6`; `apps/api/src/auth/auth-cookies.ts:9-16` | Сервіс бізнес-шару імпортує тип `AuthTokens` з HTTP-модуля cookie. Залежність напрямку «service → transport» | Перенести `AuthTokens` у `token.service.ts` (поруч з `AuthContext`), `auth-cookies.ts` імпортує звідти |
| N4 | nit | `apps/api/src/auth/auth.service.ts:68,91-92,101-103` | `outcome()` використовується лише в `register`, а `login` збирає той самий результат вручну через `issue()` — два шляхи до одного об'єкта | Або `login` теж через `outcome()` (після `findUnique` з `authResultSelect`), або прибрати `outcome()` і в обох місцях писати `{ result, tokens: await this.issue(...) }` |
| N5 | nit | `apps/api/test/support/app.ts:28` | `captureLogs(vi_: typeof vi)` — передача глобального `vi` параметром зайва (globals увімкнено) і читається дивно | `captureLogs()` з `import { vi } from 'vitest'` або просто глобальним `vi` |
| N6 | nit | `docs/work/CRM-005-auth/design.md` §6 крок 3, §7 | Дизайн каже `^12.0.5`/`^2.2.2`, у коді exact | Оновити дизайн, щоб документ відповідав коду |
| N7 | nit | `apps/api/src/auth/current-auth.decorator.ts:9` | `as AuthContext` маскує `undefined`, якщо `@CurrentAuth()` колись поставлять на `@Public()`-маршрут | Кидати `UnauthorizedException`/`Error` при відсутньому `req.auth` або повертати `AuthContext | undefined` |

### Про тест гонки AC1.11 (`auth-register.int-spec.ts:52-75`)

Тест детермінований: результат «один fulfilled, один `ConflictException`, рядки 1/1/1/1/1» не залежить від порядку — другий
`INSERT` або чекає на unique-індекс до `COMMIT` першого, або приходить після нього; обидва шляхи дають 23505 → P2002. Варіант
з `RACE@` у обхід нормалізації — хороша перевірка саме citext. Обмеження (не зауваження): тест пройшов би й при послідовному
виконанні, тобто він доводить коректність результату, а не те, що конкуренція справді сталась; для цієї властивості цього
достатньо.

## Покриття AC

Звірено з мапінгом `design.md` §5: AC1.1–AC1.23, AC2.1–AC2.10, AC3.1–AC3.9, AC4.1–AC4.4, CSRF, guard, Env, Pool — усі
мають тести на вказаному рівні. Тлумачення AC2.5 vs AC2.7 (порожній пароль на login → 400) зафіксоване тестом, як у дизайні.

## Вердикт: APPROVED

Блокерів і major немає. M1–M3 бажано закрити до злиття або окремим follow-up (M2 — tech-тікет, оцінка security-reviewer),
nit — на розсуд автора. Умова злиття — зелений CI (`test:e2e` рев'юер локально не запускав, див. вище).

---

## Re-review — 2026-12-13 10:23 (`dc5dbe5..4ff1955`)

**Перевірки рев'юера на `4ff1955`:** `pnpm build` ✅, `pnpm typecheck` ✅, `pnpm lint` ✅ (0 warnings), `pnpm test` ✅ (12 / 187),
`pnpm test:e2e` ✅ (10 файлів / 142 тести, разом з int). CI на `4ff1955` — in progress на момент рев'ю.

| # | Статус | Коментар |
| --- | --- | --- |
| M1 | ✅ виправлено | `test/support/db.ts`: `installFailureTrigger(prisma, table)` / `dropFailureTriggers(prisma)` — один набір імен (`crm_test_fail_<table>`, `crm_test_fail()`), тип `FailureTable` обмежує таблиці (інтерполяція в DDL безпечна). `resetDatabase()` ідемпотентно прибирає тригери **перед** `TRUNCATE`, тож лишки від вбитого прогону більше не ламають наступний. `CREATE OR REPLACE TRIGGER` потребує PG ≥ 14 — у compose і CI `postgres:17-alpine`, ок. Дублікати SQL з e2e/int прибрано |
| M2 | ↪ follow-up | Винесено в `CRM-030` (BACKLOG): у фільтрі логувати лише name/code для помилок Prisma. Прийнято |
| M3 | ✅ виправлено | `@ApiPayloadTooLargeResponse` на register/login, `@ApiInternalServerErrorResponse` на register; e2e `/docs-json` перевіряє `413`/`500` |
| N6 | ✅ виправлено | `design.md` §6/§7 — exact pin |
| N7 | ✅ виправлено | `CurrentAuth` при відсутньому `req.auth` кидає 401 (fail closed) |
| N1–N5 | — | Не змінювались; nit, не блокують |
| security #3 | ✅ | `AccessPayload` вимагає `exp`/`iat` (`int`). Unit-тест на токен без `exp` і без `iat` з правильним секретом + e2e-кейс «no exp (correct secret)» у AC3.3. Коректно: `jsonwebtoken` без `exp` токен приймає |
| security #5 | ✅ | `@Public()` перенесено з класу `HealthController` на методи `health`/`ready` — новий метод у контролері вже не стане публічним випадково; e2e `/health`, `/ready` зелені |
| QA G4 | ✅ | e2e: лише `refresh_token` cookie → `me` 401 |

**Нові дрібниці (nit, не блокують):**
- R1 nit — `apps/api/test/auth-me.e2e-spec.ts` (тест «QA G4»): `expect(body.user.id).toBeDefined()` нічого не перевіряє, `body` можна не деструктурувати.
- R2 nit — `design.md` §8 R10 досі каже «`db:drift` у CI іде до тестів» як мітигацію; тепер мітигація — прибирання в `resetDatabase()`. Варто оновити рядок.

## Вердикт після re-review: APPROVED

Усі minor закриті (M2 — свідомо в CRM-030), нових blocker/major/minor немає. Злиття — після зеленого CI на `4ff1955`.
