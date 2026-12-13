# Оркестрація команди

Цей документ описує, як віртуальна команда агентів працює над CRM Duet.
Агенти лежать у `.claude/agents/`, скіли — у `.claude/skills/`. Точка входу — скіл `/orchestrate`.

## 1. Склад команди

| Агент | Роль | Основні скіли | Головний артефакт |
| --- | --- | --- | --- |
| `product-manager` | Скоуп, пріоритети, бекло́г, майлстоуни | `backlog-management`, `sprint-planning` | `docs/team/BACKLOG.md`, `docs/work/<ID>/brief.md` |
| `business-analyst` | Вимоги, user stories, acceptance criteria, доменна модель | `user-story`, `domain-modeling` | `docs/work/<ID>/spec.md` |
| `solution-architect` | Технічний дизайн, API-контракт, ADR, декомпозиція | `api-contract`, `adr`, `tech-design` | `docs/work/<ID>/design.md`, `docs/adr/*` |
| `database-engineer` | Prisma-схема, міграції, індекси, сиди | `prisma-migration` | `apps/api/prisma/**` |
| `backend-developer` | NestJS-модулі, сервіси, контролери, тести | `nestjs-module`, `tdd-workflow`, `tenant-isolation` | `apps/api/src/**` |
| `frontend-developer` | Тестовий клієнт `apps/web` (поки неактивний) | `frontend-slice` | `apps/web/**` |
| `qa-engineer` | Тест-стратегія, e2e/інтеграційні тести, перевірка AC, скріншоти-докази | `test-strategy`, `tenant-isolation`, `evidence` | `docs/work/<ID>/qa-report.md`, гілка `evidence` |
| `security-reviewer` | Auth, ізоляція тенантів, OWASP, секрети | `security-checklist` | `docs/work/<ID>/security-review.md` |
| `code-reviewer` | Якість коду, конвенції, архітектурні межі | `code-review-checklist` | `docs/work/<ID>/code-review.md` |
| `devops-engineer` | Docker Compose, CI, env, деплой | `ci-pipeline` | `.github/workflows/**`, `docker-compose.yml` |
| `tech-writer` | README, PROJECT_STATUS, Swagger-описи, changelog | `project-status` | `README.md`, `PROJECT_STATUS.md` |

## 2. Типи робіт і маршрути

Оркестратор класифікує кожен запит і веде його відповідним маршрутом.

| Тип | Приклад | Маршрут |
| --- | --- | --- |
| **Feature** | «Додай контакти й компанії» | PM → BA → Architect → DB → Backend (+Frontend) → QA → Security + Code review → Writer |
| **Bugfix** | «POST /contacts повертає 500» | QA (відтворити, написати тест, що падає) → Backend → Code review → Writer (status) |
| **Tech task** | «Підключити Prisma», «Додати CI» | Architect → DB/Backend/DevOps → Code review → Writer |
| **Spike / дослідження** | «Що обрати замість MinIO?» | Architect → ADR (status: proposed) → рішення за користувачем |
| **Docs** | «Онови README» | Writer → Code review (легкий) |

Етапи, у яких немає роботи, пропускаємо явно й фіксуємо в `docs/work/<ID>/log.md` (наприклад: «DB: skipped — немає змін схеми»).

### Розмір тікета S / M / L (з CRM-014; економія токенів)

Кожен агент стартує з нуля і перечитує контекст (~90–200 тис. токенів), тому маршрут масштабується під розмір. Розмір визначає оркестратор на старті й пише його в рядок `[IN-PROGRESS]` (`size: S|M|L`) і в BACKLOG.

| Розмір | Критерії | Маршрут |
| --- | --- | --- |
| **S** | Фікс ≤ ~50 рядків, конфіг, залежність, документація; без нової поведінки API | виконавець → `code-reviewer` |
| **M** | Технічна задача або невелика фіча без нової моделі даних, auth чи тенантності | `solution-architect` (короткий `design.md` із brief+AC в одному файлі) → виконавець → `qa-engineer` (+ evidence) → `code-reviewer` |
| **L** | Нова модель даних, auth, ролі, ізоляція воркспейсів, нова інфраструктура | повний маршрут §3 |

Правила:
- `security-reviewer` — лише якщо зачеплено auth, сесії, тенантність, input-валідацію на нових ендпойнтах, секрети або завантаження файлів (у будь-якому розмірі).
- `tech-writer` для S/M не запускається: виконавець сам оновлює README/PROJECT_STATUS, якщо змінились команди чи поведінка.
- Якщо під час роботи з'ясувалось, що тікет більший — оркестратор підвищує розмір і добирає пропущені етапи.
- Брифінг агента — мінімальний: лише шляхи до вхідних артефактів і завдання; агент сам читає потрібне.

## 3. Потік фічі

