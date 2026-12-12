# CLAUDE.md — CRM Duet

## Мова

- З користувачем спілкуємось **українською**.
- Код, коміти, коментарі в коді та документація в репозиторії (`README.md`, `docs/**`, ADR, `PROJECT_STATUS.md`) пишемо **англійською**, як це вже прийнято в проєкті.
- Робочі артефакти команди в `docs/work/**` можна писати українською.

## Що це за проєкт

Навчальна CRM, у якій головний продукт — API. Монорепо на pnpm:

| Шлях | Що там |
| --- | --- |
| `apps/api` | NestJS 12 (ESM, strict TS, Vitest, oxlint). Головний продукт |
| `apps/web` | Необов'язковий тестовий клієнт, ще не створений. Фронтенд поки поза скоупом (ADR 0001) |
| `packages/shared` | Спільні типи, ще не створено |
| `docs/adr` | Архітектурні рішення |
| `docs/backend-learning-roadmap.md` | Послідовність майлстоунів 1–10 |
| `PROJECT_STATUS.md` | Журнал прогресу; оновлюється після кожного майлстоуну |
| `docs/team` | Процес команди: `ORCHESTRATION.md`, `BACKLOG.md`, журнал статусів `STATUS.md` |
| `docs/work/<ID>` | Артефакти конкретного завдання (brief, spec, design, звіти) |

Стек (ADR 0001): NestJS + TypeScript, PostgreSQL + Prisma, Zod (`StandardSchemaValidationPipe`), Swagger,
cookie-JWT, мультитенантність через спільні таблиці з `workspace_id`. Redis/BullMQ, Mailpit, S3 підключаємо лише тоді, коли до них дійде майлстоун.

Поточна HTTP-обв'язка (`apps/api/src/setup-app.ts`): helmet, cookie-parser, CORS allow-list, URI-версіонування (`/v1/...`; `/health` — version-neutral),
глобальна Zod-валідація, `AllExceptionsFilter` з єдиним форматом помилки `{ statusCode, error, message, path, timestamp }`, Swagger на `/docs`.

## Команди (з кореня репозиторію)

```bash
cp -n .env.example .env          # один раз
pnpm install
docker compose up -d postgres redis mailpit   # MinIO-образи не тягнуться
pnpm dev | build | test | test:e2e | typecheck | lint
```

Перед тим як оголосити завдання завершеним, усі п'ять перевірок (`build`, `typecheck`, `lint`, `test`, `test:e2e`) мають проходити.

## Конвенції коду (apps/api)

- ESM: відносні імпорти закінчуються на `.js`; `import.meta.dirname` замість `__dirname`.
- Тести на Vitest: `vi.fn()`, а не `jest.fn()`. Юніт-тести лежать поруч із кодом як `*.spec.ts`, e2e — у `test/*.e2e-spec.ts`.
- Шари: controller (HTTP) → service (бізнес-правила) → Prisma (доступ до даних). Контролер не звертається до Prisma напряму.
- Валідація: Zod-схеми через `@Body({ schema })` / `@Query({ schema })` / `@Param('id', { schema })`.
- **Кожна бізнес-таблиця має `workspace_id`, і кожен запит фільтрується за ним.** Для кожного ресурсу потрібен тест на ізоляцію між воркспейсами.
- Перш ніж брати сторонню бібліотеку, перевір перший-партійні пакети `@nestjs/*` (див. `apps/api/AGENTS.md`).
- Залежність додаємо тоді, коли починається її майлстоун, і завжди через `pnpm --filter @crm/api add ...`, щоб вона потрапила в `package.json` та lockfile.

## Безпека та Git

- Ніколи не комітимо `.env`, секрети чи токени. `docs/plan` у `.gitignore` і змінювати його не можна.
- Працюємо в гілках `feature/<ID>-<slug>` або `fix/<ID>-<slug>` від свіжого `main`; в `main` напряму не пушимо — лише через PR із зеленим CI.
- Повідомлення комітів: англійською, у стилі Conventional Commits, з номером тікета (`fix(api): add missing deps [CRM-001]`).

## Команда агентів та оркестрація

У `.claude/agents/` описано віртуальну команду, у `.claude/skills/` — її скіли.
Повний процес розписано в [`docs/team/ORCHESTRATION.md`](docs/team/ORCHESTRATION.md).

Коротко:

- Головна сесія — **оркестратор** (скіл `/orchestrate`). Вона приймає запит, визначає тип роботи й передає етапи відповідним агентам. Сама вона код фічі не пише.
- Маршрут масштабується за розміром тікета **S / M / L** (`docs/team/ORCHESTRATION.md` §2): S — виконавець → code-reviewer; M — архітектор → виконавець → QA → code-reviewer; L — повний конвеєр. Агенти запускаються з моделлю з їхнього frontmatter.
- Повний конвеєр (L): `product-manager` → `business-analyst` → `solution-architect` → (`database-engineer`) → `backend-developer` / `frontend-developer` → `qa-engineer` → `security-reviewer` + `code-reviewer` → `devops-engineer` (за потреби) → `tech-writer`.
- Агенти обмінюються даними через файли в `docs/work/<ID>/`, а не через пам'ять розмови.
- **Звітність (скіл `handoff`)**: кожен агент на старті й наприкінці етапу дописує в `docs/team/STATUS.md` рядок `дата | [CRM-NNN] [@агент] [СТАТУС] що зроблено → next: @агент`, а повний хендоф — у `docs/work/<ID>/log.md`. Статуси: `IN-PROGRESS`, `DONE`, `APPROVED`, `CHANGES-REQUESTED`, `BLOCKED`, `NEEDS-INPUT`, `MERGED`. При закритті тікета оркестратор пише `docs/work/<ID>/handoff.md`.
- Ворота (gates): DoR перед розробкою, усі перевірки зелені перед рев'ю, жодних blocker-зауважень від рев'юерів перед злиттям.
- **Автопілот увімкнено** (`docs/team/ORCHESTRATION.md` §7): оркестратор сам пушить гілки, створює PR, чекає зелений CI і рев'ю агентів, зливає в `main` і бере наступний тікет. Зупиняється лише на рішеннях користувача: рівноцінні архітектурні варіанти, скоуп/пріоритети, видалення даних, платні сервіси, 3 невдалі ітерації.
