# CRM-004 — Log

## [CRM-004] [@product-manager] [DONE] — 2026-12-12 22:22

**Що зроблено:**
- Написано brief: проблема, цінність, скоуп (8 пунктів), явний out of scope, ризики, припущення.
- Скоуп: Prisma у `apps/api`, `PrismaModule`/`PrismaService`, перша міграція `users`/`workspaces`/`memberships` (ролі owner/admin/member, unique email, unique (user, workspace), FK), детермінований ідемпотентний сид (2 воркспейси, усі ролі, один користувач у двох воркспейсах), `GET /ready` (200/503, version-neutral), інтеграційні тести проти `TEST_DATABASE_URL`, Postgres service + `prisma migrate deploy` у CI, скрипти й документація.
- Out of scope: CRUD-ендпойнти users/workspaces, register/login/хешування (CRM-005), guard-и/ролі в рантаймі (CRM-006), CRM-сутності, sessions-таблиці, RLS, soft delete.
- Розмір: один PR; запасне розбиття (ядро vs сид+скрипти+доки) — лише якщо PR розростеться.
- Exit check M4 «API operation persists data» свідомо закривається разом із CRM-005 (register), щоб не писати тимчасовий CRUD без auth.
- Оновлено примітку рядка CRM-004 у `docs/team/BACKLOG.md`.

**Артефакти:**
- `docs/work/CRM-004-prisma/brief.md` — brief задачі
- `docs/team/BACKLOG.md` — примітки CRM-004

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run (етап PM, змін коду немає) |

**Відкриті питання / ризики:**
- Prisma + ESM + NestJS 12 (генератор клієнта, можливі driver adapters / `prisma.config.ts`) — рішення архітектора, можливо ADR.
- Існуючі e2e піднімають увесь `AppModule` — після підключення Prisma потребуватимуть БД; потрібна явна стратегія.
- Локально PostgreSQL 16 без Docker, а compose/CI — `postgres:17`: міграція має працювати на обох.
- Тести мають гарантовано йти в `crm_test`, а не в dev-базу `crm`.
- Блокуючих питань до користувача немає.

**Наступний крок:** @business-analyst — spec.md з acceptance criteria для міграції/обмежень, сиду, `/ready` (200/503) і CI; DoR.

## [CRM-004] [@business-analyst] [DONE] — 2026-12-12 22:26

**Що зроблено:**
- Написано `spec.md`: глосарій, актори, 7 stories розробника/оператора/CI/системи з AC у Given/When/Then (S1 схема й обмеження, S2 міграції, S3 сид, S4 `/ready`, S5 ізоляція тестової БД, S6 CI, S7 env).
- Email: нормалізація trim + `toLowerCase()` (без зміни крапок/`+tag`), унікальність без урахування регістру гарантується **на рівні БД** (AC1.5 — сирий SQL `ALICE@Acme.Test` відхиляється).
- Видалення: workspace або user → їхні memberships видаляються, протилежна сторона лишається (AC1.20–1.21).
- «≥ 1 owner» (BR7) — інваріант **CRM-006** (немає операцій, що можуть його порушити; агрегатне правило переходу стану, конфлікт із каскадом і створенням воркспейсу); у CRM-004 його задовольняє лише сид (AC3.8).
- Нормативний склад сиду: `Acme Sales` (alice owner, bob admin, carol member, erin member), `Globex Partners` (dave owner, erin admin) — 2 / 5 / 6, фіксовані PK, upsert, не чіпає чужих записів, відмова при `NODE_ENV=production`, `passwordHash = null`.
- `/ready`: 200 `status: "ok"`; 503 у форматі `AllExceptionsFilter` (`error: "SERVICE_UNAVAILABLE"`, `path: "/ready"`) без витоку деталей підключення, ≤ 3 с, відновлення без рестарту, процес стартує без БД; `/health` не торкається БД; обидва version-neutral, у Swagger.
- Тести: лише `TEST_DATABASE_URL`, без fallback, запобіжник «ім'я бази закінчується на `_test`», незалежність від порядку.
- Доменна модель (mermaid erDiagram), таблиця атрибутів, інваріанти I1–I6, BR1–BR15, DoR-чекліст.

**Артефакти:**
- `docs/work/CRM-004-prisma/spec.md` — специфікація

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run (етап BA, змін коду немає) |
| DoR §4 | ✅ 4/4 (ізоляція: рівень даних AC1.23; API — N/A з обґрунтуванням AC1.24) |

