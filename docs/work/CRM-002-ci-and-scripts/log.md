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

## [CRM-002..012] [@code-reviewer] [CHANGES-REQUESTED] — 2026-12-12 22:09

Тікети: [CRM-002] [CRM-003] [CRM-010] [CRM-011] [CRM-012], PR #2, diff `2f924cb...8ca5bb5`.

**Що зроблено:**
- Рев'ю `ci.yml` (тригери, concurrency, permissions, порядок кроків, pnpm з `packageManager`, cache після pnpm, тестові env, timeout), кореневих скриптів setup/check/infra:*, `scripts/ensure-env.mjs`, `scripts/*.cmd`, engines/packageManager/README/lockfile, процесних документів CRM-012.
- Висновок опубліковано в PR #2 як review-коментар: https://github.com/hansmen/crm-duet/pull/2#pullrequestreview-6315817861
- Знахідки: 1 major, 4 minor, 4 nit, 0 blocker.
  - **major #1**: умови auto-merge (ORCHESTRATION §7 п.7, GATE 4 у orchestrate) — лише «0 blocker»; треба вимагати останній статус рев'юерів `[APPROVED]` і закриті/відкладені в BACKLOG major (як у DoD §4).
  - minor #2: ORCHESTRATION.md:71 — «питання про commit/push/PR» суперечить §7.
  - minor #3: orchestrate SKILL — `[DONE] → next: user` до merge; гілка без «від свіжого main».
  - minor #4: setup.cmd — `exit /b 1` у блоці з редиректом не дає вивести «Setup FAILED».
  - minor #5: actions @v4 (Node 20 runtime), є v7/v7/v6.

**Артефакти:**
- `docs/work/CRM-002-ci-and-scripts/code-review.md` — повне рев'ю

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ pass |
| `pnpm check` (build, typecheck, lint, test 4/4, test:e2e 3/3) | ✅ pass |
| Імітація CI (чиста копія без `.env`, env з ci.yml, `CI=true`) | ✅ pass |
| `ensure-env.mjs` (створення / не перезапис, чужий cwd) | ✅ pass |
| `scripts/*.cmd` | ⏭ not run — немає Windows |
| `pnpm infra:up/down` | ⏭ not run — немає Docker-демона |
| Реальний GitHub Actions | ⏭ не перевірявся — дивитись check-runs PR #2 |

**Відкриті питання / ризики:**
- `.cmd`-скрипти не перевірені на Windows; LF-закінчення.
- Перший реальний прогін CI ще треба підтвердити.

**Наступний крок:** @orchestrator — виправити major #1 (і бажано minor #2–#3) у процесних документах CRM-012; minor #4 (setup.cmd) передати @devops-engineer; #5–#9 — у цьому PR або новими тікетами. Після правок — повторне рев'ю лише змінених файлів.

## [CRM-002] [@devops-engineer] [DONE] — 2026-12-12 22:11

Тікети: [CRM-002] [CRM-003] [CRM-010], доопрацювання за code review PR #2 (ітерація 1 з 3). Коміт `9e33f31`.

**Що зроблено:**
- minor #4: `scripts/setup.cmd` — усередині блоку `( … ) > .tmp\setup.log` замість `exit /b 1` тепер `if errorlevel 1 goto :failed`; мітка `:failed` поза блоком друкує «Setup FAILED. Log: .tmp\setup.log» у консоль і робить `exit /b 1`. Успіх — явний `exit /b 0` перед міткою. Зовнішню перевірку `if errorlevel 1` після блоку прибрано, тож невдалий інформаційний `docker compose ps` більше не дає «FAILED». `if errorlevel` (а не `%errorlevel%`) обчислюється під час виконання, тож у блоці працює коректно. `check.cmd` блоку з редиректом не має — змін не потребував.
- minor #5: `ci.yml` — `actions/checkout@v4→v7`, `actions/setup-node@v4→v7`, `pnpm/action-setup@v4→v6` (найновіші мажорні за `git ls-remote --tags`: checkout v7.0.1, setup-node v7.2.0, action-setup v6.1.1). За `action.yml` відповідних тегів (raw.githubusercontent.com): усі на `using: node24`; `setup-node@v7` досі має `node-version` і `cache` (npm/yarn/pnpm); нове `package-manager-cache` автокешує лише npm, тому `cache: pnpm` лишено явно (додано коментар). `pnpm/action-setup@v6`: `version` опційний, якщо pnpm задано в `packageManager`; README: «supports pnpm v12 and earlier» — наш `pnpm@10.28.0` підтримується (обмеження v11+ стосується лише `pnpm/setup`).
- nit #6: `cancel-in-progress: ${{ github.event_name == 'pull_request' }}` — прогони на `main` не скасовуються.
- nit #7: `.gitattributes` (`* text=auto`, `*.cmd text eol=crlf`); `git add --renormalize scripts/*.cmd`. В індексі LF (як і має бути з `text`), у робочому дереві — CRLF (`git ls-files --eol`: `i/lf w/crlf attr/text eol=crlf`). Інших файлів, що змінились би від `text=auto`, немає (усі в індексі `i/lf`).
- nit #8: `.env.example` — коментар до `TEST_DATABASE_URL`: БД автоматично не створюється, з'явиться в CRM-004.

