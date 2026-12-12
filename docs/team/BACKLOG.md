# Backlog

Підтримує `product-manager`. Порядок у таблиці — це пріоритет. Історія виконання тікетів — у `docs/team/STATUS.md`. Майлстоуни посилаються на `docs/backend-learning-roadmap.md`.

Статуси: `todo` · `ready` (пройдено DoR) · `in-progress` · `review` · `done` · `blocked`

| ID | Назва | Тип | Майлстоун | Статус | Примітки |
| --- | --- | --- | --- | --- | --- |
| CRM-000 | Налаштування команди агентів, скілів, оркестрації та звітності | tech | — | done | Див. `docs/work/CRM-000-team-setup/handoff.md` |
| CRM-001 | Додати відсутні залежності в `apps/api/package.json` (`@nestjs/config`, `@nestjs/swagger`, `zod`, `helmet`, `cookie-parser` + типи) і повернути зелені `build`/`test` | bugfix | 3 | todo | Зараз `main` не збирається: залежності ставить лише Windows-скрипт `scripts/setup.cmd` |
| CRM-002 | Крос-платформні скрипти setup/check (замінити або доповнити `.cmd`) | tech | 2 | todo | Користувачі macOS/Linux і CI |
| CRM-003 | Мінімальний CI (GitHub Actions): install → build → typecheck → lint → test → test:e2e | tech | 2 | todo | Після CRM-001 |
| CRM-004 | Prisma: підключення, перша міграція (users, workspaces, memberships), сид, `/ready` | feature | 4 | todo | |
| CRM-005 | Автентифікація: register/login/refresh/logout, cookie, argon2, rate-limit | feature | 5 | todo | Спершу ADR про дизайн сесій |
| CRM-006 | Воркспейси, ролі, guard членства, тести ізоляції | feature | 6 | todo | |
| CRM-007 | Контакти та компанії: CRUD, фільтри, пагінація, soft delete | feature | 7 | todo | Перший CRM-зріз |
| CRM-008 | ADR: вибір S3-сумісного сховища замість MinIO | spike | 8 | todo | Рішення за користувачем |
| CRM-009 | Синхронізувати документацію з кодом (README/PROJECT_STATUS досі кажуть, що `.env` не валідується, хоча це вже реалізовано) | docs | — | todo | |

Наступний вільний ID: **CRM-010**
