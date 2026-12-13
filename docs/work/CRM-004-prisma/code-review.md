# CRM-004 — Code review

PR #3 (`feature/CRM-004-prisma` @ `8e7ff06`), diff `origin/main...HEAD`: 57 файлів, +4273/−72.
Скоуп: CRM-004 (Prisma 7 + adapter-pg, міграція `init`, сид, `/ready`, CI Postgres) + процесні CRM-013 (скіл `evidence`) і CRM-014 (маршрут S/M/L).
Рецензент: `@code-reviewer`, 2026-12-13.

## Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ (попередження pnpm про ignored build scripts `esbuild`, `@scarf/scarf` — нешкідливе) |
| `pnpm check` (build → typecheck → lint → test → test:e2e) | ✅ exit 0; unit 6 файлів / 40 тестів, e2e+int 5 файлів / 50 тестів (12.5 с) |
| `pnpm db:drift` | ✅ «No difference detected» |
| CI на head `8e7ff06` | ✅ `build / typecheck / lint / test / e2e` — success |

## Що добре

- **Точна відповідність `design.md`**: версії залежностей запінені точно (`-E 7.10.1`, `pg`/`@types/pg` 8.23.1, `tsx` 4.23.15), генератор `prisma-client` з `moduleFormat=esm` + `importFileExtension=js`, `@Global() PrismaModule`, скрипти `db:*` і CI-кроки — один в один із §4–§6 дизайну.
- **`ReadinessService`** зроблено акуратно: `Promise.race` з окремим класом `ReadinessTimeoutError`, `clearTimeout` у `finally` (і є тест, що таймер не «висить» — `vi.getTimerCount()`), деталі драйвера лише в серверний лог, клієнту — нейтральне `Database is not reachable`. Тест AC4.4 на fake timers перевіряє межу `READINESS_TIMEOUT_MS − 1` / `+1` — детерміновано.
- **Lazy connect + `connectionTimeoutMillis`**: застосунок стартує без БД (AC4.6), а «чорна діра» перевірена справжнім TCP-сервером, що приймає з'єднання і мовчить, — дуже хороший e2e-тест.
- **Закриття з'єднань**: `onModuleDestroy → $disconnect`, у кожному int-файлі `afterAll(prisma.$disconnect)`, у black-hole тесті сокети явно знищуються. Vitest не висить.
- **Захист тестової БД у три шари**: `resolveTestDatabaseUrl` (без fallback на `DATABASE_URL`, без ехо пароля), `prisma.test.config.ts` для CLI, і defence-in-depth `current_database()` перед `TRUNCATE`. `setup-test-env.ts` підміняє `DATABASE_URL` до імпорту `AppModule`, AC5.1 це перевіряє.
- **Сид**: одна інтерактивна транзакція, upsert-и з фіксованими PK, нічого не видаляє; атомарність (AC3.7) доведена справжнім P2002 посеред транзакції, а production-guard (AC3.9) перевірено реальним запуском `tsx prisma/seed.ts` проти тестової БД.
- **Тести**: послідовні (`fileParallelism: false`), кожен int-тест сам готує дані після `TRUNCATE` у `beforeEach`; перевірки на рівні SQLSTATE (`23505`, `22P02`, `23502`, `23503`) через raw SQL — тобто справжні обмеження БД, а не валідація Prisma. Немає `.only`/`.skip`.
- **Крос-платформність**: Prisma CLI і `tsx` запускаються через `execFileSync(process.execPath, [require.resolve(...)])` без shell; скрипти `package.json` використовують лише `&&`.
- **ESM-конвенції** дотримано: усі відносні імпорти з `.js`, `createRequire(import.meta.url)`, `__dirname` ніде немає; `vi.fn()`/`vi.spyOn`.
- `postgresUrl` (Zod `z.url` з `protocol`/`hostname`) перевикористано і в env-схемі, і в guard тестової БД; помилка не містить значення URL (AC7.5).
- Drift-check у CI без shadow-БД — простий і достатній крок проти «забутої міграції».

## Знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| 1 | minor | `apps/api/src/health/readiness.service.ts:25`, `apps/api/src/prisma/prisma.service.ts:18` | Після таймауту 2 с запит `SELECT 1` не скасовується і тримає слот пулу до `connectionTimeoutMillis` (5 с). При частих probe під час «чорної діри» кілька таких запитів одночасно займають пул (default max 10), який ділиться з робочим трафіком. Дизайн (§151) це свідомо приймає; для M4 некритично. | Follow-up (не блокує): дедуплікувати in-flight перевірку (повертати той самий проміс, поки попередній не завершився) або вирівняти `connectionTimeoutMillis` з `READINESS_TIMEOUT_MS`. |
| 2 | minor | `docs/team/ORCHESTRATION.md:29`, `:36` | §2 тепер має дві таблиці маршрутів — за **типом** (Feature/Bugfix/Tech/Docs) і за **розміром** S/M/L — без правила пріоритету. Напр. Bugfix: «QA → Backend → Code review → Writer» vs S: «виконавець → code-reviewer». | Додати одне речення: «тип визначає виконавця й обов'язкові артефакти (для bugfix — тест, що падає), розмір — набір етапів; при розбіжності діє розмір». |
| 3 | minor | `docs/team/ORCHESTRATION.md:100` (DoR), `:140`; `.claude/skills/orchestrate/SKILL.md:50` | Для S/M PM/BA і tech-writer не запускаються, але: GATE 1 досі вимагає `brief.md` + `spec.md` з Given/When/Then; власником статусу в BACKLOG у §5 вказано `@product-manager`/`@tech-writer`; orchestrate крок 1 «Онови статус у BACKLOG.md (через tech-writer)». Суперечність із новим §2. | Для S/M: DoR = «AC є в `design.md` (M) або в `log.md` виконавця (S)»; BACKLOG для S/M оновлює оркестратор/виконавець. |
| 4 | minor | `.claude/skills/evidence/capture.cjs:6`, `:29-30` | (а) `require('playwright')` — пакет не оголошено в жодному `package.json` (покладається на глобальну інсталяцію середовища), у SKILL.md про це ні слова; (б) маскується лише `PGPASSWORD=…`, а пароль у connection string (`postgresql://u:pw@…`) потрапить на скріншот і в публічну гілку `evidence`. | (а) Додати в SKILL.md передумову (`npx playwright install chromium` / де взяти пакет); (б) маскувати також `://user:pass@` (`/:\/\/([^:@\s]+):[^@\s]+@/ → '://$1:***@'`). |
| 5 | nit | `apps/api/test/integration/migrations.int-spec.ts:18` | `rows()` — функція-тотожність, нічого не додає. | Прибрати, `await prisma.$queryRaw<…>` напряму. |
| 6 | nit | `apps/api/test/integration/schema.int-spec.ts:171` | `orderBy: { role: 'asc' }` не впливає на перевірку з `arrayContaining` + `toHaveLength`. | Прибрати `orderBy` або порівнювати точний масив. |
| 7 | nit | `apps/api/test/ready.e2e-spec.ts:14` | Маркер `'at '` — крихкий підрядок (спрацює на будь-якому майбутньому повідомленні зі словом «at»). | Шукати стек-патерн, напр. `/\n\s+at /`. |
| 8 | nit | `apps/api/package.json:19` | `lint` не покриває `prisma.config.ts`, `prisma.test.config.ts`, `vitest.config*.ts` (typecheck їх покриває, бо `tsconfig.json` без `include`). | Додати ці файли до `oxlint`-аргументів. |
| 9 | nit | `.claude/skills/evidence/SKILL.md:45`, `:51-52` | `pkill -f "node dist/main.js"` вб'є будь-який такий процес (не лише evidence-інстанс на 3100); шлях `/home/user/crm-duet` захардкоджено. | Зберігати PID (`echo $! > …`) і `kill $(cat …)`; `git -C "$(git rev-parse --show-toplevel)"`. |
| 10 | nit | PR #3 загалом | Один PR несе три тікети (CRM-004 + процесні CRM-013/014). Процесні файли не перетинаються з кодом, тож ризик малий, але це розходиться з «один тікет ≈ один PR» (DoR). | Надалі процесні зміни — окремим PR (S-маршрут). |
| 11 | nit | `pnpm-workspace.yaml` | `pnpm install` попереджає про ignored build scripts `esbuild`, `@scarf/scarf`. Працює (esbuild бере бінарник з optional deps), але шумить. | Додати їх в `ignoredBuiltDependencies`, щоб рішення було явним. |

Перевірено й зауважень немає: ідемпотентність `migrate deploy` (AC2.2/2.3), `TRUNCATE … CASCADE` лише тестової БД, відсутність Prisma в контролерах (`HealthController` → `ReadinessService` → `PrismaService`), відсутність циклічних імпортів модулів, нових env-змінних поза `env.schema.ts`/`.env.example` (`TEST_DATABASE_URL` свідомо лише в тестовому guard, AC7.3), `workspaceId` у запитах до `memberships` (у продакшн-коді запитів до бізнес-таблиць ще немає), CI (service `postgres:17-alpine` з healthcheck, `db:test:migrate` → `db:drift` перед тестами), правило `model` з frontmatter у `orchestrate` (fallback на `general-purpose` з явним `model`).

## Вердикт: approve

0 blocker / 0 major. Minor #1 можна відкласти follow-up тікетом; minor #2–#4 — процесні уточнення, бажано закрити в наступному процесному тікеті (S). Nit-и не блокують.
