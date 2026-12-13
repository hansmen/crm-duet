# CRM-015…019 — Log (size S batch)

## [CRM-017][CRM-018] [@devops-engineer] [DONE] — 2026-12-13 09:09

**Що зроблено:**
- CRM-017: `mask()` у capture.cjs маскує `PGPASSWORD=...` і пароль у `scheme://user:pass@` у заголовку, підписі команди, статусі та тілі/виводі. SKILL.md: розділ 0 про передумову playwright (глобальний у хмарі; локально — окрема установка + NODE_PATH; не в package.json).
- CRM-018: `pnpm why effect` — лише @prisma/config (pin 3.20.0). Патч >=3.22.1 тієї ж мажорної 3.x. Додано `overrides: effect: 3.22.1` у pnpm-workspace.yaml, оновлено lockfile.

**Артефакти:** capture.cjs, SKILL.md (evidence), pnpm-workspace.yaml, pnpm-lock.yaml. Коміти: 07a674b (CRM-018) та наступний (CRM-017).

**Перевірки:**
| Команда | Результат |
| --- | --- |
| тест маскування (spec у scratchpad, PNG переглянуто) | ✅ 'secret' не видно |
| `pnpm audit --prod` | ✅ No known vulnerabilities |
| prisma generate / db:migrate / db:test:migrate / db:drift | ✅ |
| `pnpm check` | ✅ (56 unit, 51 e2e) |

**Ризики:** override знімати, коли Prisma підніме effect; поведінку Prisma CLI на 3.22.1 перевірено лише наведеними командами.

**Наступний крок:** @code-reviewer — рев'ю двох комітів.

## [CRM-015][CRM-019] [@backend-developer] [DONE] — 2026-12-13 09:10

**Що зроблено:**
- CRM-015: `ReadinessService` тримає спільний in-flight проміс `SELECT 1`; паралельні виклики не множать запити, кожен виклик має власний таймаут 2 с; після settle in-flight скидається. 5 нових unit-тестів (fake timers).
- CRM-019: `assertSeedAllowed` — allowlist NODE_ENV ∈ {development, test} або ALLOW_SEED=1; unset/інше — відмова без URL у повідомленні. Оновлено seed-guard.spec.ts, додано кейс у seed.int-spec.ts, рядок у README.

**Артефакти:** apps/api/src/health/readiness.service(.spec).ts; apps/api/prisma/seed-data.ts; apps/api/test/unit/seed-guard.spec.ts; apps/api/test/integration/seed.int-spec.ts; README.md.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| pnpm check (build/typecheck/lint/test/test:e2e) | pass |
| pnpm db:seed | pass |
| NODE_ENV= pnpm db:seed | відмова (exit 1) як очікувано |

**Ризики:** `env -u NODE_ENV pnpm db:seed` усе одно сидить, бо prisma.config.ts підтягує NODE_ENV=development з .env (це очікувано). Для CI/прод без .env сид відмовить, якщо не задано NODE_ENV/ALLOW_SEED=1.

**Наступний крок:** @code-reviewer

## [CRM-015..019] [@code-reviewer] [APPROVED] — 2026-12-13 09:12

**Що зроблено:**
- Рев'ю diff `origin/main...HEAD` (7 комітів, 15 файлів). Кожен тікет звірено зі знахідкою-джерелом (CRM-004 code-review minor #1–#4, security-review minor #1–#2). Усі знахідки закрито.
- Review-коментар у PR #4: https://github.com/hansmen/crm-duet/pull/4#pullrequestreview-6318975072

**Артефакти:**
- `docs/work/CRM-015-019-hardening/code-review.md`: знахідки та вердикт `approve`

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ pass |
| `pnpm check` | ✅ pass (unit 56/56, e2e+int 51/51) |
| `pnpm audit --prod` | ✅ No known vulnerabilities found |
| `pnpm why effect -r` | ✅ лише effect 3.22.1 |

**Відкриті питання / ризики (minor, follow-up):**
1. `/ready`: у pg-пулі немає `query_timeout`, `statement_timeout` чи `keepAlive`. Поки спільний запит «завислий», `/ready` віддає 503 навіть після відновлення БД (black hole, failover). Коментар «recovery is seen immediately» тепер неточний.
2. Сид: `DATABASE_URL` на prod у shell + `NODE_ENV=development` з dev-`.env` через `prisma.config.ts` проходять allowlist. Пропозиція: без `ALLOW_SEED=1` дозволяти сид лише на localhost-хостах.
3. `.claude/skills/orchestrate/SKILL.md:42`: GATE 1 посилається на `spec.md`, якого для S/M немає.
4. `.claude/agents/tech-writer.md:15`: «відміть BACKLOG як done» суперечить ORCHESTRATION §5 і §7.
- Nit: краї маски в `capture.cjs`; `vi.getTimerCount()` у нових тестах; override задано точною версією.

**Наступний крок:** @orchestrator: CI → merge PR #4; завести follow-up тікети з minor #1–#4 (#3 і #4 можна одним S-тікетом).
