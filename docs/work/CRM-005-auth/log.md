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

## [CRM-005] [@backend-developer] [DONE] — 2026-12-13

**Що зроблено (кроки 2–11 design.md §6):**
- Крок 2: `env.schema.ts` — `JWT_*_TTL` як обмежені тривалості (→ секунди; `prefault` 15m/30d), `superRefine` (access < refresh, секрети різні, без ехо значень), `CORS_ORIGIN` — список валідних origin; `prisma.service.ts` — `idle_in_transaction_session_timeout: 20_000`, `errorFormat: 'minimal'`.
- Крок 3: `pnpm --filter @crm/api add -E @nestjs/jwt@12.0.5 @node-rs/argon2@2.2.2` (exact; lockfile оновлено, платформні optional-пакети argon2 є, «Ignored build scripts» лише `@scarf/scarf`, `esbuild` — не наші).
- Кроки 4–8: `src/auth/` — `password-hasher.ts`, `token.service.ts`, `auth-cookies.ts`, `access-token.guard.ts`, `public.decorator.ts`, `current-auth.decorator.ts`, `auth.schemas.ts`, `auth.service.ts`, `auth.controller.ts`, `auth.module.ts` (+ 7 `*.spec.ts`); `AuthModule` у `app.module.ts`; `@Public()` на `HealthController`.
- Крок 9: `setup-app.ts` — `enableCsrfProtection({ trustedOrigins })`; виправлено Swagger-схему безпеки: `addCookieAuth('access_token', undefined, 'access_token')` (за замовчуванням схема називалась `cookie`, а `@ApiCookieAuth('access_token')` посилався б на неіснуючу).
- Крок 10: e2e `test/auth-{register,login,me,security}.e2e-spec.ts`, int `test/integration/auth-register.int-spec.ts`, хелпер `test/support/app.ts` (createTestApp, captureLogs).
- Крок 11: README — розділ «Authentication»; `.env.example` без змін.

**Мапінг AC → тест:** AC1.1–1.10, 1.12–1.23 → `auth-register.e2e` (+ `auth.schemas.spec`, `password-hasher.spec`); AC1.11 і атомарність AC1.23 на рівні сервісу → `auth-register.int-spec`; AC2.1–2.10 → `auth-login.e2e` (AC2.6 також `auth.service.spec`, `password-hasher.spec`); AC3.1–3.9 → `auth-me.e2e` (+ `token.service.spec`, `access-token.guard.spec`); AC4.1–4.4, CSRF, guard публічні маршрути, OpenAPI → `auth-security.e2e`; Env/Pool → `env.schema.spec`, `prisma.service.spec`. AC2.5 vs AC2.7: порожній пароль на login → 400 (AC2.7), решта → 401, тест це фіксує.

**Відхилення від дизайну / нюанси (мінімальні):**
1. Версії залежностей — exact (`-E`, за вказівкою оркестратора), а не `^` з §6/§7.
2. `PasswordHasher` реєструється в `AuthModule` через `useFactory: () => new PasswordHasher()`: конструктор має необов'язковий параметр опцій (для дешевих параметрів у тестах), який Nest DI не резолвить.
3. `RegisterBody/LoginBody`: `.prefault({} as never)` — без касту не компілюється (`{}` не є валідним output-типом). `codePoints` — `Array.from(s).length` замість `[...s].length` (lint `no-misused-spread`).
4. `AuthService.register/login` повертають `{ result, tokens }`; cookie ставить контролер через `setAuthCookies(res, tokens, NODE_ENV)`. `clearAuthCookies` також приймає `nodeEnv` (для CRM-023).
5. Swagger: `prefault/transform/pipe` без `standardSchemaConverter` генерується коректно (тест на /docs-json перевіряє поля email/password і `workspaces`) — окремий конвертер не знадобився.
6. `errorFormat: 'minimal'` прибирає з помилок фрагмент коду виклику (перевірено unit-тестом), але для validation-помилок Prisma лишає блок аргументів; помилки БД (тригер AC1.23) аргументів і так не містили, тож e2e AC1.22 проходить і без `minimal` — це захист «у глибину», а не те, що ловить тест AC1.22.
7. TDD: для тривіальних модулів (token.service, auth-cookies, guard, schemas, service) spec і реалізація написані в одному кроці, першого «червоного» прогону окремо не фіксував (червоний прогін був для env/pool і кроків e2e-ізоляції не потребував). Всі спеки перевірено на мутаціях лише вибірково (errorFormat).

