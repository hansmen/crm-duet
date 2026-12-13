# CRM-020…022 — Log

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

## [CRM-020][CRM-021][CRM-022] [@code-reviewer] [CHANGES-REQUESTED] — 2026-12-13 09:24

**Що зроблено:**
- Рев'ю PR #5 (diff origin/main...HEAD, c277a3d) проти зауважень з docs/work/CRM-015-019-hardening/code-review.md.
- Закрито: minor #1 (CRM-020), minor #3, #4 і nit #5 (CRM-022), nit #6. Minor #2 (CRM-021) закрито частково.
- Рев'ю опубліковано: https://github.com/hansmen/crm-duet/pull/5#pullrequestreview-6319016915

**Артефакти:**
- `docs/work/CRM-020-022-hardening/code-review.md` — знахідки та вердикт

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass |
| `pnpm test` | ✅ 70/70 |
| `pnpm test:e2e` | ✅ 51/51 |

**Знахідки:**
- major #1: `seed-data.ts` `isLocalDatabase` — `postgresql://u:p@localhost/db?host=db.prod.example.com` (і Cloud SQL `?host=/cloudsql/...`) проходить guard, бо pg-connection-string перезаписує хост query-параметром `host`. Треба відмовляти при `host`/`hostaddr` у searchParams і додати тести.
- nit #2: `capture.cjs` маскує зайве (`http://localhost:3000?e=a@b`, компактний JSON) — звузити клас символів.
- nit #3: `readiness.service.ts` — `performance.now()` замість `Date.now()`.
- nit #4: `log.md` без хендофу CRM-022 від @tech-writer і без заголовка; BACKLOG CRM-020…022 досі `todo`.

**Відкриті питання / ризики:**
- adapter-pg робить `release()` без помилки в інтерактивних транзакціях: після query_timeout завислий клієнт може повернутися в пул. Перевірити, коли з'являться транзакції.

**Наступний крок:** @backend-developer — виправити major #1 (CRM-021) з тестами, nit за бажанням; далі повторне рев'ю @code-reviewer.

## [CRM-021] [CRM-020] [@backend-developer] [DONE] — 2026-12-13 (виправлення за code-review PR #5)

- major #1: isLocalDatabase відмовляє, якщо в URL є query-параметр host або hostaddr (регістронезалежно), а також якщо схема не postgres/postgresql (socket:// бере хост зі шляху). Тести: ?host=db.prod.example.com, ?host=/cloudsql/..., ?hostaddr=10.0.0.5, ?HOST=..., socket://, postgresql:///db?host=...; нешкідливі query (sslmode, application_name) лишаються дозволеними.
- nit #3: readiness.service.ts — performance.now() замість Date.now() (fake timers vitest його підміняють; тести без змін зелені).
- nit #2: capture.cjs:18 — клас пароля [^\s\/?#"'<>,]*; node --check ок; швидкий тест маски: PGPASSWORD (у т.ч. в лапках), user:pass@, неекранований @ у паролі, password= — маскуються; curl ...?e=a@b і JSON "a@b.c" більше не спотворюються.
- nit #4: додано заголовок файлу. Блок CRM-022 (@tech-writer) і BACKLOG — поза моїм скоупом.
- Перевірки: build, typecheck, lint, test (77), test:e2e (51) — зелені.

→ next: @code-reviewer

## [CRM-020][CRM-021][CRM-022] [@code-reviewer] [APPROVED] — 2026-12-13 09:26 (re-review)

**Що зроблено:**
- Повторне рев'ю diff 6bd5733..HEAD (623cd7e).
- major #1 закрито: guard відмовляє за не-postgres схеми та за `host`/`hostaddr` у query. Додатково перевірено вектори з закодованим ключем, кількома хостами, percent-encoded хостом і unix-socket.
- nit #2 і #3 закрито, nit #4 — частково (немає хендоф-блоку @tech-writer по CRM-022).
- Рев'ю опубліковано: https://github.com/hansmen/crm-duet/pull/5#pullrequestreview-6319025981

**Артефакти:**
- `docs/work/CRM-020-022-hardening/code-review.md` — секція «Re-review»

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass |
| `pnpm test` | ✅ 77/77 |
| `pnpm test:e2e` | ✅ 51/51 |

**Відкриті питання / ризики:**
- nit R1: у `capture.cjs` клас `[^\s\/?#"'<>,]` не маскує пароль з `,` або `'` (дозволені RFC 3986 у userinfo); пропозиція — `[^\s\/?#"<>]`.
- Ризик з першого рев'ю (транзакції adapter-pg + query_timeout) лишається на CRM-005+.

**Наступний крок:** @orchestrator — GATE 4 пройдено, можна зливати PR #5 після зеленого CI (R1 — опційно).
