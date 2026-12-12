# Status log

Журнал статусів команди. **Append-only:** кожен агент дописує рядок у кінець, нічого не редагується і не видаляється.
Формат і правила — `.claude/skills/handoff/SKILL.md`.

```text
YYYY-MM-DD HH:MM | [CRM-NNN] [@виконавець] [СТАТУС] що зроблено → next: @агент | user | —
```

Статуси: `[IN-PROGRESS]` · `[DONE]` · `[APPROVED]` · `[CHANGES-REQUESTED]` · `[BLOCKED]` · `[NEEDS-INPUT]`

Швидкий пошук:

```bash
grep '\[CRM-001\]' docs/team/STATUS.md                     # історія тікета
grep '\[@backend-developer\]' docs/team/STATUS.md          # робота агента
grep -E '\[(BLOCKED|NEEDS-INPUT)\]' docs/team/STATUS.md    # що чекає
```

## Log

2026-12-12 18:58 | [CRM-000] [@orchestrator] [IN-PROGRESS] Старт: підключення репозиторію й аналіз проєкту
2026-12-12 19:06 | [CRM-000] [@orchestrator] [DONE] Аналіз проєкту: знайдено, що main не збирається (відсутні залежності в apps/api) → next: CRM-001
2026-12-12 19:10 | [CRM-000] [@orchestrator] [DONE] Створено 11 агентів, 18 скілів, ORCHESTRATION.md, BACKLOG.md, CLAUDE.md (коміт 9131a9d) → next: —
2026-12-12 19:11 | [CRM-000] [@orchestrator] [BLOCKED] Push гілки claude/dev-team-setup — 403, немає доступу Claude GitHub App до hansmen/crm-duet → next: user
2026-12-12 19:16 | [CRM-000] [@orchestrator] [DONE] Додано систему звітності: скіл handoff, STATUS.md, теги [тікет] [@агент] [СТАТУС] у всіх агентах → next: —
2026-12-12 19:18 | [CRM-000] [@orchestrator] [DONE] Хендоф CRM-000 написано (docs/work/CRM-000-team-setup/handoff.md) → next: user (запуск CRM-001)
2026-12-12 19:17 | [CRM-000] [@orchestrator] [DONE] Гілку claude/dev-team-setup запушено на GitHub (доступ надано) → next: user (запуск CRM-001)
