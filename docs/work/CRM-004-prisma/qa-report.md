# CRM-004 — QA report

Гілка `feature/CRM-004-prisma` @ 4bbe878, PostgreSQL 16 локально. Автор: @qa-engineer, 2026-12-12.

## Матриця трасування
Файли: I = `test/integration/`, S = `test/integration/schema.int-spec.ts`, D = `seed.int-spec.ts`, M = `migrations.int-spec.ts`, R = `test/ready.e2e-spec.ts`, A = `test/app.e2e-spec.ts`.

| AC | Тест (файл › назва) | Рівень | Статус |
| --- | --- | --- | --- |
| AC1.1–1.5, 1.7, 1.8 | S › users › AC1.1 … AC1.8 | integration | ✅ |
| AC1.6 | src/common/normalize-email.spec.ts › AC1.6 (+ it.each BR2) | unit | ✅ |
| AC1.9–1.11 | S › workspaces › AC1.9–1.11 | integration | ✅ |
| AC1.12–1.22 | S › memberships › AC1.12 … AC1.22 | integration | ✅ |
| AC1.23 | D › AC1.23 (фільтр за workspace + індекс) | integration | ✅ |
| AC1.24 | A › AC1.24 /v1/users, /v1/workspaces, /v1/memberships → 404 | e2e | ✅ |
| AC2.1, 2.6 | M › AC2.1 AC2.6 (таблиці, enum, citext, індекси, FK) | integration | ✅ (PG16 локально; PG17 — лише CI) |
| AC2.2, 2.3 | M › AC2.2 AC2.3 | integration | ✅ |
| AC2.4 | міграція в git (`git ls-files`) | ручна | ✅ |
| AC2.5 | `pnpm db:drift` (крок CI) → «No difference detected» | ручна/CI | ✅ |
| AC2.7 | чистий worktree: install → generate (postinstall), `pnpm build`, `pnpm typecheck` | ручна | ✅ |
| AC3.1, 3.2 | D › AC3.1 AC3.2 | integration | ✅ |
| AC3.3–3.9 | D › AC3.3 … AC3.9 | integration | ✅ |
| AC3.10 | passwordHash = null (D › AC3.1/3.2, evidence 01) + рев'ю seed-data.ts | integration | ✅ |
| AC4.1, 4.5, 4.7 | R › AC4.1 / AC4.5 / AC4.7 | e2e | ✅ |
| AC4.2, 4.3 | R › AC4.2 / AC4.3 returns a sanitized 503; readiness.service.spec › AC4.2 | e2e+unit | ✅ |
| AC4.4 | R › AC4.4 (black hole < 3 c); readiness.service.spec › AC4.4 | e2e+unit | ✅ |
| AC4.6 | R › AC4.6 | e2e | ✅ + evidence 03 |
| AC4.8, 4.9, 4.10 | A › AC4.8 / AC4.9 / AC4.10 | e2e | ✅ |
| AC4.11 | prisma.service.spec › AC4.11 + e2e без hanging handles | unit+e2e | ✅ |
| AC5.1 | R › AC5.1 | e2e | ✅ |
| AC5.2 | ручна: знімок dev-БД до/після `pnpm check` + 3 додаткові e2e-прогони | ручна | ✅ |
| AC5.3, 5.4 | test/support/test-database.spec.ts › AC5.3 / AC5.4 | unit | ✅ |
| AC5.5 | e2e двічі поспіль + окремо seed.int-spec і schema.int-spec: усі зелені | ручна | ✅ |
| AC5.6 | `pnpm db:test:migrate` + global-setup | ручна | ✅ |
| AC6.1–6.5 | статичний огляд ci.yml (postgres:17-alpine, pg_isready, db:test:migrate перед тестами, без TODO, літерали, `_test`) | огляд | ✅ |
| AC6.3, 6.6 | потребують запуску CI на PR | CI | ⏳ (не перевірено локально) |
| AC7.1–7.3 | env.schema.spec › AC7.1 / AC7.2 / AC7.3 | unit | ✅ |
| AC7.4, 7.5 | test-database.spec › AC7.4/AC7.5; env.schema.spec › AC7.2+AC7.5 | unit | ✅ |
| AC7.6 | огляд `.env.example` (TEST_DATABASE_URL, застарілого коментаря немає) і README | огляд | ✅ |

## Додані тести
Немає: прогалин, суттєвих для AC, не знайдено — кожен AC має тест або ручну перевірку.

## Ручні перевірки
- **AC2.7**: чистий `git worktree` HEAD без node_modules і src/generated → `pnpm install --frozen-lockfile` сам виконав `prisma generate` (postinstall); після видалення dist `pnpm build` проходить; `pnpm typecheck` після install проходить. Примітка: якщо вручну видалити src/generated і не робити install, `typecheck` падає (генерує лише install/build) — відповідає AC (після install).
- **AC3** (одноразова БД `crm_qa_seed`, потім видалена): `db:migrate` → 3 запуски `db:seed`, exit 0, щоразу 2 / 5 / 6; повторний `db:migrate` → «No pending migrations»; `NODE_ENV=production db:seed` → exit ≠ 0. На dev-БД сид не запускався.
- **AC5.2/5.5**: dev-БД `crm` до і після `pnpm check` та ще трьох e2e-прогонів: users 5, workspaces 2, memberships 6, migrations 1; лічильники pg_stat_database tup_inserted/updated/deleted ідентичні (695/101/33) — жодного запису.

## Знайдені дефекти
| # | Серйозність | AC | Кроки | Очікувано | Фактично |
| --- | --- | --- | --- | --- | --- |
| — | — | — | — | — | дефектів немає |

Зауваження (не дефекти): AC2.6/AC6 на PG17 і зелений CI на PR підтвердить лише перший run CI.

## Перевірки
pnpm build ✅ · typecheck ✅ · lint ✅ · test ✅ (40, 6 файлів) · test:e2e ✅ (50, 5 файлів)
`pnpm check` exit 0. Разом 90 тестів.

## Evidence
Знято з застосунку (`PORT=3100`, dev-БД `crm`; другий знімок — `DATABASE_URL` на порт 5999). Пароль у командах замасковано (`PGPASSWORD=***`); усі PNG переглянуто.

| Файл | Що показує | AC |
| --- | --- | --- |
| [01-api-calls.png](https://github.com/hansmen/crm-duet/blob/evidence/CRM-004/01-api-calls.png) | /ready 200; /v1/ready 404; /health 200; /v1/users 404; дані сиду (воркспейси, користувачі, memberships з ролями), `\d users` (citext, unique), міграція init | AC4.1, AC4.8, AC1.24, AC3.1/3.2/3.8, AC1.5, AC2.x |
| [02-swagger-ui.png](https://github.com/hansmen/crm-duet/blob/evidence/CRM-004/02-swagger-ui.png) | Swagger UI: /health і /ready | AC4.10 |
| [03-ready-db-down.png](https://github.com/hansmen/crm-duet/blob/evidence/CRM-004/03-ready-db-down.png) | БД недоступна: /ready 503 у єдиному форматі без витоку, /health 200 | AC4.2, AC4.3, AC4.6, AC4.7 |

## Вердикт: pass
