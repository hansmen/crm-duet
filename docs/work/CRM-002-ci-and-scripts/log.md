# CRM-002 / CRM-003 / CRM-010 / CRM-011 — Log

## [CRM-002..011] [@devops-engineer] [DONE] — 2026-12-12 22:06

Тікети: [CRM-002] [CRM-003] [CRM-010] [CRM-011], гілка `feature/CRM-002-ci-autopilot` (не запушено).

**Що зроблено:**
- [CRM-011] `engines.node: ">=22.12"` у кореневому та `apps/api/package.json`; `packageManager: "pnpm@10.28.0"` у кореневому (версія = `pnpm -v`, lockfile v9.0 сумісний).
- [CRM-002] Кореневі скрипти: `setup` (`node scripts/ensure-env.mjs && pnpm install --frozen-lockfile`), `check` (build → typecheck → lint → test → test:e2e через `&&`, fail-fast), `infra:up` (`docker compose up -d postgres redis mailpit`), `infra:down` (`docker compose down`, без `-v`). Новий `scripts/ensure-env.mjs` копіює `.env.example` → `.env` лише якщо `.env` немає.
- ⚠️ `pnpm setup` — вбудована команда pnpm (налаштовує PATH), вона має пріоритет над скриптом. Тому скрипт запускається як **`pnpm run setup`**; так і в README, і в `setup.cmd`.
- [CRM-010] `scripts/setup.cmd` більше не робить `pnpm add`: тонка обгортка `pnpm run setup` + `pnpm infra:up` + `docker compose ps`, лог у `.tmp\setup.log`, ненульовий exit при помилці. `scripts/check.cmd` — обгортка над `pnpm check` (раніше не зупинявся на помилках і завжди казав "finished").
- [CRM-003] `.github/workflows/ci.yml`: тригери `pull_request` + `push` у `main`; `concurrency` (cancel-in-progress за PR/ref); `permissions: contents: read`; `timeout-minutes: 15`; `actions/checkout@v4`, `pnpm/action-setup@v4` (версія з `packageManager`), `actions/setup-node@v4` (Node 24, `cache: pnpm`); кроки install --frozen-lockfile → build → typecheck → lint → test → test:e2e. Job-level env лише з тестовими значеннями (NODE_ENV=test, CORS_ORIGIN, DATABASE_URL, JWT_*_SECRET ≥32 символів). Postgres service не додано — TODO-коментар з посиланням на CRM-004.
- e2e і env: `ConfigModule.forRoot({ envFilePath: ['.env','../../.env'], validate })` — відсутній файл ігнорується, змінні з `process.env` підхоплюються (і мають пріоритет над файлом). Підтверджено імітацією CI нижче.
- README: Requirements (Node 22.12+, pnpm з `packageManager`), розділ Quick start (setup/infra:up/dev/check/infra:down для bash і PowerShell), розділ Continuous integration.

**Артефакти:**
- `package.json`, `apps/api/package.json` — engines, packageManager, нові скрипти
- `scripts/ensure-env.mjs` — крос-платформне створення .env
- `scripts/setup.cmd`, `scripts/check.cmd` — Windows-обгортки
- `.github/workflows/ci.yml` — CI
- `README.md` — документація

**Коміти:**
- `03f7dda` build: pin node engines and packageManager [CRM-011]
- `b417160` build: add cross-platform setup/check scripts [CRM-002][CRM-010]
- `af02fab` ci: add GitHub Actions workflow [CRM-003]
- `8f94d47` docs: document setup/check/infra scripts, requirements and CI [CRM-002][CRM-003][CRM-011]

**Перевірки:** (локально Node v22.23.5, pnpm 10.28.0)
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` (після engines/packageManager) | ✅ pass |
| `pnpm check` (build, typecheck, lint, test 4/4, test:e2e 3/3) | ✅ pass, exit 0 |
| fail-fast ланцюжка `&&` | ✅ перевірено (наступні кроки не виконуються після помилки) |
| `pnpm run setup` (.env є) | ✅ pass, .env не змінено |
| `node scripts/ensure-env.mjs` (.env немає) | ✅ створено, ідентичний .env.example |
| YAML `ci.yml` (`python3 yaml.safe_load`) | ✅ валідний, 9 кроків у правильному порядку |
| Імітація CI: `.env` прибрано, `pnpm test:e2e` з env як у workflow | ✅ 3/3 pass; `.env` повернуто |
| Негатив: без `.env` і без env | ✅ очікувано падає (`Invalid environment configuration: DATABASE_URL`) |
| `docker compose config --services` | ✅ pass |
| `pnpm infra:up` / `pnpm infra:down` | ⏭ not run — у середовищі немає Docker-демона |
| `scripts/*.cmd` | ⏭ not run — немає Windows |
| Реальний запуск GitHub Actions | ⏭ not run — гілку не пушено (запуститься на PR) |

**Відкриті питання / ризики:**
- Локально Node 22, а CI — Node 24: розбіжність можлива, але обидві версії задовольняють `>=22.12`.
- `pnpm install` показує "Ignored build scripts: @scarf/scarf, esbuild" (pnpm 10 approve-builds) — не ламає install/build, існувало й раніше; за потреби — окремий тікет (`onlyBuiltDependencies`).
- `.env.example` коментар до `TEST_DATABASE_URL` каже, що БД "created automatically by scripts/check.cmd" — це неправда і раніше; варто виправити разом із CRM-004 (Postgres у CI).
- `.cmd`-файли з LF-закінченнями (як і раніше); для простих batch-скриптів це працює, але `.gitattributes` з `*.cmd eol=crlf` був би надійнішим.
- Вкладені `if errorlevel` всередині блоку `( ... ) > log` у `setup.cmd` не перевірено на Windows.

**Наступний крок:** @code-reviewer — рев'ю комітів 03f7dda..8f94d47 (скрипти, ci.yml, README); після approve оркестратор пушить і перевіряє перший реальний прогін CI.
