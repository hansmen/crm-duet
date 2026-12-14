# Backlog

Підтримує `product-manager`. Порядок у таблиці — це пріоритет. Історія виконання тікетів — у `docs/team/STATUS.md`. Майлстоуни посилаються на `docs/backend-learning-roadmap.md`.

Статуси: `todo` · `ready` (пройдено DoR) · `in-progress` · `review` · `done` · `blocked`

| ID | Назва | Тип | Майлстоун | Статус | Примітки |
| --- | --- | --- | --- | --- | --- |
| CRM-000 | Налаштування команди агентів, скілів, оркестрації та звітності | tech | — | done | Див. `docs/work/CRM-000-team-setup/handoff.md` |
| CRM-001 | Додати відсутні залежності в `apps/api/package.json` (`@nestjs/config`, `@nestjs/swagger`, `zod`, `helmet`, `cookie-parser` + типи) і повернути зелені `build`/`test` | bugfix | 3 | done | Виправлено в `97ca76b`. Див. `docs/work/CRM-001-missing-deps/` |
| CRM-012 | Режим автопілота: auto PR → CI → review → merge (ORCHESTRATION §7, скіл orchestrate) | docs | — | done | Запит користувача 2026-12-12 |
| CRM-002 | Крос-платформні скрипти setup/check (замінити або доповнити `.cmd`) | tech | 2 | done | Користувачі macOS/Linux і CI |
| CRM-003 | Мінімальний CI (GitHub Actions): install → build → typecheck → lint → test → test:e2e | tech | 2 | done | Після CRM-001. `build` і `typecheck` — обов'язкові ворота (`lint` не ловить відсутні модулі); `test:e2e` потребує env-змінних у CI (`DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`) |
| CRM-013 | Evidence: скріншоти API/Swagger/БД (скіл `evidence`, гілка `evidence`, посилання в PR) | tech | — | done | Запит користувача 2026-12-12; baseline у `evidence/baseline-main/` |
| CRM-004 | Prisma: підключення, перша міграція (users, workspaces, memberships), сид, `/ready` | feature | 4 | done | Brief: `docs/work/CRM-004-prisma/brief.md`. Один PR; включає Postgres service у CI. Без CRUD-ендпойнтів, auth (CRM-005) і guard-ів (CRM-006). Exit check M4 (HTTP-операція із записом) закривається разом із CRM-005 |
| CRM-014 | Масштабований маршрут S/M/L і модель агентів із frontmatter | tech | — | done | Запит користувача 2026-12-12 |
| CRM-015 | `/ready`: не накопичувати `SELECT 1` після таймауту (дедуплікація in-flight перевірки) | tech | 4 | done | size: S; code review CRM-004 minor #1 |
| CRM-016 | Процес: пріоритет «тип vs розмір» у §2; DoR/BACKLOG/orchestrate без PM/BA/tech-writer для S/M | docs | — | done | size: S; code review CRM-004 minor #2–#3 |
| CRM-017 | `capture.cjs`: маскувати паролі в URL підключення; оголосити залежність `playwright` | tech | — | done | size: S; code review CRM-004 minor #4 |
| CRM-018 | `pnpm audit`: high у `effect@3.20.0` (через Prisma CLI) — `pnpm.overrides` або оновлення Prisma | tech | — | done | size: S; security review CRM-004 minor #1; лише dev-tooling |
| CRM-019 | Сид: дозволяти лише при `NODE_ENV` ∈ {development, test} або `ALLOW_SEED=1` | tech | 4 | done | size: S; security review CRM-004 minor #2 |
| CRM-005 | Автентифікація (зріз 1): register (+персональний воркспейс з owner) / login / `GET /v1/auth/me`, argon2, cookie, non-enumerating login | feature | 5 | done | size: L (розбито, див. CRM-023). Brief: `docs/work/CRM-005-auth/brief.md`. Спершу ADR про дизайн сесій; вимога з security review CRM-004: користувач з `passwordHash = null` не логіниться, реєстрація на існуючий email не встановлює пароль. Закриває exit check M4 (HTTP-запис) |
| CRM-023 | Автентифікація (зріз 2): refresh з ротацією і reuse detection, logout з відкликанням сесії, rate limit на auth | feature | 5 | done | size: M/L; залежить від CRM-005; закриває exit check M5. Також з security review PR #6: #1 rate limit (major, прийнятий ризик до CRM-023 — без публічного деплою до злиття), #4 ліміт кількості сесій на користувача; access-JWT звіряти з `sessions`. Між CRM-005 і CRM-023 login без rate limit (production немає) |
| CRM-024 | Password reset (non-enumerating, токени лише як хеш, лист через Mailpit) | feature | 5 | todo | P1; відкладено з CRM-005 (roadmap §5); потребує SMTP/Mailpit; exit check M5 не вимагає |
| CRM-025 | Підтвердження email | feature | 5 | todo | P2; roadmap §5 відкладає до стабільного базового auth; усуне enumeration через register |
| CRM-026 | 2FA (TOTP) | feature | — | todo | P2; roadmap: пізній майлстоун; не починати до завершення майлстоунів 6–7 |
| CRM-020 | Пул БД: `query_timeout`/`statement_timeout`/`keepAlive`, обмеження віку in-flight `/ready` | tech | 4 | done | size: S; code review PR #4 minor #1 |
| CRM-021 | Сид без `ALLOW_SEED=1` — лише на localhost-хостах | tech | 4 | done | size: S; code review PR #4 minor #2 |
| CRM-022 | Процес: GATE 1 в orchestrate для S/M; tech-writer не ставить `done` у BACKLOG; nit маскування capture.cjs | docs | — | done | size: S; code review PR #4 minor #3–#4 + nit |
| CRM-027 | Обгортка над `@prisma/adapter-pg`: знищувати клієнт інтерактивної транзакції після `query_timeout` | tech | 4 | todo | size: S; ризик з code review PR #5 і design CRM-005 R-транзакції |
| CRM-028 | Прибирання прострочених/відкликаних сесій і refresh-токенів | tech | 5 | todo | size: S; після CRM-023 |
| CRM-029 | Перед першим деплоєм: обов'язковий `NODE_ENV=production` (Secure cookie, заборона плейсхолдерів секретів), перевірка ентропії `JWT_*` секретів | tech | — | todo | size: S; security review PR #6 minor #2, nit #6; devops |
| CRM-030 | `AllExceptionsFilter`: для помилок Prisma логувати лише name/code, без stack/аргументів | tech | — | todo | size: S; code review PR #6 M2 |
| CRM-031 | Лок-аут жертви через per-email ліміт login: ключ email+IP / device cookie / CAPTCHA; спільне сховище лімітів (Redis) | tech | 8 | todo | size: M; security review PR #7 minor #2; разом з Redis (майлстоун 8) |
| CRM-006 | Воркспейси (список/створення/перегляд/перейменування), guard членства і ролей owner/admin/member, шаблон тестів ізоляції (зріз 1 з 2) | feature | 6 | done | size: L (розбито, див. CRM-032). Brief: `docs/work/CRM-006-workspaces/brief.md`. P0, блокує CRM-007. Спосіб вибору активного воркспейсу (шлях/заголовок) — рішення architect |
| CRM-032 | Керування членами воркспейсу: список, зміна ролі, видалення члена, вихід; інваріант «≥ 1 owner» (зріз 2 з 2) | feature | 6 | done | size: M; P1; залежить від CRM-006; M6 завершується разом із ним; без інвайтів (CRM-033). CRM-007 від нього не залежить; зміна ролі на owner — під advisory lock ліміту MAX_OWNED_WORKSPACES (security review PR #8 minor #5) |
| CRM-035 | Rate limit на запис воркспейсів (POST/PATCH `/v1/workspaces`) і майбутніх ресурсів; квота записів на воркспейс | tech | 6 | todo | size: S; security review PR #8 minor #4; PR #11 security minor #2 (квота companies/contacts) |
| CRM-007 | Компанії (зріз 1 з 5 майлстоуну 7): CRUD, фільтри/пошук, сортування, пагінація (ADR 0005), soft delete + restore | feature | 7 | done | size: M/L, один PR (PR #11). Перший CRM-зріз; залежить від CRM-006 (guard + шаблон ізоляції T1-T10) і ADR 0004/0005. Brief: `docs/work/CRM-007-contacts-companies/brief.md` (папка зберігає назву тікета; контакти винесено в CRM-036). Перша міграція з `workspace_id`; soft delete (`deleted_at`) закладає патерн для всіх наступних ресурсів |
| CRM-036 | Контакти (зріз 2): CRUD, зв'язок контакт→компанія, фільтри/пошук, сортування, пагінація, soft delete + restore | feature | 7 | done | size: M/L, один PR (PR #12); залежить від CRM-007. Перший крок — борг CRM-007 (handoff.md «Відкладено»). Перевірка `companyId` на той самий воркспейс (T5); унікальність email серед активних у воркспейсі (409); видимість компанії в контакті після її soft delete — див. brief |
| CRM-037 | Угоди, воркспейс-пайплайни та стадії (зріз 3): CRUD, зв'язок угода→контакт/компанія, переміщення між стадіями у транзакції | feature | 7 | todo | size: L, за потреби розбити на два PR (пайплайни/стадії; угоди); залежить від CRM-036; перший крок — борг CRM-036 (handoff.md «Відкладено»: сторож relation select/include); потрібне рішення про дефолтний пайплайн при створенні воркспейсу (BA/architect) |
| CRM-038 | Задачі (зріз 4): CRUD, прив'язка до контакту/компанії/угоди, виконавець-член воркспейсу, дедлайн, фільтри | feature | 7 | todo | size: M; залежить від CRM-037 (прив'язка до угод) |
| CRM-039 | Історія активностей (зріз 5): стрічка подій по контакту/компанії/угоді, створення нотаток | feature | 7 | todo | size: M/L; залежить від CRM-038; стрічка без верхньої межі — потрібен окремий ADR (курсорна пагінація, ADR 0005 §Alternatives); аудит-історія змін і outbox — майлстоун 9, не тут |
| CRM-033 | Запрошення в воркспейс по email (токени запрошень лише як хеш, лист через Mailpit) | feature | 8 | todo | P2; потребує пошти (майлстоун 8); залежить від CRM-032; до того додавання членів лише напряму в БД у тестах |
| CRM-034 | Передача ownership і видалення воркспейсу | feature | 6 | todo | P2; **видалення даних — потребує рішення користувача** (soft/hard, відновлення, підтвердження); залежить від CRM-032; не починати до CRM-007; будь-який новий шлях видачі ролі owner має брати той самий advisory lock ліміту (security review PR #8 minor #5); каскадне видалення акаунта не має лишати воркспейс без owner; DELETE/PATCH членів мають розрізняти «рядок уже зник» (CRM-032 review N9, security nit #6) |
| CRM-008 | ADR: вибір S3-сумісного сховища замість MinIO | spike | 8 | todo | Рішення за користувачем |
| CRM-009 | Синхронізувати документацію з кодом (README/PROJECT_STATUS досі кажуть, що `.env` не валідується, хоча це вже реалізовано) | docs | — | done | Закрито в межах CRM-001 |
| CRM-010 | `scripts/setup.cmd`: прибрати `pnpm add`, замінити на `pnpm install --frozen-lockfile` | tech | 2 | done | devops; code review CRM-001, minor #1 |
| CRM-011 | Додати `engines.node` (`>=22.12`) у `package.json` | tech | 2 | done | Можна разом з CRM-003; code review CRM-001, minor #2 |

Наступний вільний ID: **CRM-040**