```text
 користувач
     │ запит
     ▼
 ОРКЕСТРАТОР ──► product-manager ── brief.md (проблема, скоуп, out-of-scope, пріоритет)
     │                │
     │                ▼
     │         business-analyst ── spec.md (stories, AC у форматі Given/When/Then, edge cases)
     │                │
     │        ═══ GATE 1: Definition of Ready ═══
     │                ▼
     │       solution-architect ── design.md (модулі, API-контракт, модель даних, план задач, ризики) [+ ADR]
     │                │
     │        ═══ GATE 2: Design approved (за потреби — користувачем) ═══
     │                ▼
     │       database-engineer ── схема + міграція + сид       (якщо змінюються дані)
     │                ▼
     │       backend-developer ── код + unit/integration тести  (TDD)
     │       frontend-developer ─ (лише якщо apps/web у скоупі)
     │                │
     │        ═══ GATE 3: build/typecheck/lint/test/test:e2e зелені ═══
     │                ▼
     │       qa-engineer ── qa-report.md (AC ✔/✘, тести ізоляції, негативні кейси)
     │                ▼
     │       security-reviewer ∥ code-reviewer ── *-review.md (blocker / major / minor)
     │                │
     │        ═══ GATE 4: усі рев'юери [APPROVED], 0 blocker/major, AC закрито ═══
     │                ▼
     │       devops-engineer ── (якщо змінилися env/CI/compose)
     │                ▼
     │       tech-writer ── README / PROJECT_STATUS / Swagger / changelog
     │                │
     ▼                ▼
 push → PR → зелений CI → auto-merge (§7) → звіт користувачу → наступний тікет
```

Паралельно можна запускати лише незалежні етапи: security ∥ code review, а також backend ∥ frontend, якщо контракт уже зафіксовано в `design.md`.

### Цикли повернення

- QA знайшов дефект → назад до `backend-developer` з посиланням на AC і тест, що падає. Не більше **3 ітерацій**; далі ескалація до користувача.
- Рев'юер виставив `blocker` → назад до автора, після виправлення повторне рев'ю лише зміненого.
- Архітектор виявив, що вимога суперечлива → назад до BA/PM, а не «вигадувати» самостійно.

## 4. Ворота (Quality Gates)

### Definition of Ready (GATE 1)

- [ ] У `brief.md` є проблема, цінність, скоуп і out-of-scope.
- [ ] У `spec.md` кожна story має AC у форматі Given/When/Then, включно з негативними кейсами та кейсом ізоляції воркспейсів.
- [ ] Відкриті питання розв'язані або явно винесені на користувача.
- [ ] Завдання вміщується в один вертикальний зріз (≈ один PR).

### Design approved (GATE 2)

- [ ] Ендпойнти, коди відповідей, Zod-схеми запитів і відповідей описано в `design.md`.
- [ ] Зміни моделі даних описано, включно з індексами та `workspace_id`.
- [ ] Значущі рішення оформлено як ADR.
- [ ] Якщо є кілька рівноцінних варіантів, вибір робить користувач.

### Definition of Done (GATE 3 + GATE 4)

- [ ] `pnpm build && pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` — зелені (вивід вставлено у звіт).
- [ ] Кожен AC покритий щонайменше одним тестом; є тест на ізоляцію між воркспейсами для кожного нового ресурсу.
- [ ] Останній вердикт кожного рев'юера — `[APPROVED]`; немає відкритих `blocker`/`major` (major може бути відкладений лише окремим тікетом у BACKLOG із посиланням у рев'ю, і рев'юер це підтвердив).
- [ ] Swagger відображає нові ендпойнти.
- [ ] `PROJECT_STATUS.md` оновлено; README — якщо змінилися команди або сервіси.
- [ ] Нові залежності є в `apps/api/package.json` і `pnpm-lock.yaml`.

## 5. Хендоф і статуси (скіл `handoff`)

Кожен агент і оркестратор звітують в одному форматі з тегами:

```text
[CRM-NNN] [@виконавець] [СТАТУС]
```

Статуси: `[IN-PROGRESS]` · `[DONE]` · `[APPROVED]` · `[CHANGES-REQUESTED]` · `[BLOCKED]` · `[NEEDS-INPUT]` · `[MERGED]`.

Куди пишемо:

| Де | Що | Хто |
| --- | --- | --- |
| `docs/team/STATUS.md` | Один рядок на кожну зміну статусу (append-only): `дата час \| [CRM-NNN] [@агент] [СТАТУС] що зроблено → next: @агент` | Кожен агент сам, на старті й наприкінці етапу |
| `docs/work/<ID>/log.md` | Повний хендоф-блок: що зроблено, артефакти, перевірки, ризики, наступний крок | Кожен агент сам, наприкінці етапу |
| `docs/work/<ID>/handoff.md` | Підсумковий хендоф тікета для людини | `@orchestrator` при закритті тікета |
| `docs/team/BACKLOG.md` | Поточний статус тікета в таблиці | `@product-manager` / `@tech-writer` |