**Перевірки (з кореня, 2026-12-13):**
| Команда | Результат |
| --- | --- |
| `pnpm build` | pass; `node dist/main.js` стартує, `POST /v1/auth/login` → 401 Invalid credentials |
| `pnpm typecheck` | pass |
| `pnpm lint` | pass, 0 warnings |
| `pnpm test` | pass, 12 файлів / 186 тестів |
| `pnpm test:e2e` | pass, 10 файлів / 141 тест (разом з int) |
| `pnpm db:drift` | No difference detected |

**Змінені файли:** `README.md`, `apps/api/package.json`, `pnpm-lock.yaml`, `apps/api/src/{app.module.ts,setup-app.ts}`, `apps/api/src/config/env.schema{,.spec}.ts`, `apps/api/src/prisma/prisma.service{,.spec}.ts`, `apps/api/src/health/health.controller.ts`, нові `apps/api/src/auth/*`, `apps/api/test/auth-*.e2e-spec.ts`, `apps/api/test/integration/auth-register.int-spec.ts`, `apps/api/test/support/app.ts`, `docs/team/STATUS.md`. Нічого не закомічено і не запушено; гілка не перемикалась.

**Ризики / для QA:** (а) час e2e зріс (~23 с проти ~14 с) через production-параметри argon2; (б) тест AC4.4 — статична перевірка `src/auth/*.ts` на відсутність `user.update/upsert`; (в) e2e-тести AC1.23 створюють тригери в тестовій БД і прибирають у `afterEach`; (г) refresh-cookie видається, але не використовується до CRM-023.

**Наступний крок:** @qa-engineer.

## [CRM-005] [@code-reviewer] [APPROVED] — 2026-12-13 10:18

**Що зроблено:**
- Рев'ю `git diff origin/main...HEAD` (44 файли) проти ADR 0003, `spec.md`, `design.md`; оцінено 7 відхилень бекенду з log.md — усі прийнятні (п.2, п.4 — покращення; п.3 і п.6 — зауваження N2/M2).
- Опубліковано рев'ю в PR #6: https://github.com/hansmen/crm-duet/pull/6#pullrequestreview-6319220677

**Артефакти:**
- `docs/work/CRM-005-auth/code-review.md` — знахідки й вердикт APPROVED.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass, 0 warnings |
| `pnpm test` | ✅ pass, 12 файлів / 186 тестів |
| `pnpm build` | ⏭ not run (CI) |
| `pnpm test:e2e` | ⏭ not run: спільна тестова БД, паралельно QA/security; CI на 81d1dec — in progress |

**Відкриті питання / ризики:**
- M1 minor: тригери AC1.23 прибираються лише в afterEach; вбитий прогін лишає їх у тестовій БД; мітигація R10 («db:drift») не працює — Prisma не бачить тригерів.
- M2 minor: AllExceptionsFilter логує stack; PrismaClientValidationError містив би passwordHash навіть з errorFormat 'minimal' (зараз недосяжно) — tech-тікет, на оцінку @security-reviewer.
- M3 minor: у Swagger немає 413/500.
- 7 nit (див. code-review.md).

**Наступний крок:** @orchestrator — злиття після зеленого CI і вердикту @security-reviewer/@qa-engineer; M1–M3 — до злиття або follow-up на розсуд.

## [CRM-005] [@qa-engineer] [APPROVED] — 2026-12-13 10:19

**Що зроблено:**
- Матриця AC1.1–AC4.4 → тест (усі AC покрито, тести реально асертять вимоги); 4 minor-прогалини (G1–G4) описано, нових тестів не додавалось.
- Прогнано всі перевірки; evidence знято з зібраного API (порт 3100, dev-БД), опубліковано в гілку `evidence` (коміт fc6b906, папка CRM-005/). Токени в скріншотах замасковані. Сервер зупинено, тестовий акаунт видалено з dev-БД.
- Додаткові ручні CSRF-проби (Origin-only, Sec-Fetch-Site-only, text/plain) → 403.

