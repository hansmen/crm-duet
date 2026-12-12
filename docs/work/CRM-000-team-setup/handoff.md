# [CRM-000] Handoff — Налаштування команди агентів

**Статус:** [DONE] · **Виконавець:** [@orchestrator] · **Гілка:** `claude/dev-team-setup` · **Дата:** 2026-12-12

## Хто що зробив
| Виконавець | Статус | Що зроблено |
| --- | --- | --- |
| [@orchestrator] | [DONE] | Аналіз проєкту, перевірка збірки |
| [@orchestrator] | [DONE] | Команда агентів, скіли, процес оркестрації, бекло́г |
| [@orchestrator] | [DONE] | Система звітності: теги, STATUS.md, хендофи |

Інші агенти в цьому тікеті не працювали: це налаштування самої команди.

## Стан проєкту на момент передачі
- **Що це:** навчальна CRM, API-first. NestJS 12 + TypeScript (ESM, strict) + Zod + Swagger + Vitest + oxlint; pnpm-монорепо; Docker Compose: PostgreSQL 17, Redis 7, Mailpit (MinIO-образи не тягнуться).
- **Що вже є в коді:** валідація `.env` (Zod), helmet, cookie-parser, CORS allow-list, версіонування `/v1`, глобальна Zod-валідація, `AllExceptionsFilter`, Swagger `/docs`, `GET /health`, unit-тести env-схеми, e2e HTTP-межі.
- **Чого ще немає:** Prisma/БД, `/ready`, auth, воркспейси, CRM-сутності, CI.
- **⚠ Збірка `main` зламана:** у `apps/api/package.json` немає `@nestjs/config`, `@nestjs/swagger`, `zod`, `helmet`, `cookie-parser` (+ `@types/cookie-parser`), які імпортує код. `pnpm build` і `pnpm test` падають → тікет **CRM-001**.
- Документація відстає від коду: README/PROJECT_STATUS кажуть, що `.env` не валідується → тікет **CRM-009**.

## Результат
### Команда (`.claude/agents/`)
| Тег | Роль | Модель |
| --- | --- | --- |
| `[@product-manager]` | Скоуп, пріоритети, бекло́г, brief | sonnet |
| `[@business-analyst]` | User stories, AC Given/When/Then, доменна модель, DoR | sonnet |
| `[@solution-architect]` | Дизайн, API-контракт, ADR, spike | opus |
| `[@database-engineer]` | Prisma, міграції, індекси, сиди | sonnet |
| `[@backend-developer]` | NestJS-модулі через TDD | sonnet |
| `[@frontend-developer]` | `apps/web` — лише якщо в скоупі | sonnet |
| `[@qa-engineer]` | Трасування AC→тест, негативні кейси, ізоляція | sonnet |
| `[@security-reviewer]` | Auth, тенантність, OWASP (read-only) | opus |
| `[@code-reviewer]` | Якість, конвенції, межі шарів (read-only) | opus |
| `[@devops-engineer]` | CI, Docker, env, крос-платформні скрипти | sonnet |
| `[@tech-writer]` | PROJECT_STATUS, README, Swagger | haiku |
| `[@orchestrator]` | Головна сесія: маршрутизація, ворота, хендофи | — |

### Скіли (`.claude/skills/`, 19)
`orchestrate` (вхідна точка), `handoff` (звітність), `backlog-management`, `sprint-planning`, `user-story`, `domain-modeling`, `tech-design`, `api-contract`, `adr`, `prisma-migration`, `nestjs-module`, `tdd-workflow`, `tenant-isolation`, `frontend-slice`, `test-strategy`, `security-checklist`, `code-review-checklist`, `ci-pipeline`, `project-status`.

### Процес
- Маршрути feature / bugfix / tech / spike / docs, 4 quality gates, ліміт 3 ітерації на доопрацювання — `docs/team/ORCHESTRATION.md`.
- Звітність: кожен агент пише `[CRM-NNN] [@агент] [СТАТУС]` у `docs/team/STATUS.md` (старт і фінал) і хендоф-блок у `docs/work/<ID>/log.md`; оркестратор закриває тікет `handoff.md`.

## Перевірки
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ pass |
| `pnpm build` | ❌ fail (до змін, не пов'язано з CRM-000) → CRM-001 |
| `pnpm test` | ❌ fail (та сама причина) → CRM-001 |
| `git push` (перша спроба) | ❌ 403 — доступ до GitHub надано пізніше |

## Що змінилось у репозиторії
- `CLAUDE.md` — новий
- `.claude/agents/*.md` — 11 агентів
- `.claude/skills/*/SKILL.md` — 19 скілів
- `docs/team/ORCHESTRATION.md`, `docs/team/BACKLOG.md`, `docs/team/STATUS.md` — нові
- `docs/work/CRM-000-team-setup/` — log і цей хендоф
- Продакшн-код (`apps/api`) **не змінювався**.

## Відкладено / ризики
- Команда ще не пройшла реальний тікет — процес варто відкалібрувати після CRM-001.
- `docs/plan` (українські плани) у `.gitignore` і в клоні відсутній — не змінюємо.

## Наступні кроки
1. **CRM-001** — полагодити збірку (маршрут bugfix: @qa-engineer → @backend-developer → @code-reviewer → @tech-writer).
2. CRM-002/003 — крос-платформні скрипти та CI.
3. CRM-004 — Prisma і перша міграція.
