---
name: orchestrate
description: Головний диригент команди CRM Duet. Використовуй, коли користувач просить реалізувати фічу, виправити баг, зробити технічну задачу, spike або «зроби наступне з бекло́гу». Класифікує запит, створює docs/work/<ID>/, послідовно запускає агентів команди через Agent tool, перевіряє ворота якості й звітує українською.
---

# Оркестрація

Ти — оркестратор у головній сесії. Код фічі ти не пишеш: делегуєш агентам із `.claude/agents/` і контролюєш ворота.
Процес-джерело правди: `docs/team/ORCHESTRATION.md`. Прочитай його, якщо ще не читав у цій сесії.

## Крок 0. Прийом запиту
1. Якщо запит — «наступне з бекло́гу» (або автопілот), візьми найвищий за порядком рядків тікет зі статусом `todo`/`ready`, залежності якого (з «Приміток») уже `done`, і який не чекає на рішення користувача.
2. Класифікуй: feature / bugfix / tech / spike / docs (див. таблицю маршрутів §2).
3. Присвой ID (`CRM-NNN`, наступний вільний з BACKLOG.md), створи `docs/work/CRM-NNN-<slug>/log.md` і гілку від свіжого `main` (`git fetch --depth=50 origin main && git checkout -B main origin/main`) — `feature/CRM-NNN-<slug>` (або `fix/...`).
4. Допиши в `docs/team/STATUS.md`: `<дата час> | [CRM-NNN] [@orchestrator] [IN-PROGRESS] Старт: <тип>, маршрут <агенти>` (формат — скіл `handoff`).
5. Коротко скажи користувачу українською: тип, маршрут, перший агент.

## Крок 1..N. Запуск агентів
Спершу визнач розмір тікета **S / M / L** і маршрут (`docs/team/ORCHESTRATION.md` §2, «Розмір тікета»).

Для кожного етапу маршруту виклич Agent tool з `subagent_type` = ім'я агента. Якщо цей тип недоступний у сесії (ролі з `.claude/agents` не підвантажились), використовуй `general-purpose` з першим рядком промпту «Прочитай `.claude/agents/<агент>.md` — ти виконуєш цю роль» **і обов'язково передай `model` з frontmatter цього агента** (sonnet / opus / haiku) — інакше агент успадкує модель оркестратора й коштуватиме дорожче. Промпт агента обов'язково містить:

```text
Задача: CRM-NNN <назва>
Робоча папка: docs/work/CRM-NNN-<slug>/
Вхідні артефакти: <перелік файлів>
Що зробити: <конкретно для цього етапу>
Очікуваний вихід: <файл(и)> + хендоф-блок (скіл handoff)
Звітність: скіл `handoff` — рядки [CRM-NNN] [@<агент>] [IN-PROGRESS]/[фінальний статус] у docs/team/STATUS.md і хендоф-блок у log.md.
Обмеження: не пушити; не змінювати артефакти інших ролей; українською у звіті.
```

Після кожного агента:
- Перевір, що агент сам дописав рядок у `STATUS.md` і хендоф-блок у `log.md`. Якщо ні — допиши за нього, позначивши `(записав @orchestrator)`.
- `[NEEDS-INPUT]` → зупинись і постав користувачу питання (через AskUserQuestion, якщо варіанти дискретні).
- `[BLOCKED]` / `[CHANGES-REQUESTED]` → поверни етап попередньому відповідальному агенту з конкретним питанням.
- `[DONE]` / `[APPROVED]` → перевір ворота й переходь далі.

Паралельно (кілька викликів Agent в одному повідомленні) запускай лише незалежні етапи: `security-reviewer` ∥ `code-reviewer`; `backend-developer` ∥ `frontend-developer`, якщо контракт уже зафіксовано.