**Артефакти:**
- `docs/work/CRM-005-auth/qa-report.md` — матриця, прогалини, перевірки, evidence, вердикт pass
- `evidence/CRM-005/01-api-calls.png`, `02-swagger-ui.png` (гілка evidence)

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass |
| `pnpm test` | ✅ 12 файлів / 186 |
| `pnpm test:e2e` | ✅ 10 файлів / 141 |
| `pnpm db:drift` | ✅ No difference detected |

**Відкриті питання / ризики:** G1 (HTTP-рівень гонки register), G2 (слабкий статичний AC4.4), G3 (логи агрегатно), G4 (/me лише з refresh-cookie) — minor; G5 (access-JWT не звіряється з sessions) — прийнято в ADR 0003, CRM-023.

**Наступний крок:** @security-reviewer ∥ @code-reviewer.

## [CRM-005] [@security-reviewer] [APPROVED] — 2026-12-13 10:19

**Що зроблено:**
- Security-рев'ю `git diff origin/main...HEAD` (PR #6): JWT (alg pinning, claims, exp), cookie, CSRF (прочитано реалізацію `@nestjs/core` 12.6.3), non-enumerating login/timing, Argon2id/NFKC/ліміти, mass assignment, витоки, env-секрети, refresh HMAC, guard/@Public, rate limit, helmet/CORS, залежності.
- Перевірено закриття вимог CRM-004 (null-hash не логіниться, register на існуючий email → 409 без змін; `effect` high більше не в audit).
- Опубліковано рев'ю в PR: https://github.com/hansmen/crm-duet/pull/6#pullrequestreview-6319223205

**Артефакти:**
- `docs/work/CRM-005-auth/security-review.md` — 7 знахідок і вердикт APPROVED

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm audit --prod` | ✅ 0 вразливостей |
| `pnpm test` | ✅ 186/186 |
| `pnpm test:e2e` | ⏭ not run — паралельно QA на спільній `crm_test` |

**Відкриті питання / ризики:**
- #1 major (прийнятий ризик): немає rate limit на login/register → перебір паролів і CPU-DoS через Argon2. Умова: жодного публічного деплою до злиття CRM-023.
- #2 minor: `NODE_ENV` default `development` вимикає `Secure` і заборону плейсхолдер-секретів → можлива підробка JWT при помилковому деплої; виправити до першого деплою.
- #3 minor: не вимагається `exp` у payload; #4 minor: сесії без ліміту й очищення (CRM-023).
- #5–#7 nit: @Public на класі HealthController, ентропія секретів, NFKC після ліміту довжини.

**Наступний крок:** @orchestrator — дочекатися QA і code-reviewer; merge дозволено (блокерів немає); знахідки #1–#4 перенести в CRM-023 / devops-тікет.

## [CRM-005] [@backend-developer] [DONE] — 2026-12-13 (раунд виправлень PR #6)

- security #3: `AccessPayload` у `token.service.ts` вимагає `exp` і `iat`; unit-тести (токен без exp / без iat, правильний секрет → `null`), e2e AC3.3 «no exp» → 401.
- security #5: `@Public()` знято з класу `HealthController`, поставлено на `health()` і `ready()`; e2e «/health, /ready, /docs-json публічні» зелений.
- code M1: `installFailureTrigger()` / `dropFailureTriggers()` у `test/support/db.ts`, `resetDatabase()` ідемпотентно прибирає тригери перед кожним тестом; три копії SQL в e2e/int замінено хелпером (одні імена `crm_test_fail*`).
- code M3: `@ApiPayloadTooLargeResponse` на register/login, `@ApiInternalServerErrorResponse` на register; e2e OpenAPI перевіряє 413/500.
- QA G4: e2e `/me` лише з `refresh_token` → 401.
- nits: `CurrentAuth` кидає 401 замість `as AuthContext`; design.md §6/§7 — exact pin (`-E`, 12.0.5 / 2.2.2). R10 у design.md не правив (поза переліком).

**Перевірки:** build, typecheck, lint (0 warnings), test (187), test:e2e (10 файлів / 142), db:drift (No difference) — зелені. Не коммічено.
**Наступний крок:** оркестратор (злиття PR #6).

## [CRM-005] [@security-reviewer] [APPROVED] — 2026-12-13 10:22 (re-review)

**Що зроблено:**
- Re-review коміту `4ff1955` (`git diff dc5dbe5..HEAD -- apps`): #3 (обов'язкові `exp`/`iat`) і #5 (`@Public()` на методах) виправлено; #1/#4 перенесено в CRM-023, #2/#6 — у CRM-029. Нових знахідок немає.
- COMMENT-рев'ю в PR #6: https://github.com/hansmen/crm-duet/pull/6#pullrequestreview-6319236240

**Артефакти:**
- `docs/work/CRM-005-auth/security-review.md` — секція «Re-review»

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm test` | ✅ 187/187 |
| `pnpm test:e2e` | ⏭ not run — спільна `crm_test`, за вказівкою оркестратора |