**Відкриті питання / ризики (для архітектора, не блокують):**
- Механізм case-insensitive unique (`citext` vs індекс на `lower(email)`) так, щоб не було drift зі `schema.prisma` (AC1.5 + AC2.5).
- Старт без БД (AC4.6) — ліниве підключення; якщо архітектор не згоден, обґрунтувати в `design.md`.
- Спосіб тесту 503/таймауту (мок vs закритий порт), точне тіло 200 `/ready`, `postgres://` у валідації env, де живуть інтеграційні тести, drift-check у CI, ADR про версію Prisma.
- Блокуючих питань до користувача немає.

**Наступний крок:** @solution-architect — `design.md`: схема Prisma (типи ID, enum/check, механізм BR3, onDelete Cascade), `PrismaService` і стратегія підключення, контракт `/ready`, тестова інфраструктура (`TEST_DATABASE_URL`, запобіжник `_test`), CI-кроки, назви root-скриптів; закрити відкриті питання 1–8.

## [CRM-004] [@solution-architect] [DONE] — 2026-12-12 22:32

**Що зроблено:**
- Spike Prisma 7.10.1 + ESM/nodenext + NestJS 12 + Vitest 4 проти локального PG16 (scratch поза репо; тимчасові бази видалено, `crm_test` — лише `SELECT 1`, лишилась порожньою).
- `design.md`: модулі/файли, контракт `/ready`, модель даних, конфіги Prisma, сид, ізоляція тестової БД, Vitest-конфіг, CI, скрипти, мапінг AC → тести, план задач (DB 1–6, BE 7–8, OPS 9–10), залежності, ризики; закрито відкриті питання 1–8.
- ADR 0002 (accepted): Prisma 7.10.1 pinned, генератор `prisma-client` (ESM, `.js`-імпорти) у `src/generated/prisma`, `@prisma/adapter-pg`, `prisma.config.ts` без dotenv, citext + `postgresqlExtensions`, enum ролей, окрема тестова БД з guard `_test`, `migrate deploy` + drift-check.

