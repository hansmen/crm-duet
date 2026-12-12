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
