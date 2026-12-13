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

## [CRM-005] [@business-analyst] [DONE] — 2026-12-13

**Що зроблено:**
- Написано `spec.md` для зрізу 1: 4 stories (register, login, me, захист акаунтів без пароля), AC1.1–AC4.4 у Given/When/Then, BR1–BR13, доменна модель (User/Workspace/Membership).
- Рішення BA: автологін після register — так (cookie `HttpOnly` на 201; на 400/401/409 cookie немає); воркспейс `Personal workspace` (slug у схемі немає, назва неунікальна); пароль 10…128 code points, без правил композиції, NFKC, без trim/обрізання; логін перевіряє лише непорожній ≤128; невідомі поля ігноруються; єдина форма `AuthResult` `{ user{id,email,createdAt}, workspaces[{id,name,role}] }` для register/login/me.
- Non-enumerating login: 401 з однаковим тілом для неіснуючого email / невірного пароля / `passwordHash=null`; перевіряється однаковою кількістю argon2-верифікацій (фіктивний хеш), а не точним часом.
- Register на існуючий email (у т.ч. `passwordHash=null`) → 409 без зміни хеша/воркспейсів; гонка → один 201, один 409; тест атомарності (відкат user+workspace+membership) — AC1.23.
- Механізм токенів, назви/TTL/атрибути cookie, параметри argon2 не визначались (ADR 0003).

**Артефакти:**
- `docs/work/CRM-005-auth/spec.md`

**Перевірки:**
| Команда | Результат |
| --- | --- |
| тести/збірка | ⏭ not run (лише документація) |

**Відкриті питання / ризики:**
- Блокуючих немає. Архітектору: rehash-on-login, валідатор email/IDN і ліміт тіла (413), блок-лист паролів відкладено (кандидат у беклог), register розкриває 409 до CRM-025. AC2.4 ззовні залежить від того, що ADR дозволить фіктивну верифікацію з тими самими параметрами argon2.

**Наступний крок:** @solution-architect — `design.md` (узгодити з ADR 0003): контракт, Zod-схеми, argon2-параметри, cookie-атрибути, мапінг AC → тести.

## [CRM-005] [@solution-architect] [NEEDS-INPUT] — 2026-12-13 09:18

**Що зроблено:**
- Написано ADR 0003 (status: proposed): модель сесій A vs B (C відхилено) + спільні рішення для обох варіантів.
- Перевірено реєстр (`pnpm view`, 2026-12-13): `@nestjs/jwt` 12.0.5 (peer ^12), `@nestjs/throttler` 6.8.0 (peer ^12), `@nestjs/passport` 12.0.2 (не потрібен), `@node-rs/argon2` 2.2.2, `argon2` 0.45.3.
- **`@nestjs/authentication` 1.0.0 існує** (опубліковано 2026-12-04, first-party, без сторонніх залежностей): глобальний guard + `@Public()`, серверні cookie-сесії (`SessionCookieProvider`/`SignInService`), `TokenService` (JWT + опаковий refresh із сімействами й reuse detection, але для bearer-клієнтів), `PasswordHasher` на scrypt. Документацію прочитано лише з .d.ts: docs.nestjs.com з середовища агентів заблоковано.
- NestJS 12.6.3 має вбудований `app.enableCsrfProtection({ trustedOrigins })` (Fetch Metadata + Origin, алгоритм Go).
- Спайк у scratchpad: обидва argon2-пакети ставляться під pnpm 10 без дозволу build-скриптів, хешують Argon2id m=19456,t=2,p=1 за десятки мс, PHC-хеші взаємно сумісні. `node:crypto.argon2` у Node 22 відсутній.

**Артефакти:**
- `docs/adr/0003-authentication-sessions.md` — ADR (EN), status proposed, рекомендація A.

**Спільні рішення (незалежно від A/B):** CSRF = SameSite + `enableCsrfProtection` (trustedOrigins = CORS_ORIGIN), без double-submit; Argon2id через `@node-rs/argon2` (без install-скрипта, `onlyBuiltDependencies` не змінюється; не імпортувати const enum `Algorithm` через isolatedModules); dummy-хеш для non-enumerating login; `@nestjs/throttler` ^6.8.0 in-memory лише на auth-роутах (CRM-023); глобальний guard deny-by-default без passport; у токені/сесії лише користувач — воркспейс і роль CRM-006 перевіряє в БД; auth-таблиці без workspace_id.

**Питання користувачу (рішення A чи B):**
- **A — JWT access (15 хв) у httpOnly cookie + опаковий refresh (хеш у БД), ротація, reuse detection, сімейства (рекомендую).** Відповідає ADR 0001 «cookie-JWT», наявним `JWT_*`, Swagger `access_token`, дослівно roadmap §5 (refresh, reused credentials). Найвища навчальна цінність (JWT, ротація, reuse). Мінуси: більше коду (2 cookie, 2 таблиці, гонки при паралельному refresh); після logout access живе до 15 хв.
- **B — серверні сесії: опаковий sid у cookie + таблиця sessions у Postgres, без JWT, через first-party `@nestjs/authentication`.** Найпростіше й найбезпечніше для браузера: миттєве відкликання, fixation/login-CSRF/idle-TTL «з коробки». Мінуси: відхід від ADR 0001 і заміна `JWT_*` у env/CI; немає JWT/refresh у навчанні; бібліотека 1.0.0 віком 9 днів, документація агентам недоступна.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run (лише документ, коду не змінено) |

