# CRM-005 — Log

## [CRM-005] [@product-manager] [DONE] — 2026-12-13 09:16

**Що зроблено:**
- Написано brief: register створює користувача + персональний воркспейс + membership owner (атомарно), без guard-ів/CRUD воркспейсів (це CRM-006).
- L розбито на 2 зрізи: CRM-005 (register+login+me) і CRM-023 (refresh-ротація+reuse, logout, rate limit).
- Відкладено з roadmap §5: CRM-024 password reset, CRM-025 email confirmation, CRM-026 2FA. OAuth — лише в out of scope.
- Технічний дизайн сесій/токенів не вирішувався (ADR @solution-architect).

**Артефакти:**
- `docs/work/CRM-005-auth/brief.md` — brief
- `docs/team/BACKLOG.md` — оновлено CRM-005, додано CRM-023…026, наступний вільний ID CRM-027

**Перевірки:**
| Команда | Результат |
| --- | --- |
| тести/збірка | ⏭ not run (лише документація) |

**Відкриті питання / ризики:**
- Не блокують: (1) персональний воркспейс при реєстрації; (2) розбиття і винесення password reset; (3) register розкриває існування email (409) до CRM-025.
- Між CRM-005 і CRM-023 login без rate limit.

**Наступний крок:** @business-analyst — spec.md для зрізу CRM-005 (AC, політика пароля, формат me, поведінка register щодо автологіну); CRM-023 — окремим spec пізніше.
