# CRM-023 — log

2026-12-13 10:27 | [CRM-023] [@orchestrator] [IN-PROGRESS] Старт після merge PR #6. Розмір M; security-reviewer обов'язковий (auth).

## [CRM-023] [@solution-architect] [DONE] — 2026-12-13 10:34

**Що зроблено:**
- `design.md` (size M: Brief + AC + дизайн в одному файлі): AC-R1…R10 (refresh), AC-L1…L6 (logout), AC-S1…S5 (звірка сесії в guard-і), AC-C1…C2 (ліміт сесій), AC-T1…T7 (rate limit), мапінг exit check M5 → AC.
- Рішення: D1 міграції немає (таблиці й індекси з CRM-005 достатні) → @database-engineer skipped; D2 guard звіряє `sid` з `sessions` (PK-lookup ≈0.54 мс, spike) — миттєве відкликання; D3 без grace window (паралельний refresh = reuse, як в ADR 0003); D4 без interactive-транзакцій — claim через `updateMany where usedAt null`, пласкі `create`; D5 ліміт 10 активних сесій, витіснення найстаріших; D6 throttler на методах auth-контролера (login 10/хв IP + 10/15 хв email, register 10/год, refresh/logout 30/хв); D7 `TRUST_PROXY` (хопи, default 0); D8 refresh/logout → 204.
- ADR 0003: дописано розділ «Amendment (CRM-023)».

