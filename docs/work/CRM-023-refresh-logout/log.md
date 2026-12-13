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
