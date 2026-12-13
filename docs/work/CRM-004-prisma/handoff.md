# [CRM-004] Handoff — PostgreSQL + Prisma foundation, /ready

**Статус:** [DONE] → auto-merge · **Розмір:** L (повний маршрут) · **PR:** [#3](https://github.com/hansmen/crm-duet/pull/3) · **Гілка:** `feature/CRM-004-prisma` · **Дата:** 2026-12-13
У тому ж PR: CRM-013 (evidence-скріншоти), CRM-014 (маршрут S/M/L).

## Хто що зробив
| Виконавець | Статус | Що зроблено |
| --- | --- | --- |
| [@product-manager] | [DONE] | brief: скоуп / out-of-scope, розмір в один PR |
| [@business-analyst] | [DONE] | spec: 7 stories, AC S1–S7, доменна модель, DoR ✅ |
| [@solution-architect] | [DONE] | spike Prisma 7.10.1 + ESM/NestJS 12, design.md, ADR 0002 |
| [@database-engineer] | [DONE] | залежності, схема + міграція `init`, сид, PrismaModule, тестова інфраструктура, 72 тести |
| [@backend-developer] | [DONE] | `GET /ready` (200/503, 2 с), Swagger, e2e |
| [@devops-engineer] | [DONE] | CI: postgres:17 service, `db:test:migrate`, `db:drift`; README, .env.example, PROJECT_STATUS |
| [@qa-engineer] | [APPROVED] | матриця AC, ручні AC2.7/AC3/AC5.5, evidence (3 скріншоти) |
| [@security-reviewer] | [APPROVED] | 0 blocker/major; 2 minor → CRM-018, CRM-019 |
| [@code-reviewer] | [APPROVED] | 0 blocker/major; 4 minor → CRM-015, CRM-016, CRM-017 |
| [@orchestrator] | [DONE] | ворота, PR, evidence у PR, follow-up тікети |

## Результат
- Таблиці `users` (email `citext UNIQUE`), `workspaces`, `memberships` (роль-enum, унікальна пара, FK cascade); міграція `20261212223452_init`.
- Ідемпотентний детермінований сид (2 воркспейси / 5 користувачів / 6 memberships), відмова в production.
- `/ready`: 200 `{"status":"ok"}` / 503 «Database is not reachable» без витоку деталей; `/health` не залежить від БД.
- Тести працюють лише з `*_test` БД (guard + перевірка `current_database()` перед TRUNCATE).

## Перевірки
| Перевірка | Результат |
| --- | --- |
| `pnpm check` | ✅ unit 40/40, int+e2e 50/50 |
| CI на GitHub (PostgreSQL 17) | ✅ |
| `pnpm db:drift` | ✅ No difference detected |
| Знімок dev-БД до/після тестів | ✅ без змін |
| `pnpm audit --prod` | ⚠️ 1 high у `effect` (лише Prisma CLI) → CRM-018 |

## Evidence
[01-api-calls](https://github.com/hansmen/crm-duet/blob/evidence/CRM-004/01-api-calls.png) · [02-swagger-ui](https://github.com/hansmen/crm-duet/blob/evidence/CRM-004/02-swagger-ui.png) · [03-ready-db-down](https://github.com/hansmen/crm-duet/blob/evidence/CRM-004/03-ready-db-down.png)

## Відкладено (BACKLOG)
CRM-015 `/ready` in-flight dedup · CRM-016 узгодженість процесу S/M/L · CRM-017 маскування URL у capture.cjs · CRM-018 `effect` override · CRM-019 allowlist для сиду · вимога для CRM-005 щодо `passwordHash = null`.

## Наступні кроки
CRM-005 — автентифікація (L; спершу ADR про дизайн сесій — можливе рішення користувача).
