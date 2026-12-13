## [CRM-020] [CRM-021] [@backend-developer] [DONE] — 2026-12-13

Джерело: docs/work/CRM-015-019-hardening/code-review.md, minor #1 і #2. Маршрут S (виконавець → code-reviewer). Не комічено.

### CRM-020
- prisma.service.ts: експортовано константу POOL_OPTIONS (константи, не env: це запобіжники, а не конфіг деплою): connectionTimeoutMillis 5s, statement_timeout 10s, query_timeout 15s (> statement), keepAlive true, keepAliveInitialDelayMillis 10s.
- readiness.service.ts: READINESS_MAX_INFLIGHT_MS = 3 x READINESS_TIMEOUT_MS (6s); in-flight запит старший за це відкидається, наступний /ready стартує новий. Коментар уточнено.
- Тести (спершу red): prisma.service.spec.ts (опції пулу), readiness.service.spec.ts (спільний до порогу, новий після порога, таймери = 0).

### CRM-021
- seed-data.ts assertSeedAllowed: без ALLOW_SEED=1 потрібні NODE_ENV development|test І хост DATABASE_URL localhost/127.0.0.1/::1 (регістронезалежно, через new URL; відсутній/непарсований URL = відмова). Повідомлення не містить рядка підключення. README (таблиця команд) оновлено.
- Тести: test/unit/seed-guard.spec.ts (локальні хости, віддалені/postgres/localhost.evil.com/userinfo-обхід/сміття/undefined, ALLOW_SEED override, відсутність витоку).

### Перевірки (з кореня worktree)
build, typecheck, lint, test (70), test:e2e (51) — усі зелені.

### Ризики / нотатки
- Docker-хост "postgres" більше не дозволений без ALLOW_SEED=1 (свідомо; за пропозицією review можна додати).
- query_timeout/statement_timeout діють на всі запити пулу; довгих запитів у проєкті поки немає.

→ next: @code-reviewer