Правила:

1. Агент читає лише свої вхідні артефакти й код; на «пам'ять розмови» не покладається.
2. Агент не змінює артефакти іншої ролі й чужі рядки в STATUS.md. Якщо з чимось не згоден, пише про це у «Відкриті питання».
3. `[NEEDS-INPUT]` означає, що оркестратор зупиняється й ставить питання користувачу.
4. `[DONE]`/`[APPROVED]` — лише з реально запущеними перевірками.
5. Коміти містять номер тікета: `feat(api): ... [CRM-NNN]`.

Повний формат і приклади — у `.claude/skills/handoff/SKILL.md`.

## 6. Структура робочої папки завдання

```text
docs/work/
  CRM-001-fix-missing-deps/
    brief.md            # PM
    spec.md             # BA
    design.md           # Architect
    qa-report.md        # QA
    security-review.md  # Security
    code-review.md      # Code reviewer
    log.md              # хендоф-блоки всіх агентів (кожен дописує свій)
    handoff.md          # підсумковий хендоф тікета (оркестратор)
```

ID задач — `CRM-NNN`, наступний вільний номер береться з `docs/team/BACKLOG.md`.

## 7. Режим автопілота (увімкнено користувачем 2026-12-12)

Користувач делегував оркестратору повний цикл. Статус тікета в BACKLOG стає `done` лише після `[MERGED]`; до злиття — `review`. Повний цикл: **гілка → робота агентів → PR → CI → рев'ю → merge → наступний тікет** без підтвердження на кожному кроці.

### Цикл одного тікета
1. Взяти тікет з найвищим пріоритетом зі статусом `todo`/`ready` з `docs/team/BACKLOG.md` (порядок рядків = пріоритет, але залежності з «Приміток» мають бути `done`; пропускати ті, що чекають на рішення користувача).
2. Синхронізувати `main` і створити гілку `feature|fix/CRM-NNN-<slug>` від свіжого `main`.
3. Провести маршрут агентів (§2–§4) з усіма воротами.
4. Push гілки і створення PR через REST API (`gh api repos/hansmen/crm-duet/pulls ...`). Опис PR: summary, AC → тест, таблиця перевірок, **Evidence** (скріншоти з гілки `evidence`, скіл `evidence`), follow-ups, посилання на `docs/work/<ID>/`.
5. `@code-reviewer` (і `@security-reviewer`, якщо зачеплено auth/tenancy/input/secrets) публікує висновок у PR як review-коментар з тегами `[CRM-NNN] [@агент] [APPROVED|CHANGES-REQUESTED]`. GitHub не дозволяє автору схвалити власний PR, тому формальний approve замінюють ці ревʼю-коментарі разом із воротами.
6. Дочекатися зеленого CI (GitHub Actions `CI`) на head-коміті PR. Червоний CI → виправлення в тій самій гілці (до 3 ітерацій).
7. **Auto-merge**, лише якщо виконано ВСІ умови: CI зелений на head-коміті · **останній вердикт кожного рев'юера цього PR — `[APPROVED]`** (будь-який актуальний `[CHANGES-REQUESTED]` блокує злиття, незалежно від рівня знахідок) · 0 відкритих `blocker`/`major` (див. DoD §4) · QA `pass` (якщо етап був) · `mergeable_state: clean`. Після виправлень — повторне рев'ю змінених файлів і новий вердикт. Метод — merge commit, заголовок `Merge PR #N: <назва> [CRM-NNN]`.
8. Записати `[CRM-NNN] [@orchestrator] [MERGED]` у STATUS.md і перейти до наступного тікета. Злиті гілки оркестратор не видаляє (у сесії це заборонено політикою); для автоочищення увімкніть у GitHub *Settings → General → Automatically delete head branches*.

### Автопілот зупиняється і питає користувача, коли
- агент повернув `[NEEDS-INPUT]`: вибір між рівноцінними архітектурними варіантами (ADR зі статусом `proposed`), зміна скоупу чи пріоритетів;
- потрібно видалити дані (`docker compose down -v`, деструктивна міграція) або переписати історію `main`;
- потрібні платні чи зовнішні сервіси, нові секрети або доступи;
- 3 ітерації виправлень не дали зеленого CI чи рев'ю;
- бекло́г порожній або наступний тікет — фронтенд (поза скоупом за ADR 0001).

Після кожного злиття оркестратор коротко звітує користувачу: тікет, PR, результат перевірок, наступний тікет.

## 8. Що завжди вирішує тільки користувач

- Пріоритети й скоуп релізу; перенесення майлстоунів roadmap.
- Вибір між рівноцінними архітектурними варіантами (наприклад, альтернатива MinIO, дизайн сесій).
- Вимкнення автопілота або зміна його правил.
- Додавання платних або зовнішніх сервісів.
- Видалення даних (`docker compose down -v`, деструктивні міграції).