**Відкриті питання / ризики:** вибір A/B; при B — супершидинг рядка «cookie-JWT» в ADR 0001 і зміни env/CI.

**Наступний крок:** @orchestrator — поставити користувачу питання A чи B; після відповіді @solution-architect переводить ADR 0003 в accepted і пише design.md (після spec від @business-analyst).

## [CRM-005] [@solution-architect] [DONE] — 2026-12-13 10:05

**Що зроблено:**
- ADR 0003 → `accepted` (варіант A, «Decided by the project owner on 2026-12-13»); B позначено як відхилений власником; у даних прибрано `expires_at` у refresh_tokens (живе до `sessions.expires_at`), `Secure` = `NODE_ENV=production`, rehash-on-login — «коли зміняться параметри».
- Написано `design.md` для зрізу register/login/me: модулі й файли `src/auth/*`, контракт трьох ендпойнтів, Zod-схеми, cookie-атрибути, JWT, env-валідація (TTL → секунди з межами, access < refresh, різні секрети, валідні origin-и), міграція `add_auth_sessions`, алгоритми сервісу, мапінг усіх AC1.1–AC4.4 на тести, план із 11 кроків, ризики.
- **D1:** таблиці `sessions` + `refresh_tokens` створюються вже в CRM-005, register/login видають обидві cookie; CRM-023 додає лише логіку без міграції й без зміни контракту.
- **Транзакції (ризик PR #5):** перевірено код `@prisma/adapter-pg` 7.10.1 — interactive, batch і неявна транзакція вкладеного запису йдуть одним шляхом (`startTransaction` → `release()` без помилки), тож batch/nested ризик НЕ обходять. Рішення: register = один вкладений `user.create` (user+membership+workspace+session+refresh), без interactive; + `idle_in_transaction_session_timeout: 20s` у POOL_OPTIONS; залишковий ризик обмежений (≤1 зайвий невдалий запит); рекомендовано tech-тікет на обгортку адаптера.
- Відповіді BA: rehash-on-login — ні; email — `z.email()` Zod 4 (ASCII; non-ASCII → 400); ліміт тіла — стандартні 100 KB (413).
- Spike на зібраному dist: невалідний JSON → 400, >100 KB → 413, `enableCsrfProtection` cross-origin → 403 — усе в єдиному форматі. Zod `prefault({})` дає 400 з обома полями на порожнє тіло.
- `errorFormat: 'minimal'` у PrismaService — щоб 500 не логував аргументи (хеш), AC1.22.

**Артефакти:**
- `docs/adr/0003-authentication-sessions.md` — accepted.
- `docs/work/CRM-005-auth/design.md` — технічний дизайн зрізу.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm --filter @crm/api build` | ✅ pass (для spike на dist; код не змінено) |
| typecheck / lint / test / test:e2e | ⏭ not run — змінено лише документацію |

**Відкриті питання / ризики:**
- Не блокує: AC2.5 перелічує `""` серед паролів для 401, а AC2.7 робить `""` → 400; у дизайні пріоритет AC2.7 — QA/BA підтвердити.
- Ризики R1–R10 у design.md §8 (головні: adapter-pg + query_timeout, генерація Swagger для Zod transform).
- Пропозиція в бекло́г: tech-тікет «adapter-pg: знищувати клієнт транзакції після query_timeout»; прибирання прострочених сесій після CRM-023.

**Наступний крок:** @database-engineer — крок 1 плану (моделі Session/RefreshToken, міграція add_auth_sessions, resetDatabase, int-тести FK/каскаду); далі @backend-developer — кроки 2–11.

## [CRM-005] [@database-engineer] [DONE] — 2026-12-13

**Що зроблено (крок 1 плану design.md §6):**
- `apps/api/prisma/schema.prisma`: моделі `Session`, `RefreshToken` за §3.1, `User.sessions`.
- Міграція `apps/api/prisma/migrations/20261213100629_add_auth_sessions/migration.sql` (створена через `pnpm db:migrate:dev --name add_auth_sessions` на dev-БД crm): лише CREATE TABLE/INDEX + 2 FK ON DELETE CASCADE, без DROP; `users` не змінено.
- `test/support/db.ts`: `resetDatabase()` → `TRUNCATE TABLE refresh_tokens, sessions, memberships, users, workspaces CASCADE`.
- `test/integration/schema.int-spec.ts`: новий блок «sessions and refresh_tokens» (11 тестів: defaults, not-null, FK обох таблиць, UNIQUE token_hash у т.ч. між сесіями, varchar(64), каскад user→sessions→refresh_tokens без зачіпання чужих, каскад session→tokens, resetDatabase, revokedAt/usedAt).
- `test/integration/migrations.int-spec.ts`: очікуваний список таблиць, FK та індекси доповнено.
- Не чіпав: POOL_OPTIONS / errorFormat (крок 2, backend), сид (без змін за дизайном).

**Перевірки:** `db:test:migrate` застосовано; `db:drift` — No difference detected; build, typecheck, lint, test, test:e2e — зелені.

**Ризики:** немає. Міграція не мерджена в main — можна редагувати до PR.

**Наступний крок:** @backend-developer — кроки 2–11.