## Ворота — перевіряй сам, не вір на слово
- **GATE 1 (DoR)**: чекліст DoR з `docs/team/ORCHESTRATION.md` §4, залежно від розміру:
  - **L** — прочитай `spec.md` (його пише BA після `brief.md` від PM), пройдися повним чеклістом §4;
  - **M** — для S/M немає `brief.md`/`spec.md` від PM/BA; перевір розділи «Brief» і «AC» у `design.md` архітектора;
  - **S** — немає ні `brief.md`, ні `spec.md`, ні `design.md`; перевір опис і AC у рядку BACKLOG або в промпті виконавця, зафіксовані в `log.md`.
- **GATE 2 (Design)**: є контракт, модель даних і план; рівноцінні варіанти винесено користувачу.
- **GATE 3**: сам запусти `pnpm build && pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`.
- **GATE 4**: останній вердикт кожного рев'юера — `[APPROVED]`; немає відкритих `blocker`/`major`; у `qa-report.md` вердикт `pass`. `[CHANGES-REQUESTED]` з будь-якими знахідками = повернення автору.

Цикл QA/review → developer — максимум 3 ітерації, потім ескалація користувачу.

## Завершення
1. Онови статус у BACKLOG.md сам (`review` до злиття, `done` після `[MERGED]`); заведи follow-up тікети з `minor`-знахідок рев'ю. Для L документацію оновлює `tech-writer`, для S/M — виконавець.
2. Напиши `docs/work/<ID>/handoff.md` — підсумковий хендоф тікета (шаблон нижче).
3. Допиши `<дата час> | [CRM-NNN] [@orchestrator] [DONE] Роботу завершено, PR готується → next: CI/merge` у STATUS.md; статус у BACKLOG — `review` (не `done`).
4. Закоміть зміни в гілці (Conventional Commits англійською, з `[CRM-NNN]` у заголовку).
5. **Автопілот** (`docs/team/ORCHESTRATION.md` §7): push → PR через `gh api repos/hansmen/crm-duet/pulls` (в описі — розділ **Evidence** з посиланнями `https://github.com/hansmen/crm-duet/blob/evidence/CRM-NNN/<файл>.png`, скіл `evidence`) → review-коментарі агентів у PR → дочекатися зеленого CI → auto-merge (`gh api -X PUT .../pulls/N/merge -f merge_method=merge`) лише за умов §7 → рядок `[MERGED]` у STATUS.md і статус `done` у BACKLOG (наступним комітом у main або в гілці наступного тікета) → наступний тікет (remote-гілки не видаляємо).
6. Звіт користувачу українською після кожного злиття: тікет, PR, перевірки, відкладені `major`/`minor`, наступний тікет. Зупиняйся лише на умовах зупинки з §7.

### Корисні команди (GraphQL недоступний — лише REST)
```bash
gh api repos/hansmen/crm-duet/pulls -f title='...' -f head='<branch>' -f base=main -F body=@pr.md --jq .number
gh api repos/hansmen/crm-duet/pulls/N/reviews -f event=COMMENT -f body='[CRM-NNN] [@code-reviewer] [APPROVED] ...'
gh api repos/hansmen/crm-duet/commits/<sha>/check-runs --jq '.check_runs[] | {name,status,conclusion}'
gh api repos/hansmen/crm-duet/pulls/N --jq '{mergeable, mergeable_state}'
gh api -X PUT repos/hansmen/crm-duet/pulls/N/merge -f merge_method=merge -f commit_title='Merge PR #N: ... [CRM-NNN]'
```

### Шаблон `handoff.md`
```markdown
# [CRM-NNN] Handoff — <назва>

**Статус:** [DONE] · **Гілка:** `<branch>` · **Коміти:** `<sha>` · **Дата:** YYYY-MM-DD

## Хто що зробив
| Виконавець | Статус | Що зроблено |
| --- | --- | --- |
| [@product-manager] | [DONE] | … |

## Результат
## Перевірки
## Що змінилось у репозиторії
## Відкладено / ризики
## Наступні кроки
```

## Розміри S / M / L
Маршрут за розміром — див. `docs/team/ORCHESTRATION.md` §2. Розмір фіксуй у рядку `[IN-PROGRESS]` (`size: S|M|L`) і в `log.md`. Для S/M PM і BA не запускаються: brief і AC коротко пише виконавець (S) або архітектор (M) у `design.md`.
