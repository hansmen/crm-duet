# CRM-004 — Security review

**Рев'юер:** @security-reviewer · **PR:** #3 (`feature/CRM-004-prisma`) · **Дата:** 2026-12-13

**Зона ураження** (`git diff origin/main...HEAD -- apps .github package.json pnpm-workspace.yaml .env.example .gitignore`, 40 файлів):
Prisma 7 + `@prisma/adapter-pg` (`PrismaService`, lazy connect), схема `users / workspaces / memberships` і міграція `init`
(citext, enum ролі, FK з cascade), детермінований сид, `GET /ready`, валідація `DATABASE_URL`, guard тестової БД
(`TEST_DATABASE_URL`, `_test`), Postgres-сервіс у CI, нові залежності й build-скрипти.
Нових ендпойнтів з даними, автентифікації, авторизації чи завантаження файлів у цьому PR немає.

## Знахідки

| # | Серйозність | Файл:рядок | Проблема | Сценарій атаки | Рекомендація |
| --- | --- | --- | --- | --- | --- |
| 1 | minor | `pnpm-lock.yaml:3537` (`@prisma/config@7.10.1` → `effect@3.20.0`); `apps/api/package.json` (`prisma@7.10.1`) | `pnpm audit --prod` — **1 high**: GHSA-7589-6fvf-x4pw, ReDoS у `Schema.TemplateLiteral` пакета `effect <=3.22.0`. Шлях: `@prisma/client > prisma (peer) > @prisma/config > effect`. | Реального сценарію для API немає: `effect` використовується лише Prisma CLI для розбору `prisma.config.ts` (вхід контролює розробник); рантайм `@prisma/client` і згенерований клієнт `effect` не імпортують (перевірено grep). Тому severity знижено до minor, але чекліст вимагає задокументувати high. | Задокументувати як прийнятий ризик (цей файл). Окремим тікетом: `pnpm.overrides` `effect: ^3.22.1` з перевіркою `db:*`-скриптів, або оновлення Prisma, щойно вийде патч. Не блокує merge. |
| 2 | minor | `apps/api/prisma/seed-data.ts:42-46` (`assertSeedAllowed`) | Захист сиду — deny-list: відмова лише при явному `NODE_ENV=production`. | Оператор запускає `pnpm db:setup` / `pnpm db:seed` з shell, де `DATABASE_URL` вказує на production, а `NODE_ENV` не встановлено (типово для разових CLI-команд; `prisma.config.ts` не перезаписує вже задані змінні, а prod-`.env` може не містити `NODE_ENV`). У prod з'являються воркспейси «Acme Sales»/«Globex Partners» з відомими UUID і owner/admin-членствами користувачів `*@*.test`. Зараз увійти неможливо (`passwordHash = null`), але з CRM-005 це стане потенційною точкою захоплення, якщо реєстрація/вхід дозволить «доналаштувати» пароль існуючому користувачу з `null`-хешем. | (а) Перейти на allow-list: сид лише при `NODE_ENV ∈ {development, test}` або з явним прапорцем (`ALLOW_SEED=1`). (б) Вимога до CRM-005: користувач з `passwordHash = null` не може увійти, а реєстрація на існуючий email не встановлює йому пароль. Не блокує merge (зараз немає логіну). |

Інших знахідок із реальним сценарієм немає.

## Що перевірено (без знахідок)

**Витік деталей БД (`/ready`, логи)**
- `apps/api/src/health/readiness.service.ts`: клієнту — лише `503 {"message":"Database is not reachable", ...}`; деталі драйвера — тільки в server-лог (`Logger.warn`). E2E `test/ready.e2e-spec.ts` перевіряє, що тіло не містить user/password/host/port.
- Емпірично (локальний PostgreSQL, неправильні креденшели / неіснуючий хост / неіснуюча БД): повідомлення Prisma у лозі мають вигляд `password authentication failed for user "crm"`, `Can't reach database server at nohost.invalid` — **пароль і повний URL не потрапляють** у лог; ім'я користувача й хост у server-лозі прийнятні.
- Таймаут перевірки 2 с + `connectionTimeoutMillis: 5000` у пулі: `/ready` не зависає (AC4.4 покрито e2e «black hole»).
- `/ready` публічний і без rate limit, але робить лише `SELECT 1` з пулу; окремого сценарію DoS понад звичайний флуд будь-якого ендпойнту немає. Примітка на майбутнє: при підключенні `@nestjs/throttler` явно вирішити політику для `/health` і `/ready` (probes не мають отримувати 429).