**Артефакти:**
- `docs/work/CRM-023-refresh-logout/design.md` — brief, AC, контракт, алгоритми, rate limit, мапінг тестів, план задач, ризики
- `docs/adr/0003-authentication-sessions.md` — amendment

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm view @nestjs/throttler` | ✅ 6.8.0 latest, peer `^12`, engines ok |
| ESM-імпорт throttler 6.8.0 (scratch) | ✅ named exports, `ttl` у мс |
| Prisma-spike на `crm_test` (лог запитів) | ✅ пласкі create/updateMany/findUnique без транзакції; вкладений create — з COMMIT; паралельний conditional update → 1/0 |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run — код не змінювався |

**Відкриті питання / ризики:**
- Рішень для користувача немає (усе в межах ADR 0003). Ризики R1–R9 у design.md §9: розлогін при паралельному refresh (клієнт — single-flight), email-throttler як lockout ≤15 хв, ліміти per-instance до Redis.
- Security review обов'язковий (auth).

**Наступний крок:** @backend-developer — план задач design.md §7 (кроки 1–8), TDD; далі @qa-engineer → @security-reviewer ∥ @code-reviewer.

## [CRM-023] [@backend-developer] [DONE] — 2026-12-13 11:00

**Що зроблено (кроки 1–8 design.md §7, TDD):**
- Крок 1: `@nestjs/throttler@6.8.0` (exact) через `pnpm --filter @crm/api add -E`; lockfile оновлено. Попередження «Ignored build scripts: @scarf/scarf, esbuild» з'являється від самого pnpm і не пов'язане з throttler (було й раніше).
- Крок 2: `TRUST_PROXY` (0..5, default 0) в `env.schema.ts` + spec (AC-T7), `.env.example`, `setupApp` (`trust proxy`, `addCookieAuth('refresh_token')`).
- Крок 3: `SessionService` (`create` з лімітом 10, `rotate`, `revoke`, `sessionIdByRefreshToken`, `isActive`), `MAX_ACTIVE_SESSIONS`, `REFRESH_TOKEN_FORMAT`; unit-spec + `test/integration/session-rotation.int-spec.ts` (10 паралельних rotate -> 1 успіх, 9 reuse). Без `$transaction`.
- Крок 4: `AccessTokenGuard` звіряє сесію через `SessionService.isActive`; усі наявні e2e CRM-005 зелені без змін.
- Крок 5: `AuthService.refresh/logout`, login через `SessionService.create`; контролер `POST /v1/auth/refresh|logout` (204, cookie очищаються на 401 refresh), Swagger.
- Крок 6: `ThrottlerModule` в `AuthModule`, `auth-rate-limit.ts` (`AUTH_RATE_LIMITS`, `@AuthRateLimit`, `emailTracker`); `createTestApp({ throttle, env })` (за замовчуванням throttle вимкнено; `env` проходить через `ConfigService.set` після `validateEnv`).
- Крок 7: e2e `auth-refresh`, `auth-logout`, `auth-sessions`, `auth-rate-limit` + `test/support/auth.ts`.
- Крок 8: README «Authentication», PROJECT_STATUS.md. BACKLOG не чіпав (оркестратор).

**AC -> тест:** R1-R3,R5-R10 `test/auth-refresh.e2e-spec.ts` (+ unit `session.service.spec.ts`); R4 e2e (`Promise.all`) + int-spec (N=10) + unit (count 0); L1-L6 `auth-logout.e2e-spec.ts`; S1-S3, C1, C2 `auth-sessions.e2e-spec.ts` + `access-token.guard.spec.ts` (S5); S4 наявний `auth-me`; T1-T6 `auth-rate-limit.e2e-spec.ts`; T7 `env.schema.spec.ts`; cookie-атрибути `auth-cookies.spec.ts`.

**Відхилення від дизайну (мінімальні):**
1. IP-throttler названо `default`, а не `ip`: тоді заголовки стандартні (`Retry-After`, `X-RateLimit-*`), як вимагає AC-T1. Email-throttler лишається `email` -> при блокуванні за email заголовок `Retry-After-email` (стандартна поведінка 6.8.0, як у design §3).
2. `SessionService.revoke(ids[])` приймає масив (`id: { in: [...] }`), reuse викликає його з одним id; семантика та сама.
3. `rotate` винесено в `SessionService` (як у кроці 3), `AuthService.refresh` лише підписує access і повертає залишок TTL.
4. `createTestApp({ env })` застосовує змінні через `ConfigService.set`, бо `ConfigModule` валідує `process.env` під час імпорту.

**Перевірки (з кореня, після останніх змін):**
| Команда | Результат |
| --- | --- |
| `pnpm build` | зелений |
| `pnpm typecheck` | зелений |
| `pnpm lint` | зелений, 0 попереджень |
| `pnpm test` | 14 файлів, 246 тестів |
| `pnpm test:e2e` | 15 файлів, 182 тести (включно з int-spec) |
| `pnpm db:drift` | No difference detected |

**Ризики / для рев'ю:** D3 (паралельний refresh = розлогін, клієнт single-flight), email-ліміт як lockout <=15 хв, ліміти per-instance, +1 PK-lookup на захищений запит. Міграції немає. Гілку не переключав, не комітив (є wip-коміт оркестратора 9bb48db; після нього змінено лише `auth-rate-limit.spec.ts`, README, PROJECT_STATUS, log/STATUS).

**Наступний крок:** @qa-engineer, далі @security-reviewer ∥ @code-reviewer.

## [CRM-023] [@qa-engineer] [APPROVED] — 2026-12-13 19:50

**Що зроблено:**
- Матриця трасування всіх AC-R1..R10, L1..L6, S1..S5, C1..C2, T1..T7 і exit check M5 → тести; перевірено, що тести асертять HTTP-відповідь, стан БД і наслідки. Прогалини G1-G3 — minor, прийняті.
- 6 перевірок на гілці (без змін коду, нових тестів не додавалось).
- Evidence: зібраний API на :3100 проти dev-БД, 12 викликів (register → refresh 204 → reuse 401 → me 401 → logout 204 → me 401, CSRF 403, 429 з Retry-After, стан сесій у БД) + Swagger. Скріншоти переглянуто, токени замасковані. Тестового користувача видалено з dev-БД, сервер зупинено.

**Артефакти:**
- `docs/work/CRM-023-refresh-logout/qa-report.md` — матриця, перевірки, evidence, вердикт pass
- гілка `evidence`, `CRM-023/01-api-calls.png`, `02-swagger-ui.png` (коміт 4bf0e87)

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ |
| `pnpm typecheck` | ✅ |
| `pnpm lint` | ✅ |
| `pnpm test` | ✅ 14 файлів / 246 тестів |
| `pnpm test:e2e` | ✅ 15 файлів / 182 тести |
| `pnpm db:drift` | ✅ No difference detected |

**Відкриті питання / ризики:** лічильники throttler in-memory (per-instance); паралельний refresh = розлогін (D3). Дефектів немає.

**Наступний крок:** @security-reviewer ∥ @code-reviewer.

## [CRM-023] [@code-reviewer] [APPROVED] — 2026-12-13 19:51

**Що зроблено:**
- Рев'ю diff `origin/main...HEAD` (34 файли) проти design.md (D1–D8, AC-R/L/S/C/T) і ADR 0003 Amendment: шари, SessionService API, guard D2, rotate/гонки, throttler, env, Swagger, залежність, тести, README/PROJECT_STATUS.
- Оцінка 4 відхилень: 1–3 прийнято; 4 (`ConfigService.set`) працює (перевірено scratch-експериментом на @nestjs/config 12.1.1), але пише в `process.env` і не впливає на значення, прочитані під час compile.
- Рев'ю опубліковано в PR #7: https://github.com/hansmen/crm-duet/pull/7#pullrequestreview-6321857988

**Артефакти:**
- `docs/work/CRM-023-refresh-logout/code-review.md` — знахідки й вердикт

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass, 0 попереджень |
| `pnpm test` | ✅ 14 файлів, 246 тестів |
| `pnpm test:e2e` | ⏭ not run — за інструкцією (QA паралельно на `crm_test`) |

**Відкриті питання / ризики:**
- minor #1 `test/support/app.ts:41-42` — env leak у `process.env`, обмеження `env` лише для значень, які читаються після compile.
- minor #2 `session-rotation.int-spec.ts:73-76` — можливий флейк AC-C1 при збігу мілісекунди `createdAt`.
- minor #3 README: при email-ліміті лише `Retry-After-email`.
- minor #4 OpenAPI-тест не покриває refresh/logout і 429.
- minor #5 PROJECT_STATUS: «PR #6 awaiting merge», CRM-005 не відмічено.
- 4 nit (див. code-review.md). Blocker/major немає.

**Наступний крок:** @orchestrator — злиття після APPROVED від @qa-engineer і @security-reviewer; minor #1–#5 — fixup @backend-developer у цьому PR або тех-борг.

## [CRM-023] [@security-reviewer] [CHANGES-REQUESTED] — 2026-12-13 19:51

**Що зроблено:**
- Security-рев'ю `git diff origin/main...HEAD` (b206f15): ротація/reuse/гонки, відкликані/прострочені сесії, logout, CSRF/cookie, sid-guard, ліміт сесій, throttler 6.8.0 (вихідний код guard/storage/ip), TRUST_PROXY, витоки в 401/429.
- **#1 major**: `emailTracker` перевіряє сиру довжину (>320 → ключ IP) до нормалізації, а Zod робить trim і приймає email → per-email ліміт обходиться пробілами (PoC через tsx). Фікс: нормалізувати до перевірки довжини + `.max(320)` на сирий email у схемі + тести.
- #2 minor: email-лок-аут жертви безстроковий (11 запитів/15 хв), а не «≤15 хв», як у R3 → виправити формулювання + follow-up тікет. #3 minor: `X-RateLimit-*-email` розкриває активність входу на email → `setHeaders: false` для throttler-а `email`. #4–#5 nit.
- CRM-005 #4 закрито (кап 10 + CRM-028), #1 закриється після фіксу #1; CRM-005 #2 пом'якшено sid-перевіркою.

**Артефакти:**
- `docs/work/CRM-023-refresh-logout/security-review.md` — знахідки, що перевірено, вердикт
- PR review: https://github.com/hansmen/crm-duet/pull/7#pullrequestreview-6321858177

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm test` | ✅ 246/246 |
| `pnpm audit --prod` | ✅ 0 вразливостей |
| PoC tsx (emailTracker + LoginBody, padded email) | ❌ відтворює #1 |
| `pnpm test:e2e` / сервер | ⏭ not run — за інструкцією (crm_test і порт 3100 зайняті QA) |