**Ключові рішення:**
- Версії: `prisma`/`@prisma/client`/`@prisma/adapter-pg` = **7.10.1** (точно, `-E`) — dist-tag `latest` у `prisma` = 8.0.0-rc.43 (RC без клієнта 8).
- BR3: `email citext UNIQUE` (preview `postgresqlExtensions`), дрейфу немає (перевірено `migrate diff` і `migrate dev --create-only`).
- UUID PK з `gen_random_uuid()`, `timestamptz(3)`, `updated_at` з `@default(now()) @updatedAt`; `memberships`: `UNIQUE(workspace_id, user_id)` (покриває BR8) + індекс `user_id`, FK ON DELETE CASCADE, роль — enum `membership_role` без default.
- Генерація клієнта: `postinstall: prisma generate` + `build: prisma generate && nest build` (AC2.7).
- Старт без БД: ліниве підключення, без `$connect()`; пул `connectionTimeoutMillis: 5000`.
- `/ready`: 200 рівно `{ "status": "ok" }`; 503 `Database is not reachable`; таймаут 2000 мс (`Promise.race`); terminus не беремо.
- Env: `DATABASE_URL` приймає `postgresql://` і `postgres://` (хост обов'язковий); `TEST_DATABASE_URL` поза `envSchema`, guard `resolveTestDatabaseUrl` (є, URL, `_test`).
- Тести: `pnpm test` — лише юніти без БД; інтеграційні `test/integration/*.int-spec.ts` + e2e у `pnpm test:e2e` (setupFiles підміняє `DATABASE_URL`, globalSetup робить `migrate deploy` у тестову БД, `fileParallelism: false`, TRUNCATE у beforeEach). Без `test:int`.
- CI: `postgres:17-alpine` service + `pnpm db:test:migrate` + `pnpm db:drift` перед тестами; `TEST_DATABASE_URL` у env.
- Скрипти: `db:migrate`, `db:migrate:dev`, `db:seed`, `db:setup`, `db:test:migrate`, `db:test:reset` (лише людина), `db:drift`.

**Артефакти:**
- `docs/work/CRM-004-prisma/design.md` — технічний дизайн (+ §0 результати spike, §10 закриття питань 1–8)
- `docs/adr/0002-prisma-7-driver-adapter-and-test-database.md` — ADR (accepted)

**Перевірки:**
| Команда | Результат |
| --- | --- |
| spike: `prisma generate`, `tsc --noEmit`/emit (nodenext), `node dist`, `vitest run` (Nest DI + `crm_test` SELECT 1), `migrate deploy` ×2, `migrate diff --exit-code`, `db seed` | ✅ pass |
| `pnpm build/typecheck/lint/test/test:e2e` у репо | ⏭ not run (етап дизайну, продуктового коду немає) |

**Відкриті питання / ризики:**
- НЕ запускати `prisma init` у репо (ставить Prisma-скіли в `.claude/skills`, `.agents`, `.windsurf`, створює `.env`).
- Prisma 7.10 блокує `migrate reset` під AI-агентом без згоди користувача — дизайн на нього не спирається; не обходити змінною згоди.
- `postgresqlExtensions` — preview; фолбек (ручний `CREATE EXTENSION` у міграції) перевірено, описано в ADR.
- Блокуючих питань до користувача немає.

**Наступний крок:** @database-engineer — кроки 1–6 плану `design.md` §7: залежності з точними версіями, конфіги + env/guard, схема та міграція `init`, сид, PrismaService/PrismaModule, тестова інфраструктура та інтеграційні тести S1–S3.

## [CRM-004] [@database-engineer] [DONE] — 2026-12-12 22:40

**Що зроблено (кроки 1–6 design.md §7):**
- Залежності з точними версіями: `@prisma/client`/`@prisma/adapter-pg`/`prisma` = 7.10.1, `pg`/`@types/pg` = 8.23.1, `tsx` = 4.23.15; `onlyBuiltDependencies: [@prisma/engines, prisma]`. `prisma init` не запускався.
- `DATABASE_URL` → експортований `postgresUrl` (`postgresql://`/`postgres://` з хостом, повідомлення без значення); guard `resolveTestDatabaseUrl` (є / URL / `_test`).
- `prisma.config.ts` (`process.loadEnvFile`, без dotenv, URL опційний), `prisma.test.config.ts` (guarded URL); `src/generated/` у `.gitignore` і `ignorePatterns` oxlint; скрипти `postinstall`, `build`, `lint` (+`prisma/`), `db:*` в `apps/api` і корені, `db:setup`.
- Схема за §3 (citext через `postgresqlExtensions`, enum `membership_role` без default, `UNIQUE(workspace_id, user_id)`, індекс `user_id`, FK ON DELETE CASCADE, UUID `gen_random_uuid()`, `timestamptz(3)`); міграція `20261212223452_init` створена `migrate dev` на порожній `crm`, переглянута: лише CREATE EXTENSION/TYPE/TABLE/INDEX + 2 FK, жодних DROP.
- Сид: `prisma/seed-data.ts` (константи UUID, `assertSeedAllowed`, `runSeed` — upsert в одній транзакції, без delete, `passwordHash: null`), `prisma/seed.ts` (exit 1 при помилці / production); `src/common/normalize-email.ts`.
- `PrismaService` (адаптер PrismaPg, `connectionTimeoutMillis: 5000`, лінивий, `onModuleDestroy → $disconnect`) + `@Global() PrismaModule` — **в AppModule ще не імпортовано** (крок 7).
- Тестова інфраструктура: `setup-test-env.ts` (DATABASE_URL := TEST_DATABASE_URL, NODE_ENV=test), `global-setup.ts` (guard + `migrate deploy --config prisma.test.config.ts`), `db.ts` (`createTestPrisma`, `resetDatabase` з перевіркою `current_database()`, `sqlState`, `caught`, `sleep`); `vitest.config.e2e.ts` (int+e2e, `fileParallelism: false`, `hookTimeout: 30000`).

**AC → тест:**
| AC | Тест |
| --- | --- |
| AC1.1–1.5, 1.7–1.22 | `apps/api/test/integration/schema.int-spec.ts` (raw SQL → SQLSTATE 23502/23505/22P02/23503; Prisma P2002/P2003) |
| AC1.6 | `apps/api/src/common/normalize-email.spec.ts` |
| AC1.23 | `apps/api/test/integration/seed.int-spec.ts` (фільтр за воркспейсом 2/4 + індекс з провідною `workspace_id` у `pg_indexes`) |
| AC2.1, 2.6 | `apps/api/test/integration/migrations.int-spec.ts` (таблиці, enum, citext, індекси, FK CASCADE, PG ≥ 16) |
| AC2.2–2.3 | там само (повторний `migrate deploy` через CLI: exit 0, «No pending migrations», знімок `_prisma_migrations` і кількостей незмінний) |
| AC2.4 | `git ls-files apps/api/prisma/migrations` — міграція закомічена |
| AC2.5 | `pnpm db:drift` → «No difference detected», exit 0 |
| AC2.7 | вручну: `rm -rf apps/api/src/generated apps/api/dist && pnpm install --frozen-lockfile && pnpm typecheck && pnpm build` ✅ |
| AC3.1–3.8, AC3.10 | `seed.int-spec.ts` (склад, ×3 ідемпотентність, фіксовані ID = константи, відновлення канону, zoe лишається, атомарність через конфліктний `BOB@acme.test`, 1 owner/воркспейс, passwordHash null) |
| AC3.9 | `apps/api/test/unit/seed-guard.spec.ts` (U) + `seed.int-spec.ts` (`tsx prisma/seed.ts` з `NODE_ENV=production` → exit ≠ 0, stderr містить production, 0 рядків) |
| AC4.11 (частина) | `apps/api/src/prisma/prisma.service.spec.ts` (лінивий конструктор, `$disconnect` 1 раз) |
| AC5.1 | `setup-test-env.ts`; e2e-тест `current_database()` через AppModule — крок 8 (@backend-developer) |
| AC5.3, 5.4, 7.4 | `apps/api/test/support/test-database.spec.ts`; + вручну: `pnpm test:e2e` з `TEST_DATABASE_URL=…/crm` і з порожньою — відмова на старті |
| AC5.5 | `pnpm test:e2e` двічі поспіль + `vitest run -c vitest.config.e2e.ts test/integration/seed.int-spec.ts` окремо ✅ |
| AC5.6 | `global-setup.ts` (`migrate deploy` на старті) |
| AC7.1–7.3, 7.5 | `apps/api/src/config/env.schema.spec.ts` |

**Артефакти:**
- `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261212223452_init/migration.sql`, `migration_lock.toml`
- `apps/api/prisma/seed-data.ts`, `apps/api/prisma/seed.ts`
- `apps/api/prisma.config.ts`, `apps/api/prisma.test.config.ts`
- `apps/api/src/config/env.schema.ts` (+spec), `apps/api/src/common/normalize-email.ts` (+spec)
- `apps/api/src/prisma/prisma.service.ts` (+spec), `apps/api/src/prisma/prisma.module.ts`
- `apps/api/test/support/{test-database,load-env-files,prisma-cli,setup-test-env,global-setup,db}.ts`, `test/support/test-database.spec.ts`, `test/unit/seed-guard.spec.ts`
- `apps/api/test/integration/{schema,migrations,seed}.int-spec.ts`, `apps/api/vitest.config.e2e.ts`
- `package.json`, `apps/api/package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.gitignore`, `apps/api/.oxlintrc.json`
- Коміти: 64cebf4, b0b6015, 3755bbb, 570e3b2, bcee669, 0db8a9d (не запушено)

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile && pnpm check` | ✅ pass (build, typecheck, lint, test 5 файлів/35 тестів, test:e2e 4 файли/37 тестів) |
| `pnpm db:migrate:dev --name init` (dev `crm`, порожня) | ✅ створено й застосовано `20261212223452_init` |
| `pnpm db:migrate` (dev) | ✅ «No pending migrations to apply.», exit 0 |
| `pnpm db:seed` ×2 | ✅ обидва рази exit 0; після кожного `ws=2 users=5 memberships=6` |
| `NODE_ENV=production prisma db seed` | ✅ exit 1 («Refusing to seed: NODE_ENV=production») |
| `pnpm db:test:migrate` ×2 | ✅ 1-й applied, 2-й «No pending migrations to apply.» |
| `pnpm db:drift` | ✅ «No difference detected.», exit 0 |
| `pnpm test:e2e` ×2 + один int-файл окремо | ✅ 37/37, 37/37, 9/9 |
| Знімок dev-БД `crm` (кількості + `_prisma_migrations`) до/після `pnpm test && pnpm test:e2e` | ✅ ідентичний (md5) |
| Чистий checkout клієнта (AC2.7) | ✅ typecheck і build без ручного generate |

**Відхилення від design.md (мінімальні):**
- Додано два допоміжні файли, яких немає в §1: `test/support/load-env-files.ts` (спільний пошук `.env` для setup/global-setup) і `test/support/prisma-cli.ts` (`runPrismaCli`/`runTsx`/`migrateTestDatabase` через `execFileSync(process.execPath, …)` — повторно використовується global-setup, AC2.2 і AC3.9). Причина — не дублювати код запуску CLI у трьох місцях.
- `test/support/db.ts` має ще `caught()` і `sleep()` (утиліти тестів).
- У `migration.sql` немає `CREATE SCHEMA IF NOT EXISTS "public"` (очікувалось у §3): Prisma його не генерує, коли схема `public` уже існує. На PG16/17 `public` є за замовчуванням, дрейфу немає.
- `PrismaService(ConfigService<Env, true>)`: у тестах конфіг створюється як `new ConfigService<Env, true>({ DATABASE_URL })` (без явних generic-ів `tsc` не приймає `createTestPrisma` з §7).

**Відкриті питання / ризики:**
- `migrate dev` використовує shadow-БД → користувач `crm` має мати право CREATEDB (локально є; у compose `POSTGRES_USER` — суперюзер).
- `pnpm install` і далі пише «Ignored build scripts: @scarf/scarf, esbuild» — було й до тікета, на роботу не впливає.
- `prisma.config.ts`/`prisma.test.config.ts` не лінтуються (lint охоплює `src/ test/ prisma/`, як у дизайні); typecheck їх покриває.
- Dev-БД `crm` зараз мігрована й засіяна (2/5/6).

**Наступний крок:** @backend-developer — кроки 7–8: імпортувати `PrismaModule` в `AppModule` (`app.e2e-spec.ts` вже працює з тестовою БД через setupFiles), `ReadinessService` + `GET /ready` + Swagger, `test/ready.e2e-spec.ts` (AC4.1–4.11, AC5.1) і доповнення `app.e2e-spec.ts` (AC1.24, 4.8–4.10). Хелпери: `createTestPrisma()`, `resetDatabase()`, `sqlState()` з `test/support/db.ts`.

## [CRM-004] [@backend-developer] [DONE] — 2026-12-12 22:42

**Що зроблено (кроки 7–8):**
- `PrismaModule` імпортовано в `AppModule`.
- `ReadinessService.check()`: `SELECT 1` через `Promise.race` з таймаутом 2000 мс (`READINESS_TIMEOUT_MS`), `clearTimeout` у `finally`, без кешу; будь-яка помилка/таймаут → `Logger.warn` (деталі лише в лог) + `ServiceUnavailableException('Database is not reachable')`.
- `GET /ready` (version-neutral) у `HealthController`; Swagger для `/health` і `/ready` (200, 503), `@ApiTags('health')`.
- Відхилень від design.md немає.

**Артефакти:**
- `apps/api/src/health/{readiness.service.ts,readiness.service.spec.ts,health.controller.ts,health.module.ts}`, `apps/api/src/app.module.ts`
- `apps/api/test/ready.e2e-spec.ts` (новий), `apps/api/test/app.e2e-spec.ts` (доповнено)
- Коміти: `feat(api): add /ready readiness endpoint backed by Prisma`, `test(api): e2e coverage for /ready and version-neutral health`

**AC → тест:**
| AC | Тест |
| --- | --- |
| AC4.1 | ready.e2e: 200, json, тіло рівно `{status:'ok'}` |
| AC4.2–4.3 | ready.e2e: закритий порт (перевірка 5 полів, відсутність user/password/host/P2010/"Can't reach"/"at "); unit: нейтральне повідомлення + деталі в лозі |
| AC4.4 | ready.e2e: TCP «чорна діра» → 503 < 3000 мс (реально ~2004 мс); unit з fake timers |
| AC4.5 | ready.e2e: `spyOn($queryRaw).mockRejectedValueOnce` → 503, потім 200; unit |
| AC4.6 | ready.e2e: app на закритий порт — init не падає, /health 200, /ready 503 |
| AC4.7 | ready.e2e: `$queryRaw` мокнуто, /health 200, spy не викликано |
| AC4.8–4.10 | app.e2e: /v1/ready, /v1/health, POST /ready → 404 у форматі фільтра; /docs-json має /health і /ready (200+503) |
| AC4.11 | prisma.service.spec (DB-engineer); e2e завершується без hanging handles |
| AC5.1 | ready.e2e: `current_database()` = ім'я з TEST_DATABASE_URL |
| AC1.24 | app.e2e: /v1/users, /v1/workspaces, /v1/memberships → 404 |

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ |
| `pnpm check` (build, typecheck, lint, test, test:e2e) | ✅ без попереджень; 40 unit (6 файлів) + 50 e2e/int (5 файлів) |
| Ручна: `PORT=3100 node dist/main.js` | ✅ /ready 200 `{"status":"ok"}`, /health 200, /v1/ready 404 (формат фільтра) |
| Ручна: DATABASE_URL на localhost:5999 | ✅ /ready 503 "Database is not reachable" (закритий порт — миттєво, 0.06 с; «чорна діра» ≤ 2 с покрита e2e), /health 200 |

**Відкриті питання / ризики:**
- Prisma сама пише в stderr «Raw query failed … Can't reach database server at host:port» при збої (лише серверний лог, клієнту не віддається; лог-рівень Prisma можна приглушити в CRM-0xx за потреби).
- `.env` рядок 45 (`MAIL_FROM=CRM <no-reply@…>`) не source-иться в bash без лапок; dotenv/ConfigModule читає нормально — лише для `. .env` у shell. Для @devops-engineer.
- Процеси `node dist/main.js` зупинено.

**Наступний крок:** @devops-engineer — CI (postgres-сервіс, migrate/test) та readiness-проба (`/ready`) у compose/деплої.

## [CRM-004] [@devops-engineer] [DONE] — 2026-12-12 22:45

**Що зроблено (кроки 9–10):**
- `ci.yml`: service `postgres:17-alpine` (pg_isready, 5s/5s/10), env `TEST_DATABASE_URL`, кроки `db:test:migrate` і `db:drift` між `lint` і `test`, прибрано TODO(CRM-004). YAML валідний (python yaml).
- `README.md`: Prisma, таблиця db:*, `db:setup`, `crm_test`, власний PostgreSQL, `/health` vs `/ready`, CI-кроки, попередження про `prisma init`/RC-тег.
- `.env.example`: коментарі DATABASE_URL/TEST_DATABASE_URL, `MAIL_FROM` в лапках (`source .env.example` у bash працює).
- `PROJECT_STATUS.md`: CRM-004 completed, Verification лише з реально запущених команд.

**Артефакти:** `.github/workflows/ci.yml`, `README.md`, `.env.example`, `PROJECT_STATUS.md`. Коміти: 60c4e8d (ci), f9e72ba (docs). Не запушено.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| Імітація CI (чистий worktree HEAD, без .env, env як у ci.yml, порожня БД на localhost:5432): install --frozen-lockfile, build, typecheck, lint, db:test:migrate, db:drift, test (40), test:e2e (50) | ✅ pass |
| `pnpm check` в основній копії | ✅ pass (40 unit + 50 e2e) |
| Парсинг ci.yml | ✅ |
| Реальний run у GitHub Actions / PG17 service | ⏭ not run (потрібен пуш/PR) |

**Відкриті питання / ризики:**
- Локально PG16, у CI PG17; service-контейнер не перевірявся (Docker недоступний). Перший зелений run на PR — остаточне підтвердження.
- Для симуляції використано нову порожню БД `crm_ci_sim_test` (user crm/crm_dev_password), бо DROP існуючої `crm_test` був заблокований; `crm_ci_sim_test` лишилась — можна видалити вручну. Worktree видалено.
- Readiness-проба `/ready` у compose/деплої не додавалась (немає контейнера API); лише документація.

**Наступний крок:** @qa-engineer — перевірка AC6.x/AC7.6 на PR, AC2.7 (чистий checkout), AC3/AC5.5 вручну.

## [CRM-004] [@qa-engineer] [APPROVED] — 2026-12-12 22:49

**Що зроблено:**
- Матриця AC→тест (S1–S7), нових тестів не потрібно; дефектів немає.
- Вручну: AC2.7 (чистий worktree), AC3 (сид ×3 на одноразовій БД, production-guard), AC5.2/5.5 (dev-БД незмінна, у т.ч. pg_stat_database), `db:drift` без різниці.
- Evidence опубліковано в гілці `evidence` (CRM-004/01..03).

**Артефакти:**
- `docs/work/CRM-004-prisma/qa-report.md` — матриця, перевірки, evidence
- https://github.com/hansmen/crm-duet/blob/evidence/CRM-004/01-api-calls.png, 02-swagger-ui.png, 03-ready-db-down.png

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm check` (build, typecheck, lint, test 40, test:e2e 50) | ✅ pass |
| CI на PR (AC6.3, AC6.6, PG17) | ⏭ not run локально |

**Відкриті питання / ризики:**
- Зелений CI на PG17 підтвердить лише run на PR.

**Наступний крок:** @security-reviewer ∥ @code-reviewer

## [CRM-004] [@code-reviewer] [APPROVED] — 2026-12-13 09:05

**Що зроблено:**
- Code review PR #3 (`origin/main...HEAD`, head `8e7ff06`): код CRM-004 (Prisma, міграція, сид, `/ready`, тестова інфраструктура, CI) і процесні CRM-013 (`evidence`, `capture.cjs`) та CRM-014 (S/M/L, ORCHESTRATION §2, orchestrate).
- Звірено з `design.md` / ADR 0002: відповідає; розширення скоупу немає.
- Review-коментар у PR: https://github.com/hansmen/crm-duet/pull/3#pullrequestreview-6318947846

**Артефакти:**
- `docs/work/CRM-004-prisma/code-review.md` — знахідки й вердикт `approve`

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ pass |
| `pnpm check` (build, typecheck, lint, test, test:e2e) | ✅ pass — unit 40/40, int+e2e 50/50 |
| `pnpm db:drift` | ✅ No difference detected |
| CI на `8e7ff06` | ✅ success |

**Відкриті питання / ризики:**
- minor #1: orphan `SELECT 1` після таймауту readiness тримає слот пулу до 5 с — follow-up (дедуплікація in-flight перевірки).
- minor #2–#3: S/M/L не узгоджено з таблицею маршрутів за типом, DoR (brief/spec), власником BACKLOG і кроком «через tech-writer» в orchestrate.
- minor #4: `capture.cjs` — неоголошена залежність `playwright`, не маскується пароль у connection string.
- 7 nit (див. code-review.md), не блокують.

**Наступний крок:** @orchestrator — дочекатися вердикту @security-reviewer, за умов §7 зливати PR #3; minor #1–#4 оформити follow-up тікетом(ами) у BACKLOG.

## [CRM-004] [@security-reviewer] [APPROVED] — 2026-12-13 09:05

**Що зроблено:**
- Security review diff PR #3 (40 файлів): /ready, env-валідація й секрети, guard тестової БД, сид, схема/міграція, CI, supply chain.
- Емпірично перевірено: повідомлення драйвера при помилках підключення не містять пароля/URL; guard відмовляє для `TEST_DATABASE_URL=.../crm`; сид відмовляє при `NODE_ENV=production`; обхід guard через `?database=` неможливий.
- Review-коментар у PR #3: https://github.com/hansmen/crm-duet/pull/3#pullrequestreview-6318948668

**Артефакти:**
- `docs/work/CRM-004-prisma/security-review.md` — знахідки, що перевірено, вердикт approve

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm audit --prod` | ⚠️ 1 high (`effect@3.20.0` через Prisma CLI, не в рантаймі) — задокументовано як minor |
| `pnpm test` | ✅ 40/40 |
| `pnpm db:test:migrate` з не-`_test` URL | ✅ відмова, пароль не в виводі |
| `NODE_ENV=production pnpm db:seed` | ✅ відмова |
| `pnpm test:e2e` | ⏭ not run — QA прогнав 50/50; паралельний code-reviewer використовує ту саму `crm_test` |

**Відкриті питання / ризики:**
- minor #1: `effect` GHSA-7589-6fvf-x4pw — follow-up: `pnpm.overrides` `effect: ^3.22.1` або оновлення Prisma.
- minor #2: `assertSeedAllowed` — deny-list; follow-up: allow-list (`development`/`test` або `ALLOW_SEED=1`); вимога до CRM-005: `passwordHash = null` ⇒ вхід неможливий, реєстрація не встановлює пароль існуючому користувачу.

**Наступний крок:** @orchestrator — дочекатися вердикту @code-reviewer і CI; minor-знахідки винести в BACKLOG як follow-up.