**Env-валідація і секрети**
- `DATABASE_URL` валідується `postgresUrl` (Zod `z.url` з protocol/hostname); повідомлення про помилку фіксоване, значення не ехо-ується — покрито unit-тестами (AC7.5, перевірка `secretpw`).
- `resolveTestDatabaseUrl` — усі три повідомлення про помилку без значення URL (unit-тести). Перевірено вручну: `pnpm db:test:migrate` з `TEST_DATABASE_URL=.../crm` відмовляє, у виводі пароль відсутній; `pnpm db:seed` з `NODE_ENV=production` відмовляє до підключення, пароль у виводі відсутній.
- `.env.example` — лише dev-плейсхолдери (`crm_dev_password`, `replace_me_with_long_random_string_*`); `.env` у `.gitignore` і не трекається (`git ls-files`); `apps/api/src/generated/` проігноровано.
- `TEST_DATABASE_URL` не входить у runtime-схему (AC7.3) — production його не потребує.

**Захист тестів від запису в не-тестову БД**
- Єдине джерело правил — `apps/api/test/support/test-database.ts`; без fallback на `DATABASE_URL`; ім'я БД з `pathname` мусить закінчуватись на `_test`.
- `setup-test-env.ts` підміняє `DATABASE_URL` на перевірений test URL до імпорту `AppModule`; `global-setup.ts` і `prisma.test.config.ts` (`db:test:migrate`, `db:test:reset`, `db:drift`) проходять через той самий guard.
- `resetDatabase` виконує `TRUNCATE` лише після перевірки `SELECT current_database()` на `_test` — другий рубіж.
- Перевірено спробу обходу через query-параметр (`...crm_test?database=crm`): `pg-connection-string` бере ім'я БД із шляху, параметр ігнорується — обходу немає.
- Інших деструктивних операцій (`DROP`, `deleteMany`, `$executeRawUnsafe`, `$queryRawUnsafe`) у тестах і коді немає; усі raw-запити — tagged template (`$queryRaw\`...\``), без конкатенації.

**Сид у production** — див. знахідку #2; сид транзакційний, нічого не видаляє, паролів не містить (`passwordHash: null`), email-и в зарезервованому TLD `.test`.

**citext / унікальність email** — `email CITEXT NOT NULL` + `UNIQUE INDEX users_email_key`: унікальність без урахування регістру на рівні БД; `normalizeEmail` = `trim().toLowerCase()`. Примітка для CRM-005 (не знахідка): для не-ASCII адрес правила `lower()` PostgreSQL і `toLowerCase()` JS можуть відрізнятися — під час логіну шукати за нормалізованим email і покладатися на citext-порівняння.

**Схема і майбутня тенантність** — `memberships.workspace_id`/`user_id` — FK з `ON DELETE CASCADE` (видалення воркспейсу/користувача прибирає членства, сирітських записів немає); `@@unique([workspaceId, userId])` з `workspace_id` першим обслуговує фільтр за воркспейсом; роль без default (явний вибір). Бізнес-запитів до тенантних таблиць у цьому PR немає — швидкий аудит `tenant-isolation` по `apps/api/src/**/*.service.ts` порожній.

**CI (`.github/workflows/ci.yml`)** — `permissions: contents: read`; тригер `pull_request` (не `pull_request_target`), тож код з форків не отримує секретів; секрети GitHub не використовуються; пароль `crm_ci_password` — лише для ефемерного сервісу `postgres:17-alpine` на runner; `--frozen-lockfile`.

**Supply chain** — точні версії: `prisma`, `@prisma/client`, `@prisma/adapter-pg` = `7.10.1`, `pg`/`@types/pg` = `8.23.1`, `tsx` = `4.23.15`; `onlyBuiltDependencies` обмежено `prisma` і `@prisma/engines` (потрібні для завантаження schema engine); `postinstall: prisma generate` запускає лише локальний бінарник з lockfile і не потребує БД/`.env`.

## Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm audit --prod` | ⚠️ 1 high (`effect`, лише Prisma CLI) — знахідка #1, задокументовано |
| `pnpm test` | ✅ 40/40 |
| `TEST_DATABASE_URL=…/crm pnpm db:test:migrate` | ✅ відмова guard, пароль не в виводі |
| `NODE_ENV=production pnpm db:seed` | ✅ `Refusing to seed: NODE_ENV=production`, пароль не в виводі |
| Проба повідомлень драйвера (bad password / bad host / bad db) | ✅ пароль і URL не в повідомленнях |
| `pnpm test:e2e` | ⏭ not run — QA вже прогнав (50/50), паралельно працює code-reviewer зі спільною `crm_test` (TRUNCATE конфліктував би) |

## Вердикт: approve

Блокерів і major немає. Дві minor-знахідки — у follow-up (override `effect` / оновлення Prisma; allow-list для сиду + вимога до CRM-005 щодо `passwordHash = null`).
