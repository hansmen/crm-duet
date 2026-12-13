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