**Артефакти:**
- `scripts/setup.cmd` — goto :failed поза блоком
- `.github/workflows/ci.yml` — нові версії actions, concurrency
- `.gitattributes` — новий файл, eol для .cmd
- `.env.example` — виправлений коментар

**Перевірки:** (Node v22.23.5, pnpm 10.28.0)
| Команда | Результат |
| --- | --- |
| `python3 yaml.safe_load(ci.yml)` | ✅ валідний; concurrency і 9 кроків у правильному порядку |
| `pnpm check` (build, typecheck, lint, test 4/4, test:e2e 3/3) | ✅ pass, exit 0 |
| `git ls-files --eol scripts/` | ✅ `w/crlf` для *.cmd |
| `action.yml` тегів checkout@v7 / setup-node@v7 / action-setup@v6 | ✅ параметри підтримуються (через raw.githubusercontent.com; `gh api` до цих репо в сесії недоступний — 403) |
| `scripts/setup.cmd` на Windows | ⏭ not run — немає Windows (перевірено лише аналізом синтаксису) |
| Реальний прогін GitHub Actions з новими версіями | ⏭ not run — коміт не пушено (за завданням) |

**Відкриті питання / ризики:**
- `setup.cmd` не перевірено на реальному cmd.exe; `goto` з блоку з редиректом — документована поведінка (редирект знімається при виході з блоку), але варто прогнати вручну на Windows.
- Нові мажорні версії actions перевіряться лише першим прогоном CI після пушу.

**Наступний крок:** @code-reviewer — повторне рев'ю коміту `9e33f31` (scripts/setup.cmd, ci.yml, .gitattributes, .env.example); після approve оркестратор пушить і дивиться прогін CI.

## [CRM-002] [@code-reviewer] [APPROVED] — 2026-12-12 22:13

**Що зроблено:**
- Повторне рев'ю PR #2, ітерація 1: diff `8ca5bb5..1240494` (коміти `7a84f7e`, `9e33f31`, `1240494`).
- Усі 9 знахідок першого рев'ю виправлено: major #1 (умови auto-merge узгоджено між ORCHESTRATION §4/§3/§7 і orchestrate/SKILL.md), minor #2–#5, nit #6–#9.
- Перевірено, що виправлення не внесли нових проблем: теги checkout@v7, setup-node@v7, pnpm/action-setup@v6 існують (node24, потрібні inputs є); логіка `goto :failed` у `setup.cmd` коректна; `.gitattributes` дає CRLF для `*.cmd` без ренормалізації інших файлів.
- Нові знахідки: лише nit #10 (Крок 0 п.1 скілу orchestrate без умови про залежності) і nit #11 (CRM-002/003/010/011 у BACKLOG `in-progress` замість `review`).
- Опубліковано review-коментар у PR #2: https://github.com/hansmen/crm-duet/pull/2#pullrequestreview-6315845149

**Артефакти:**
- `docs/work/CRM-002-ci-and-scripts/code-review.md` — розділ «Re-review (ітерація 1)»: таблиця статусів, нові nit, вердикт approve

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm check` (build, typecheck, lint, test 4/4, test:e2e 3/3) | ✅ pass, exit 0 |
| `git ls-remote --tags` + `action.yml` нових версій actions | ✅ pass |
| GitHub check-runs на `1240494` | ✅ success |
| `scripts/setup.cmd` на Windows | ⏭ not run — немає Windows (аналіз коду) |

**Відкриті питання / ризики:**
- `setup.cmd` не перевірено на реальному Windows.
- nit #10, #11 — не блокують, можна закрити наступним тікетом / разом з оновленням BACKLOG після `[MERGED]`.

**Наступний крок:** @orchestrator — перевірити умови auto-merge §7 п.7 (CI зелений, усі рев'юери [APPROVED], mergeable_state clean) і злити PR #2
