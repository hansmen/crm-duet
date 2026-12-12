# [CRM-001] Handoff — Missing dependencies in apps/api

**Статус:** [DONE] · **Тип:** bugfix · **Гілка:** `fix/CRM-001-missing-deps` · **Фікс:** `97ca76b` · **Дата:** 2026-12-12

## Хто що зробив
| Виконавець | Статус | Що зроблено |
| --- | --- | --- |
| [@orchestrator] | [DONE] | Маршрут bugfix, гілка, ворота GATE 3/4 (5/5 перевірок перезапущено незалежно) |
| [@qa-engineer] | [DONE] | Відтворив баг, точний перелік відсутніх пакетів, AC-1…AC-6 → `qa-report.md` |
| [@backend-developer] | [DONE] | Додав 5 runtime-пакетів + `@types/cookie-parser`, коміт `97ca76b` |
| [@code-reviewer] | [APPROVED] | 0 blocker / 0 major; 2 minor + 3 nit; `pnpm audit --prod` — 0 вразливостей → `code-review.md` |
| [@tech-writer] | [DONE] | PROJECT_STATUS, README (правило додавання залежностей, Node 22.12+), BACKLOG |

Пропущені етапи: PM/BA/Architect (bugfix-маршрут), DB (схема не змінювалась), Security (auth-логіка не змінювалась; audit зроблено в code review), DevOps (знахідки винесено в CRM-010/011).

## Результат
`main`-код знову збирається. Додано в `apps/api/package.json`:
- dependencies: `@nestjs/config ^12.1.1`, `@nestjs/swagger ^12.1.3`, `zod ^4.6.7`, `helmet ^9.0.0`, `cookie-parser ^1.4.7`
- devDependencies: `@types/cookie-parser ^1.4.10`

Код `apps/api/src` і `apps/api/test` не змінювався.

## Перевірки (перезапущено оркестратором)
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ |
| `pnpm build` | ✅ |
| `pnpm typecheck` | ✅ |
| `pnpm lint` | ✅ |
| `pnpm test` | ✅ 4/4 |
| `pnpm test:e2e` | ✅ 3/3 |
| `pnpm audit --prod` | ✅ 0 vulnerabilities |

## Що змінилось у репозиторії
- `apps/api/package.json`, `pnpm-lock.yaml` — фікс
- `PROJECT_STATUS.md`, `README.md` — синхронізовано з кодом (закрито й CRM-009)
- `docs/team/BACKLOG.md`, `docs/team/STATUS.md`, `docs/work/CRM-001-missing-deps/*`

## Відкладено / ризики
- CRM-010 — `scripts/setup.cmd` досі робить `pnpm add` → може знову розсинхронізувати залежності на Windows.
- CRM-011 — немає `engines.node` (потрібно ≥ 22.12).
- `pnpm lint` не ловить відсутні модулі → у CI (CRM-003) build і typecheck обов'язкові; e2e потребує env-змінних.
- `HealthController` без Swagger-описів — додати з наступною фічею.

## Наступні кроки
CRM-002 / CRM-003 / CRM-010 / CRM-011 (інфраструктурний пакет для @devops-engineer) → CRM-004 (Prisma).
