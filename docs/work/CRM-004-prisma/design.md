# CRM-004: Prisma — підключення, перша міграція (users, workspaces, memberships), сид, `/ready` — Design

- **Автор:** @solution-architect, 2026-12-12
- **Вхід:** `brief.md`, `spec.md` (S1–S7, BR1–BR15, відкриті питання 1–8), ADR 0001, `apps/api/**`, `.github/workflows/ci.yml`, `.env.example`, `docker-compose.yml`
- **ADR:** [`docs/adr/0002-prisma-7-driver-adapter-and-test-database.md`](../../adr/0002-prisma-7-driver-adapter-and-test-database.md) — accepted
- **Наступний етап:** @database-engineer (схема + міграція + сид), далі @backend-developer, @devops-engineer

---

## 0. Spike — результати (Prisma 7.10.1, PostgreSQL 16.15, Node 22.23.5, TS 6.0.3, Vitest 4.1.12)

Spike у scratch-папці поза репозиторієм; тимчасові бази `crm_spike_*` створено й видалено, `crm_test` — лише `SELECT 1`.

| Що перевірено | Результат |
| --- | --- |
| Версії в registry | `prisma` latest = **8.0.0-rc.43** (RC, `@prisma/client@8` не існує); `@prisma/client` = `@prisma/adapter-pg` = **7.10.1**; `prisma@7.10.1` — стабільний; `pg` 8.23.1, `@types/pg` 8.23.1. **`pnpm add prisma` без версії поставить RC → завжди `-E prisma@7.10.1`.** |
| Генератор `prisma-client` + `moduleFormat="esm"` + `importFileExtension="js"`, output `../src/generated/prisma` | ✅ генерує `.ts` з імпортами `./x.js`. Без `importFileExtension` імпорти `./x.ts` → ламають `tsc` emit |
| `tsc --noEmit` і `tsc` emit з `nodenext` (tsconfig як у `apps/api`) | ✅; emitted ESM запускається `node dist/...` |
| `prisma generate` без `DATABASE_URL` | ✅ лише якщо в `prisma.config.ts` `url: process.env['DATABASE_URL']`; з `env('DATABASE_URL')` падає `PrismaConfigEnvError` |
| `process.loadEnvFile` у `prisma.config.ts` | ✅ не перезаписує наявні змінні (поведінка як у `ConfigModule`: runtime env виграє) |
| NestJS DI під Vitest (`PrismaService(ConfigService)` без `@Inject`) | ✅ decorator metadata емітиться (Vite 8/oxc, `emitDecoratorMetadata` з tsconfig — tsconfig має покривати `test/`) |
| Лінивість | ✅ `new PrismaClient({adapter})` і навіть `$connect()` з недоступним URL не кидають; помилка — лише на першому запиті |
| Закритий порт | `$queryRaw` → `P2010`, повідомлення містить `127.0.0.1:1` (тобто **текст драйвера містить хост/порт — у відповідь не віддавати**), ~70 мс |
| «Чорна діра» (TCP accept без відповіді) | без `connectionTimeoutMillis` pg чекає вічно; з `connectionTimeoutMillis: 2000` → помилка через 2002 мс |
| citext `@unique` | ✅ `findUnique({ email: 'ALICE@ACME.TEST' })` знаходить `alice@acme.test`; дубль через Prisma → `P2002`; сирим SQL → `P2010`, `meta.driverAdapterError.cause.originalCode = '23505'` |
| enum ролі, сирий SQL `'superadmin'` | відхилено, SQLSTATE `22P02` (invalid input value for enum) |
| FK неіснуючий workspace | `P2003` |
| `migrate deploy` двічі | ✅ 2-й раз: «No pending migrations to apply.», exit 0 |
| Дрейф: `migrate diff --from-config-datasource --to-schema ... --exit-code` | ✅ «No difference detected», exit 0. `--from-migrations` у v7 вимагає `shadowDatabaseUrl` у конфігу → не використовуємо |
| `migrate dev --create-only` на мігрованій БД | ✅ порожня міграція (дрейфу немає) |
| Альтернатива `unique index on lower(email)` | Prisma 7 ігнорує expression-індекс (дрейфу теж немає), але втрачається `@unique` у клієнті → відхилено |
| `postgresqlExtensions` (preview) + `extensions = [citext]` | ✅ `migrate diff --from-empty` сам генерує `CREATE EXTENSION IF NOT EXISTS "citext"`; дрейфу немає |
| Сид через `prisma db seed` → `tsx prisma/seed.ts` | ✅ ESM + top-level await; з `NODE_ENV=production` exit 1. `node prisma/seed.ts` (native strip-types) **не працює**: не резолвить `.js`→`.ts` у згенерованому клієнті |
| `prisma.test.config.ts` (`--config`) з guard `_test` | ✅ `migrate deploy/status` іде в тестову БД; ім'я без `_test` → CLI відмовляє |
| Запуск CLI з Vitest globalSetup: `execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate','deploy','--config','prisma.test.config.ts'])` | ✅ ~0.85 с, кросплатформно |
| oxlint `--type-aware src/` | генерований код лінтується, якщо не в ignore → додати `ignorePatterns` |
| pnpm 10 | «Ignored build scripts: @prisma/engines, prisma»; CLI сам докачує schema-engine при першому запуску. Дозволяємо явно в `onlyBuiltDependencies` |
| `prisma init` | **не запускати в репо**: окрім файлів ставить Prisma-скіли в `.claude/skills`, `.agents/`, `.windsurf/`, створює `.env` і `prisma7.config.ts` |
| `prisma migrate reset` з-під агента | **Prisma 7.10 блокує** (детектує AI-агента, вимагає згоди користувача) → дизайн не залежить від `migrate reset` |