**Відкриті питання / ризики:**
- Merge-умова лишається: без публічного деплою до злиття CRM-023.

**Наступний крок:** @orchestrator — злиття PR #6 після approve від code-reviewer і зеленого CI.

## [CRM-005] [@code-reviewer] [APPROVED] — 2026-12-13 10:23 (re-review)

**Що зроблено:** перевірено раунд виправлень `dc5dbe5..4ff1955`. M1 (хелпери тригерів, прибирання в `resetDatabase`), M3 (Swagger 413/500), N6, N7 виправлено; M2 → CRM-030; security #3 (обов'язкові exp/iat) і #5 (`@Public` на методах), QA G4 — коректні й покриті тестами. Секцію «Re-review» дописано в `code-review.md`; COMMENT-рев'ю в PR #6.

**Перевірки (на 4ff1955):**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass, 0 warnings |
| `pnpm test` | ✅ pass, 187/187 |
| `pnpm test:e2e` | ✅ pass, 10 файлів / 142 тести |

**Відкриті питання / ризики:** 2 нові nit (порожній assert у тесті QA G4; R10 у design.md застарів). CI на 4ff1955 — in progress.

**Наступний крок:** @orchestrator — злиття після зеленого CI.

## [CRM-005] [@tech-writer] [DONE] — 2026-12-13 10:26

**Що зроблено:**
- `PROJECT_STATUS.md` (EN): оновлено «Last updated», «Current milestone» (M5 в роботі; exit check M4 закрито через register), «Completed» (CRM-005 пункти), «Verification» (результати останнього раунду на `4ff1955` з логів, без власного запуску), «Current limitations» (rate limit, відкликання access-JWT, refresh-cookie не використовується, 409 на register, NODE_ENV за замовчуванням, CRM-030), «Next steps» (синхронізовано з топом BACKLOG).
- `README.md`, розділ «Authentication»: звірено з `apps/api/src/auth`, `auth-cookies.ts`, `env.schema.ts`, `setup-app.ts`, `health.controller.ts`. Єдина фактична розбіжність — `/docs-json` теж публічний (e2e «/docs-json публічні»); додано. Атрибути cookie, TTL, Secure, CSRF, перелік публічних маршрутів і CRM-023 збігаються з кодом.
- `BACKLOG.md` не змінювався.

**Артефакти:**
- `PROJECT_STATUS.md` — оновлено
- `README.md` — розділ Authentication, один рядок
- `docs/team/STATUS.md` — рядки IN-PROGRESS і DONE

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build / typecheck / lint / test / test:e2e` | ⏭ not run (tech-writer, лише документація); результати взято з log.md `backend-developer` і `code-reviewer` на `4ff1955` |
| перевірка README/PROJECT_STATUS проти коду (grep/read `apps/api/src/auth`, config, setup-app) | ✅ зроблено вручну |

**Відкриті питання / ризики:**
- У BACKLOG CRM-005 ще має статус `in-progress`; за ORCHESTRATION §7 переводить у `review` оркестратор.
- CI на `4ff1955` ще в процесі; «Verification» це зазначає.
- Рядок IN-PROGRESS у STATUS.md помилково має `→ next: @tech-writer` (мій рядок; журнал append-only, не виправлено).
- Розділ «Current status» у README не згадує auth (поза скоупом цього завдання).

**Наступний крок:** @orchestrator — позначити CRM-005 як `review` у BACKLOG, дочекатися зеленого CI на `4ff1955` і злити PR #6.