**Відкриті питання / ризики:**
- Безстроковий лок-аут (#2) — компроміс; повноцінне рішення (device cookie/CAPTCHA/Redis) поза скоупом.

**Наступний крок:** @backend-developer — виправити #1 (обов'язково), бажано #2 (документація) і #3; далі точковий re-review @security-reviewer.

## [CRM-023] [@backend-developer] [DONE] — 2026-12-13 (правки за security/code review PR #7)

**Security:**
- #1 (major): `emailTracker` спершу нормалізує (`normalizeEmail`, як схема), потім перевіряє довжину <= 254 (інакше fallback на IP); схема `Email` має `.max(320)` на сирий рядок до trim. Тести: unit (400 пробілів + `Victim@Example.com` -> той самий ключ, що й без пробілів; ключ == `LoginBody.parse(...).email`; межа 254/255), schema spec (сирий > 320 -> відхилено), e2e (11-й login з пробільними/регістровими варіантами з іншого IP -> 429; сирий рядок > 320 -> 400 на login і register).
- #3: throttler `email` має `setHeaders: false` (жодних `*-email` заголовків). Retry-After: 6.8.0 сам ставить лише `Retry-After` для IP-throttler-а, тому додано `AuthThrottlerGuard extends ThrottlerGuard` (перевизначає `throwThrottlingException` і виставляє стандартний `Retry-After`); працює для обох лімітів. Тести: e2e для блоку за email і за IP, заголовки login не містять `-email`.
- #2 (doc): design.md (§4.4 компроміс, R3, трекер) і ADR 0003 Amendment виправлено: блок можна утримувати безстроково (~1 запит/хв), посилання на CRM-031; README доповнено.
- #4/#5 (nit) не робив.

**Code review:** minor #1 `createTestApp({ env })` відновлює `process.env` у `app.close()`, JSDoc уточнено (діє лише на значення, що читаються після compile, напр. `TRUST_PROXY`, `CORS_ORIGIN`); #2 AC-C1 (int-spec) виставляє явні різні `createdAt`; #3 README/код узгоджені з `Retry-After`; #4 OpenAPI e2e: refresh (204/401/403/429, security `refresh_token`), logout (204/403/429, без 401), схема `refresh_token`, 429 на register/login, немає 429 на `me`; #5 PROJECT_STATUS.md: PR #6 злито, CRM-005 `[x]`.

**Перевірки (з кореня):** build, typecheck, lint (0 попереджень) зелені; `pnpm test` 14 файлів / 250 тестів; `pnpm test:e2e` 15 файлів / 187 тестів; `pnpm db:drift` без різниці. Не комітив.

**Наступний крок:** @security-reviewer (точковий re-review `auth-rate-limit.ts`, `auth.schemas.ts`) та @code-reviewer.

## [CRM-023] [@security-reviewer] [APPROVED] — 2026-12-13 19:56

**Що зроблено:** re-review `git diff 948ffe4..HEAD` (6692779). #1 major закрито: трекер нормалізує до перевірки довжини, схема має `.max(320)` на сирий рядок, PoC більше не відтворюється. #3 закрито: `setHeaders: false` для email-throttler-а. #2 задокументовано в ADR/design, follow-up CRM-031. `AuthThrottlerGuard` лише додає `Retry-After` при 429, нових витоків немає.

**Артефакти:** `docs/work/CRM-023-refresh-logout/security-review.md` (розділ Re-review); PR review https://github.com/hansmen/crm-duet/pull/7#pullrequestreview-6321877882

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm test` | ✅ 250/250 |
| `pnpm test:e2e` | ✅ 187/187 |
| `pnpm typecheck` / `pnpm lint` | ✅ / ✅ |
| `pnpm audit --prod` | ✅ 0 |

**Відкриті питання / ризики:** nit #4–#5 (за бажанням); CRM-029 перед першим деплоєм; CRM-031 (лок-аут).

**Наступний крок:** @orchestrator — merge за умови зеленого CI.