---

## 1. Огляд

### Модулі та файли (`apps/api`)

| Шлях | Новий/зміна | Призначення |
| --- | --- | --- |
| `prisma/schema.prisma` | новий | Схема (§3) |
| `prisma/migrations/<ts>_init/migration.sql`, `prisma/migrations/migration_lock.toml` | новий | Перша міграція, комітиться |
| `prisma/seed-data.ts` | новий | Константи сиду (ID, email, ролі), `assertSeedAllowed(env)`, `runSeed(prisma)` |
| `prisma/seed.ts` | новий | CLI-вхід сиду: guard → клієнт з `DATABASE_URL` → `runSeed` → `$disconnect`; exit 1 при помилці |
| `prisma.config.ts` | новий | CLI-конфіг (schema, migrations, seed, datasource) |
| `prisma.test.config.ts` | новий | Те саме, але datasource = guarded `TEST_DATABASE_URL` |
| `src/generated/prisma/**` | генерується | Prisma Client; у `.gitignore` і oxlint ignore |
| `src/prisma/prisma.module.ts` | новий | `@Global()`, providers/exports `PrismaService` |
| `src/prisma/prisma.service.ts` | новий | `extends PrismaClient`, адаптер `PrismaPg`, `OnModuleDestroy → $disconnect()` |
| `src/health/readiness.service.ts` | новий | `check()`: `SELECT 1` з таймаутом 2000 мс → 503 |
| `src/health/health.controller.ts` | зміна | + `GET /ready` (version-neutral), Swagger-декоратори для `/health` і `/ready` |
| `src/health/health.module.ts` | зміна | + provider `ReadinessService` |
| `src/app.module.ts` | зміна | + `PrismaModule` |
| `src/config/env.schema.ts` | зміна | `DATABASE_URL` → `postgresUrl` (postgresql:// або postgres://), експорт `postgresUrl` |
| `src/common/normalize-email.ts` | новий | BR2 `normalizeEmail()` |
| `test/support/test-database.ts` | новий | `resolveTestDatabaseUrl(env)` — єдине джерело guard-у BR14 |
| `test/support/setup-test-env.ts` | новий | Vitest `setupFiles` для e2e: env → `DATABASE_URL := TEST_DATABASE_URL`, `NODE_ENV=test` |
| `test/support/global-setup.ts` | новий | Vitest `globalSetup` для e2e: guard + `prisma migrate deploy --config prisma.test.config.ts` |
| `test/support/db.ts` | новий | `createTestPrisma()`, `resetDatabase(prisma)` (TRUNCATE з перевіркою `current_database()`), `sqlState(err)` |
| `test/integration/*.int-spec.ts` | новий | Інтеграційні тести S1–S3 |
| `test/ready.e2e-spec.ts` | новий | S4 |
| `test/app.e2e-spec.ts` | зміна | + AC1.24, AC4.8 |
| `vitest.config.e2e.ts` | зміна | include int+e2e, setupFiles, globalSetup, `fileParallelism: false` |
| `package.json`, `.oxlintrc.json` | зміна | скрипти, залежності, ignore |

Корінь репо: `package.json` (db-скрипти), `pnpm-workspace.yaml` (`onlyBuiltDependencies`), `.gitignore`, `.env.example`, `.github/workflows/ci.yml`, `README.md`, `PROJECT_STATUS.md`.

### Залежності модулів

```
AppModule
 ├─ ConfigModule (global, validateEnv)
 ├─ PrismaModule (@Global) ── PrismaService ──(ConfigService: DATABASE_URL)──► PrismaPg ► pg.Pool ► PostgreSQL
 └─ HealthModule
      HealthController ── GET /health → { status: 'ok' }      (БД не чіпає)
                       └─ GET /ready  → ReadinessService.check() → PrismaService.$queryRaw`SELECT 1`
```

Controller → Service → PrismaService: контролер не звертається до Prisma напряму.

### `PrismaService` (контракт для @backend-developer)

```ts
// src/prisma/prisma.service.ts
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: ConfigService<Env, true>) {
    super({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL', { infer: true }),
        connectionTimeoutMillis: 5_000, // без цього pg чекає з'єднання вічно (spike)
      }),
    });
  }
  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
```

- Імпорт клієнта: `import { PrismaClient } from '../generated/prisma/client.js'` (відносний; **не** `@prisma/client`).
  Типи/помилки: `import { Prisma } from '../generated/prisma/client.js'` → `Prisma.PrismaClientKnownRequestError`.
- **Без `onModuleInit`/`$connect()`** (відкрите питання 2): клієнт лінивий, старт без БД не падає (AC4.6);
  `$connect()` у v7 з адаптером все одно не перевіряє з'єднання (spike), тож fail-fast він не дав би.
  Обґрунтування, чому процес **не** падає без БД: readiness-модель (BR12) — оркестратор не дає трафік, доки `/ready` ≠ 200,
  а рестарт-цикл через тимчасову недоступність БД гірший.
- Логування запитів Prisma не вмикаємо (за замовчуванням вимкнено).

---

## 2. API-контракт

| Метод | Шлях | Auth | Запит | Відповідь | Помилки |
| --- | --- | --- | --- | --- | --- |
| GET | `/health` | — | — | `200 { "status": "ok" }` (без змін) | — |
| GET | `/ready` | — | — | `200 { "status": "ok" }` | `503` (БД недоступна/таймаут) |

- Обидва version-neutral (`@Controller({ version: VERSION_NEUTRAL })`); `/v1/ready`, `/v1/health`, `POST /ready` → 404 у форматі `AllExceptionsFilter` (поведінка Nest за замовчуванням, лише тести).
- **Тіло 200 `/ready` — рівно `{ "status": "ok" }`** (відкрите питання 4). `checks.database` не додаємо: одна залежність,
  деталі не потрібні жодному споживачу; коли з'явиться Redis — розширимо разом із переходом на terminus (ADR 0002).
- **503** — `throw new ServiceUnavailableException('Database is not reachable')` → фільтр дає:

```json
{ "statusCode": 503, "error": "SERVICE_UNAVAILABLE", "message": "Database is not reachable", "path": "/ready", "timestamp": "2026-12-12T22:00:00.000Z" }
```

  Однакове повідомлення для помилки й таймауту (AC4.3). Деталі — лише в лог:
  `Logger.warn('Readiness check failed: ' + (timeout ? 'timed out after 2000 ms' : err.message))` (без стека, без URL;
  текст pg може містити host:port — це прийнятно лише в серверному лозі).

### `ReadinessService`

```ts
export const READINESS_TIMEOUT_MS = 2_000; // ≤ 3 с з запасом на HTTP (AC4.4)

async check(): Promise<{ status: 'ok' }> {
  // Promise.race([this.prisma.$queryRaw`SELECT 1`, timeout(READINESS_TIMEOUT_MS)])
  // finally clearTimeout; будь-яка помилка/таймаут → log + ServiceUnavailableException
}
```

- Перевірка на **кожен** запит, без кешу (AC4.5).
- Таймаут — константа в коді, не env (YAGNI). Пул має власний `connectionTimeoutMillis: 5000`, тож «повислі»
  спроби з'єднання не накопичуються довше 5 с.

### Swagger
- `/health`: `@ApiOkResponse({ schema: { example: { status: 'ok' } } })`.
- `/ready`: `@ApiOperation`, `@ApiOkResponse({ schema: { example: { status: 'ok' } } })`, `@ApiServiceUnavailableResponse({ description: 'Database is not reachable' })`.
- AC4.10: `GET /docs-json` містить `paths['/ready'].get.responses` з ключами `200` і `503`, а також `paths['/health']`.

---

## 3. Модель даних (ТЗ для @database-engineer)

Конвенції: UUID PK з **DB-default** `gen_random_uuid()` (вбудовано з PG13 → сирі SQL-вставки в тестах не потребують id);
`timestamptz(3)`; snake_case у БД через `@map`/`@@map`; `updated_at` має і `@default(now())`, і `@updatedAt`
(сирий INSERT не мусить передавати його; оновлює лише Prisma — тригерів не робимо).

### `users`
| Поле (Prisma / колонка) | Тип БД | Null | Default | Обмеження |
| --- | --- | --- | --- | --- |
| `id` / `id` | `uuid` | ні | `gen_random_uuid()` | PK |
| `email` / `email` | `citext` | ні | — | UNIQUE `users_email_key` (case-insensitive через citext — BR1, BR3). Без ліміту довжини (AC1.8 ≥ 254 ✓) |
| `passwordHash` / `password_hash` | `text` | так | — | BR10: у CRM-004 завжди `null` |
| `createdAt` / `created_at` | `timestamptz(3)` | ні | `now()` | |
| `updatedAt` / `updated_at` | `timestamptz(3)` | ні | `now()` | `@updatedAt` |

### `workspaces`
| Поле | Тип БД | Null | Default | Обмеження |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | ні | `gen_random_uuid()` | PK |
| `name` | `text` | ні | — | **не** унікальне (BR4). Slug не вводимо (питання 10 → CRM-006) |
| `createdAt` / `created_at`, `updatedAt` / `updated_at` | `timestamptz(3)` | ні | `now()` | |

### `memberships` (таблиця тенанта, BR8)
| Поле | Тип БД | Null | Default | Обмеження |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | ні | `gen_random_uuid()` | PK (сурогатний — під майбутні `/members/:id`) |
| `userId` / `user_id` | `uuid` | ні | — | FK → `users.id` **ON DELETE CASCADE** |
| `workspaceId` / `workspace_id` | `uuid` | ні | — | FK → `workspaces.id` **ON DELETE CASCADE** |
| `role` / `role` | enum `membership_role` (`owner`,`admin`,`member`) | ні | **немає** | BR5; невідоме значення → SQLSTATE `22P02` |
| `createdAt` / `created_at`, `updatedAt` / `updated_at` | `timestamptz(3)` | ні | `now()` | `updated_at` додаємо — роль змінюється (AC1.22) |

- **Унікальність:** `@@unique([workspaceId, userId])` → `memberships_workspace_id_user_id_key` (BR6). Порядок колонок
  саме такий: `workspace_id` — провідна колонка, тож цей індекс **і є** індексом для пошуку за `workspace_id` (BR8/AC1.23).
- **Індекс:** `@@index([userId])` → `memberships_user_id_idx` (пошук «мої воркспейси» для CRM-005/006 і FK-каскад по user).
- **Каскади:** видалення user/workspace видаляє лише memberships (AC1.20–1.21). `onUpdate` — Prisma-default (Cascade), PK не змінюються.
- Ролі без default (AC1.15: відсутня роль → not-null помилка).
- BR7 (≥ 1 owner) у БД **не** гарантуємо — CRM-006 (обґрунтування в spec).

### Еталонна схема (звір, а не копіюй сліпо; верифікована в spike)

```prisma
generator client {
  provider            = "prisma-client"
  output              = "../src/generated/prisma"
  moduleFormat        = "esm"
  importFileExtension = "js"
  previewFeatures     = ["postgresqlExtensions"]
}

datasource db {
  provider   = "postgresql"
  extensions = [citext]
}

enum MembershipRole {
  owner
  admin
  member

  @@map("membership_role")
}

model User {
  id           String       @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  email        String       @unique @db.Citext
  passwordHash String?      @map("password_hash")
  createdAt    DateTime     @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt    DateTime     @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(3)
  memberships  Membership[]

  @@map("users")
}
// Workspace, Membership — за таблицями вище (relation onDelete: Cascade).
```

Міграція: `<timestamp>_init`. Очікуваний SQL (spike): `CREATE SCHEMA IF NOT EXISTS "public"`, `CREATE EXTENSION IF NOT EXISTS "citext"`,
`CREATE TYPE "membership_role"`, 3× `CREATE TABLE`, 3 індекси, 2 FK `ON DELETE CASCADE`. Нічого, чого немає в PG16 (AC2.6).

### Конфіги Prisma CLI

```ts
// apps/api/prisma.config.ts
import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Same lookup as ConfigModule (apps/api/.env, then repo root .env); real env vars win.
for (const file of ['.env', '../../.env']) {
  if (existsSync(file)) process.loadEnvFile(file);
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'tsx prisma/seed.ts' },
  // Optional on purpose: `prisma generate` (postinstall) must work without .env.
  datasource: { url: process.env['DATABASE_URL'] },
});
```

```ts
// apps/api/prisma.test.config.ts — used via `--config prisma.test.config.ts`
import { defineConfig } from 'prisma/config';
import base from './prisma.config.js';
import { resolveTestDatabaseUrl } from './test/support/test-database.js';

export default defineConfig({ ...base, datasource: { url: resolveTestDatabaseUrl(process.env) } });
```

### Сид (`prisma/seed-data.ts` + `prisma/seed.ts`)

- Константи (експортуються для тестів, AC3.4): фіксовані UUID у валідному v4-форматі, наприклад
  `WS_ACME = '10000000-0000-4000-8000-000000000001'`, `WS_GLOBEX = '…0002'`, users `20000000-0000-4000-8000-00000000000N`,
  memberships `30000000-0000-4000-8000-00000000000N`. Склад — рівно таблиця S3 (2 / 5 / 6).
- `assertSeedAllowed(env)`: `NODE_ENV === 'production'` → `throw new Error('Refusing to seed: NODE_ENV=production')`.
  У `seed.ts` викликається **до** створення клієнта; помилка → `console.error(message)`, `process.exitCode = 1` (AC3.9).
- `runSeed(prisma)`: одна інтерактивна транзакція `prisma.$transaction(async (tx) => …)` (AC3.7):
  - workspaces: `upsert({ where: { id }, create: { id, name }, update: { name } })` (AC3.5);
  - users: `upsert({ where: { id }, create: { id, email, passwordHash: null }, update: { email, passwordHash: null } })`;
  - memberships: `upsert({ where: { workspaceId_userId: {…} }, create: { id, workspaceId, userId, role }, update: { role } })`.
  - Без `delete*` (AC3.6). Email-и в константах уже нормалізовані; пропустити через `normalizeEmail` для явності.
  - Відомий кейс: якщо в БД є чужий user з email сиду, але іншим id → `P2002`, транзакція відкочується, exit 1 — це
    очікувано (README: «видаліть конфліктний запис»). Цей самий сценарій — природний тест атомарності (AC3.7) без тестових хуків у коді.
- Сид-клієнт: `new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) })`; `DATABASE_URL`
  уже завантажено `prisma.config.ts` (сид запускається через `prisma db seed`).

---

## 4. Авторизація та ізоляція

- `/health`, `/ready` — анонімні. Нових `/v1`-маршрутів немає (AC1.24 → 404).
- Тенантність на рівні даних: `memberships.workspace_id` NOT NULL + FK + індекс (провідна колонка unique). `users`,
  `workspaces` — не бізнес-таблиці тенанта (BR8, виняток зафіксовано в brief).
- API-тест ізоляції «A не бачить B» — N/A у CRM-004, обов'язковий з CRM-006.

### Ізоляція тестової БД (S5, BR14) — відкрите питання 6

`resolveTestDatabaseUrl(env): string` (`test/support/test-database.ts`), єдине джерело правил:
1. немає/порожній `TEST_DATABASE_URL` → `Error('TEST_DATABASE_URL is not set …')` (AC5.3, без fallback);
2. не `postgresql://`/`postgres://` URL з хостом (схема `postgresUrl` з `env.schema.ts`) → `Error('TEST_DATABASE_URL must be a postgresql:// URL')` (AC7.4);
3. ім'я бази (`new URL(url).pathname.slice(1)`) не закінчується на `_test` → `Error('TEST_DATABASE_URL must point to a database whose name ends with _test')` (AC5.4).
Значення URL у повідомленнях **не друкується** (AC7.5).

Хто викликає guard: `test/support/setup-test-env.ts` (кожен e2e/int воркер), `test/support/global-setup.ts`
(до міграцій), `prisma.test.config.ts` (CLI), `test/support/db.ts#createTestPrisma`. Додатково `resetDatabase()` перед
`TRUNCATE` перевіряє `SELECT current_database()` закінчується на `_test` (defence in depth).

`setup-test-env.ts` (setupFiles, виконується до імпорту тест-файлу, отже до `ConfigModule.forRoot`):
```ts
for (const f of ['.env', '../../.env']) if (existsSync(f)) process.loadEnvFile(f); // не перезаписує наявні
const url = resolveTestDatabaseUrl(process.env);
process.env['DATABASE_URL'] = url;   // AppModule/ConfigModule: runtime env > .env файл
process.env['NODE_ENV'] = 'test';
```
Так `AppModule` в e2e гарантовано ходить у `crm_test` (AC5.1), а `pnpm test` (юніти) взагалі не має БД-з'єднань.

### Де живуть тести (питання 6) і конфіг Vitest

- `pnpm test` (`vitest.config.ts`, без змін) — **лише юніти**, без БД, без мережі. Мусить проходити без Postgres.
- `pnpm test:e2e` (`vitest.config.e2e.ts`) — усе, що потребує PostgreSQL: `test/integration/*.int-spec.ts` + `test/*.e2e-spec.ts`.
  Окремого `test:int` не вводимо: п'ять перевірок CLAUDE.md, `pnpm check`, `scripts/check.cmd`, CI лишаються як є.

```ts
// vitest.config.e2e.ts
test: {
  globals: true, root: './',
  include: ['test/**/*.e2e-spec.ts', 'test/**/*.int-spec.ts'],
  setupFiles: ['./test/support/setup-test-env.ts'],
  globalSetup: ['./test/support/global-setup.ts'],
  fileParallelism: false,      // одна БД на всі файли → послідовно (AC5.5)
  hookTimeout: 30_000,
}
```
`global-setup.ts`: guard → `execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--config', 'prisma.test.config.ts'], { stdio: 'inherit' })`
(ідемпотентно, ~1 с; робить AC5.6 автоматичним, у CI — no-op після явного кроку).
Кожен int-файл: `beforeEach(resetDatabase)` (TRUNCATE `memberships, users, workspaces` CASCADE) і готує свої дані;
`afterAll($disconnect)`.

`sqlState(err)`: для `PrismaClientKnownRequestError` повертає `err.meta?.driverAdapterError?.cause?.originalCode`
(сирий SQL, `P2010`) — тести обмежень БД перевіряють SQLSTATE `23505`/`23503`/`23502`/`22P02`.

---

## 5. Мапінг AC → тести

Позначки: **U** — юніт (`pnpm test`), **I** — інтеграційний (`pnpm test:e2e`, реальна БД), **E** — e2e HTTP (`pnpm test:e2e`), **CI** — крок workflow, **QA** — ручна/скриптова перевірка QA.

| AC | Рівень | Файл / де | Примітка |
| --- | --- | --- | --- |
| AC1.1–1.2 | I | `test/integration/schema.int-spec.ts` | через `PrismaService` |
| AC1.3 | I | там само | сирий `INSERT … (email) VALUES (NULL)` → `23502` |
| AC1.4 | I | там само | Prisma `P2002`, count не змінився |
| AC1.5 | I | там само | сирий SQL `ALICE@Acme.Test` → `23505` |
| AC1.6 | U | `src/common/normalize-email.spec.ts` | 3 кейси з AC |
| AC1.7 | I | `schema.int-spec.ts` | між create і update `await sleep(10)` (точність timestamptz(3)) |
| AC1.8 | I | там само | 254 символи |
| AC1.9–1.11 | I | там само | AC1.10 — сирий SQL `name NULL` → `23502` |
| AC1.12–1.13 | I | там само | |
| AC1.14 | I | там само | сирий SQL `superadmin`/`OWNER`/`''` → `22P02` |
| AC1.15 | I | там само | без default: сирий SQL без `role`/`user_id`/`workspace_id` → `23502` |
| AC1.16–1.17 | I | там само | `P2002`; рівно 1 membership лишився з `member` |
| AC1.18–1.19 | I | там само | `P2003` |
| AC1.20–1.21 | I | там само | каскади |
| AC1.22 | I | там само | той самий `id` |
| AC1.23 | I | `test/integration/seed.int-spec.ts` | після `runSeed`; + `pg_indexes`: індекс з провідною `workspace_id` на `memberships` |
| AC1.24 | E | `test/app.e2e-spec.ts` | `GET /v1/users|workspaces|memberships` → 404 у форматі фільтра |
| AC2.1 | I + CI | `test/integration/migrations.int-spec.ts` | таблиці, `_prisma_migrations`, enum, citext, індекси/FK через `information_schema`/`pg_catalog`. PG16 локально, PG17 у CI (AC2.6) |
| AC2.2–2.3 | I | там само | повторний `migrate deploy` через CLI (як у global-setup): exit 0, stdout містить `No pending migrations`, кількість рядків `_prisma_migrations` і даних та сама |
| AC2.4 | Рев'ю | `git ls-files apps/api/prisma/migrations` | |
| AC2.5 | CI | крок `pnpm db:drift` | `migrate diff --from-config-datasource --to-schema … --exit-code` (див. §6, питання 7) |
| AC2.6 | I + CI | = AC2.1 | |
| AC2.7 | CI + QA | CI (чистий checkout) + QA локально: `rm -rf apps/api/src/generated && pnpm install && pnpm build && pnpm typecheck` | |
| AC3.1 | QA (+I) | `pnpm db:setup` на порожній БД; логіка — `seed.int-spec.ts` | |
| AC3.2, 3.3, 3.5, 3.6, 3.8 | I | `seed.int-spec.ts` | `runSeed` 1–3 рази, модифікації, `zoe@local.test` |
| AC3.4 | I | там само | ID у БД = експортованим константам (детермінованість між БД — наслідок констант) |
| AC3.7 | I | там само | передвставлений `bob@acme.test` з іншим id → `runSeed` кидає, у БД нічого з сиду (крім передвставленого) |
| AC3.9 | U + I | U: `test/unit/seed-guard.spec.ts` (`assertSeedAllowed`); I: `seed.int-spec.ts` — `execFileSync` `tsx prisma/seed.ts` з `NODE_ENV=production`, `DATABASE_URL=<test url>` | exit ≠ 0, stderr містить `production`, кількості незмінні |
| AC3.10 | Рев'ю | — | |
| AC4.1 | E | `test/ready.e2e-spec.ts` | `200`, `content-type` json, тіло рівно `{ status: 'ok' }` |
| AC4.2–4.3 | E | там само | `overrideProvider(PrismaService)` → `new PrismaService(cfg(URL на закритий порт))` (порт: `net` listen(0) → close). Тіло рівно 5 полів; `JSON.stringify(body)` не містить пароля, юзера, хоста/порту, `P2010`, `Can't reach`, `at ` |
| AC4.4 | E (+U) | там само | `net.createServer()` «чорна діра» на listen(0) як хост БД → 503 за < 3000 мс (реально ~2000). U: `readiness.service.spec.ts` з `vi.useFakeTimers()` і `$queryRaw`, що ніколи не резолвиться |
| AC4.5 | E (+U) | там само | `vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('down'))` → 503, наступний → 200 (spike: spyOn працює) |
| AC4.6 | E | там само | app з PrismaService на закритий порт: `app.init()` не кидає, `/health` 200, `/ready` 503 |
| AC4.7 | E | там само | `$queryRaw` замоковано на reject; `/health` 200 рівно `{status:'ok'}`, spy не викликано |
| AC4.8–4.9 | E | `test/app.e2e-spec.ts` | |
| AC4.10 | E | `test/app.e2e-spec.ts` | `/docs-json` |
| AC4.11 | U + E | `src/prisma/prisma.service.spec.ts` (`onModuleDestroy` → `$disconnect` 1 раз; клієнт з URL на порт 1 — лінивий, мережі немає); E — Vitest завершується без hanging handles | |
| AC5.1 | E/I | `setup-test-env.ts` + тест у `test/ready.e2e-spec.ts`: `SELECT current_database()` через `app.get(PrismaService)` = ім'я з `TEST_DATABASE_URL` | |
| AC5.2 | QA | знімок `crm` до/після `pnpm test && pnpm test:e2e` | |
| AC5.3, 5.4, 7.4 | U | `test/support/test-database.spec.ts` | повідомлення містить `TEST_DATABASE_URL`, не містить значення |
| AC5.5 | QA + CI | двічі поспіль + один int-файл окремо (`pnpm --filter @crm/api exec vitest run -c vitest.config.e2e.ts test/integration/seed.int-spec.ts`) | |
| AC5.6 | I | global-setup | на порожній `crm_test` |
| AC6.1–6.5 | CI / рев'ю | `.github/workflows/ci.yml` | |
| AC6.6 | QA (опційно) | гілка з битою міграцією → CI червоний | |
| AC7.1–7.2, 7.5 | U | `src/config/env.schema.spec.ts` | `postgres://` **приймається** (питання 5), `mysql://…secretpw…`/`not-a-url`/`postgresql://` (без хоста) → помилка з `DATABASE_URL`, текст не містить `secretpw` |
| AC7.3 | U | там само | `TEST_DATABASE_URL` не в `envSchema` → старт без неї |
| AC7.6 | Рев'ю | `.env.example`, `README.md` | |

Юніт-файли в `test/` (`test/support/test-database.spec.ts`, `test/unit/seed-guard.spec.ts`) підхоплюються
`vitest.config.ts` (`include: ['**/*.spec.ts']`) і не потребують БД. Перевір, що `*.int-spec.ts`/`*.e2e-spec.ts` туди **не** потрапляють
(закінчення `-spec.ts`, не `.spec.ts` — ✓).

---

## 6. CI, скрипти, env

### Скрипти `apps/api/package.json`

| Скрипт | Команда |
| --- | --- |
| `postinstall` | `prisma generate` |
| `build` | `prisma generate && nest build` |
| `lint` | `oxlint --type-aware src/ test/ prisma/` |
| `db:generate` | `prisma generate` |
| `db:migrate` | `prisma migrate deploy` (dev-БД з `DATABASE_URL`) |
| `db:migrate:dev` | `prisma migrate dev` (лише для створення нових міграцій, dev-БД) |
| `db:seed` | `prisma db seed` |
| `db:test:migrate` | `prisma migrate deploy --config prisma.test.config.ts` |
| `db:test:reset` | `prisma migrate reset --force --config prisma.test.config.ts` (лише для людини; агентам Prisma це блокує, і він їм не потрібен) |
| `db:drift` | `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code --config prisma.test.config.ts` |

### Скрипти кореневого `package.json` (делегують, кросплатформні)

`db:migrate`, `db:migrate:dev`, `db:seed`, `db:test:migrate`, `db:test:reset`, `db:drift` → `pnpm --filter @crm/api <same>`;
`db:setup`: `pnpm db:migrate && pnpm db:seed` (AC3.1 — одна команда). `typecheck`/`check` — без змін.

### Інше в корені
- `pnpm-workspace.yaml`: `onlyBuiltDependencies: ['@prisma/engines', 'prisma']` (schema-engine качається на `install`, а не посеред тесту).
- `.gitignore`: `apps/api/src/generated/`.
- `apps/api/.oxlintrc.json`: `"ignorePatterns": ["src/generated/**"]` (oxlint і так шанує `.gitignore`, але явно надійніше).
- `.env.example`: коментар до `TEST_DATABASE_URL` → «Separate database for integration/e2e tests. Its name must end with `_test`; tests use it instead of `DATABASE_URL` and refuse to start otherwise. Create it once: `createdb crm_test` (or via docker compose exec)». Нових змінних немає.
  `DATABASE_URL` коментар: `postgresql://` або `postgres://`.
- `docker-compose.yml`: без змін (база `crm_test` створюється вручну один раз; init-скрипт — не в скоупі).

### `.github/workflows/ci.yml` (для @devops-engineer)

```yaml
    services:
      postgres:
        image: postgres:17-alpine
        env:
          POSTGRES_USER: crm
          POSTGRES_PASSWORD: crm_ci_password
          POSTGRES_DB: crm_test
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U crm -d crm_test"
          --health-interval 5s --health-timeout 5s --health-retries 10
    env:
      NODE_ENV: test
      CORS_ORIGIN: http://localhost:5173
      DATABASE_URL: postgresql://crm:crm_ci_password@localhost:5432/crm_test?schema=public
      TEST_DATABASE_URL: postgresql://crm:crm_ci_password@localhost:5432/crm_test?schema=public
      JWT_ACCESS_SECRET: ci_access_secret_at_least_32_characters_long
      JWT_REFRESH_SECRET: ci_refresh_secret_at_least_32_characters_long
    steps:
      # checkout, pnpm/action-setup, setup-node 24 — без змін
      - run: pnpm install --frozen-lockfile      # postinstall → prisma generate
      - run: pnpm build
      - run: pnpm typecheck
      - run: pnpm lint
      - run: pnpm db:test:migrate                 # AC6.2: падає → job червоний, тести не стартують
      - run: pnpm db:drift                        # AC2.5: schema.prisma ≡ міграції
      - run: pnpm test
      - run: pnpm test:e2e
```
- Прибрати блок `TODO(CRM-004)` (AC6.4). Усі значення — тестові літерали (AC6.5). Job не стартує кроки, доки service не healthy (GitHub чекає healthcheck сервісу).
- **Питання 7 — drift-check у CI: так**, окремий крок без shadow-БД: порівнюємо щойно мігровану CI-базу зі схемою.
  Ловить «змінили `schema.prisma`, забули міграцію» і «міграцію відредагували руками, схема розійшлась».

---

## 7. План задач

Кожен крок закінчується зеленими перевірками, які до нього застосовні. Нічого не комітити з `.env`.

### @database-engineer
1. **[DB] Залежності** (точні версії, див. §8):
   `pnpm --filter @crm/api add -E @prisma/client@7.10.1 @prisma/adapter-pg@7.10.1 pg@8.23.1`
   `pnpm --filter @crm/api add -D -E prisma@7.10.1 @types/pg@8.23.1 tsx@4.23.15`;
   `onlyBuiltDependencies` у `pnpm-workspace.yaml`; **не** запускати `prisma init`.
2. **[DB] Конфіги**: `prisma.config.ts`, `prisma.test.config.ts`; `postgresUrl` у `src/config/env.schema.ts` (`z.url({ protocol: /^postgres(ql)?$/, hostname: /^.+$/, error: 'must be a postgresql:// or postgres:// URL' })` — перевірено на zod 4.6.7) + тести AC7.1–7.5; `test/support/test-database.ts` на його основі (+ юніт-тест AC5.3/5.4/7.4 — guard потрібен конфігу); `.gitignore`, oxlint ignore, скрипти `postinstall`/`build`/`db:*` у `apps/api` і корені.
   Перевірка: `pnpm install` генерує клієнт; `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test` зелені.
3. **[DB] Схема + міграція** за §3: `pnpm db:migrate:dev -- --name init` на dev-БД `crm` (вона порожня) → перевір `migration.sql`
   (є `CREATE EXTENSION IF NOT EXISTS "citext"`, enum, `ON DELETE CASCADE`, без зайвого); `pnpm db:test:migrate` двічі (2-й — no-op); `pnpm db:drift` → exit 0.
4. **[DB] Сид** `prisma/seed-data.ts` + `prisma/seed.ts` (§3) і `src/common/normalize-email.ts` (+ юніт AC1.6); `pnpm db:seed` двічі; `NODE_ENV=production` → exit 1.
5. **[DB] `PrismaService` + `PrismaModule`** (§1, ще не імпортований в `AppModule`) + `src/prisma/prisma.service.spec.ts` (AC4.11) —
   шар доступу до даних, через який ідуть інтеграційні тести.
6. **[DB] Тестова інфраструктура**: `test/support/{setup-test-env,global-setup,db}.ts` (`createTestPrisma()` = `new PrismaService(new ConfigService({ DATABASE_URL: resolveTestDatabaseUrl(process.env) }))`), `vitest.config.e2e.ts` (§4);
   інтеграційні тести `test/integration/{schema,migrations,seed}.int-spec.ts` (S1–S3), `test/unit/seed-guard.spec.ts`.
   Перевірка: `pnpm test:e2e` зелений двічі поспіль і один файл окремо; наявний `app.e2e-spec.ts` теж зелений.

### @backend-developer
7. **[BE] Підключення**: `AppModule` імпортує `PrismaModule`; перевір, що `app.e2e-spec.ts` зелений і `app.close()` закриває пул.
8. **[BE] `/ready`**: `ReadinessService` (+ юніт з fake timers), `HealthController.ready()`, Swagger (§2); `test/ready.e2e-spec.ts` і доповнення `app.e2e-spec.ts` (AC1.24, 4.1–4.11, 5.1).
   Перевірка: усі п'ять перевірок зелені локально (PG16).

### @devops-engineer
9. **[OPS] CI** за §6 (service, env `TEST_DATABASE_URL`, кроки `db:test:migrate`, `db:drift`, прибрати TODO). Перевірка: зелений run на PR (PG17).
10. **[OPS] Документація**: `.env.example` (§6), `README.md` (створення `crm_test`, `pnpm db:setup`, `db:test:migrate`, `db:drift`, `db:migrate:dev`; попередження про `prisma init` і RC-тег `latest`).
    `PROJECT_STATUS.md` (майлстоун 4: «persistence layer in place») — @tech-writer наприкінці.

Порядок: 1→6 (DB) → 7→8 (BE) → 9→10 (OPS). Кроки 9–10 можна паралельно з 7–8.

---

## 8. Нові залежності

| Пакет | Версія (точна) | Тип | Навіщо | Альтернатива `@nestjs/*` |
| --- | --- | --- | --- | --- |
| `@prisma/client` | 7.10.1 | dep | Runtime Prisma Client (ADR 0001) | немає першо-партійного Prisma-модуля; `@nestjs/typeorm`/`drizzle` — інший ORM (ADR 0001) |
| `@prisma/adapter-pg` | 7.10.1 | dep | Driver adapter Prisma 7 для PostgreSQL | — |
| `pg` | 8.23.1 | dep | Драйвер для адаптера (peer/dep адаптера; явна залежність, бо ми передаємо pool-опції) | — |
| `prisma` | 7.10.1 | devDep | CLI: generate, migrate, seed. **Обов'язково `-E 7.10.1`**: `latest` = 8.0.0-rc.43 | — |
| `@types/pg` | 8.23.1 | devDep | Типи `pg` (опції `PrismaPg`) | — |
| `tsx` | 4.23.15 | devDep | Запуск `prisma/seed.ts` (вже в корені; додаємо в `apps/api`, бо `prisma db seed` виконує його з `apps/api`). Native strip-types не підходить (spike) | — |

Не додаємо: `dotenv` (є `process.loadEnvFile`), `@nestjs/terminus` (одна перевірка, інший формат помилки — ADR 0002).
`prisma`, `@prisma/client`, `@prisma/adapter-pg` — завжди однакова версія; оновлюються лише разом.

---

## 9. Ризики та альтернативи

| Ризик | Ймовірність / вплив | Мітигація |
| --- | --- | --- |
| Хтось ставить `prisma` без версії → 8.0.0-rc | висока / збірка | точні версії `-E`, попередження в README і ADR |
| `postgresqlExtensions` — preview | низька / міграції | фолбек описано в ADR 0002 (ручний `CREATE EXTENSION` у міграції, теж без дрейфу — перевірено) |
| citext відсутній у середовищі | низька | є в `postgres:17-alpine` (contrib) і локальному PG16 (перевірено `pg_available_extensions`); trusted-розширення з PG13 |
| Prisma блокує `migrate reset`/інтерактивний `migrate dev` під агентом | висока / процес | дизайн не використовує `reset`; `migrate dev` — лише на порожній/синхронній dev-БД; якщо Prisma просить reset — `[NEEDS-INPUT]` користувачу, не обходити через змінну згоди |
| `prisma init` засмічує `.claude/skills` | середня | заборонено в ADR/дизайні; файли створюються руками |
| E2E-тести таймауту повільні (~2 с реального часу) | низька | один такий тест; решта — моки |
| Паралельні int-файли конфліктують у БД | — | `fileParallelism: false` + TRUNCATE у `beforeEach` |
| Точність `timestamptz(3)` у AC1.7 | середня / флейки | `sleep(10)` між create/update |
| `?schema=public` у URL з адаптером pg | — | перевірено: працює (pg ігнорує невідомий параметр) |
| CI `pnpm install` без `.env` | — | `prisma.config.ts` не вимагає URL для generate (перевірено) |
| Розростання PR | середня | запасне розбиття з brief (сид + скрипти + доки окремим тікетом) |

Відхилені альтернативи (деталі — ADR 0002): Prisma 8 RC, `prisma-client-js`, output поза `src/`, `dotenv`,
`lower(email)`-індекс, ручний `CREATE EXTENSION`, CHECK для ролей, `@nestjs/terminus`, `test:int`, `$connect()` на старті
(fail-fast суперечить BR12/AC4.6 і в v7 з адаптером нічого не перевіряє), DB-тригер для BR7 (CRM-006).

## 10. Закриття відкритих питань spec.md

| # | Питання | Рішення |
| --- | --- | --- |
| 1 | BR3: citext vs `lower(email)` | **citext** + `postgresqlExtensions`; AC1.5 і AC2.5 одночасно зелені (spike) |
| 2 | Старт без БД | **Ліниве підключення**, без `$connect()` на старті; процес не падає (AC4.6 без змін) |
| 3 | Тест 503/таймауту | Реальні сценарії через `overrideProvider(PrismaService)`: закритий порт (AC4.2/4.6), TCP «чорна діра» (AC4.4); відновлення — `spyOn($queryRaw).mockRejectedValueOnce` (AC4.5); логіка таймауту — юніт з fake timers. Таймаут **2000 мс** |
| 4 | Тіло 200 `/ready` | Рівно `{ "status": "ok" }` |
| 5 | `postgres://` | **Приймаємо** обидва (`postgresql://`, `postgres://`), хост обов'язковий |
| 6 | Де інтеграційні тести; як e2e отримує тестову БД | `test/integration/*.int-spec.ts` у `pnpm test:e2e`; `pnpm test` — лише юніти без БД; `setupFiles` підміняє `DATABASE_URL := TEST_DATABASE_URL` до імпорту `AppModule`; окремого `test:int` немає |
| 7 | Drift у CI | **Так**: крок `pnpm db:drift` після `pnpm db:test:migrate` (без shadow-БД) |
| 8 | ADR про Prisma | **ADR 0002** (accepted): версія, генератор/output, адаптер, citext, стратегія тестової БД |
| 9–10 | `passwordHash` назавжди nullable; slug | Відкладено до CRM-005 / CRM-006 (без змін) |
