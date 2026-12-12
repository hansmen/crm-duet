# CRM-002 / 003 / 010 / 011 / 012 — Code review

PR #2 `feature/CRM-002-ci-autopilot`, diff `origin/main(2f924cb)...HEAD(8ca5bb5)`, 14 файлів, +237/−38.
Рев'юер: @code-reviewer, 2026-12-12.

## Що добре
- `ci.yml`: мінімальні `permissions: contents: read`, `timeout-minutes: 15`, `concurrency` з групою за номером PR / ref; `pull_request` + `push: main` без дублю прогонів для feature-гілок.
- `pnpm/action-setup` без `with.version` — версія береться з `packageManager` (`pnpm@10.28.0`), конфлікту немає; `setup-node` з `cache: pnpm` іде **після** встановлення pnpm — правильний порядок.
- Env у CI — лише тестові значення (≥32 символи для JWT, щоб пройти `env.schema.ts`), коментар пояснює fallback на `process.env`. Postgres service свідомо відкладено з `TODO(CRM-004)` — не тягне непотрібний сервіс.
- Порядок воріт build → typecheck → lint → test → test:e2e з коментарем, чому typecheck/build обов'язкові (урок CRM-001).
- `scripts/ensure-env.mjs`: ESM, `import.meta.dirname` (конвенція проєкту), шляхи від кореня репо, а не від cwd; `.env` ніколи не перезаписується. Перевірено запуском з чужого cwd.
- `infra:down` = `docker compose down` без `-v` — дані не видаляються (узгоджено з §8 ORCHESTRATION).
- `check` через `&&` — fail-fast і працює і в `sh`, і в `cmd` (pnpm script-shell).
- Помічено пастку `pnpm setup` (вбудована команда) → всюди `pnpm run setup`. Дуже добре, що це задокументовано в README.
- `setup.cmd` більше не робить `pnpm add` (CRM-010 закрито), `check.cmd` тепер повертає ненульовий exit і не пише «finished» при падінні.
- `engines.node >=22.12` у root і `apps/api`, README узгоджений з `packageManager`; lockfile v9.0 сумісний з pnpm 10.28.
- Хендоф devops чесний: що не запускалось (Windows, Docker, реальний CI) — позначено `⏭`.

## Знахідки
| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| 1 | major | `docs/team/ORCHESTRATION.md:164` (§7 п.7), `.claude/skills/orchestrate/SKILL.md:43,52` | Умови auto-merge — лише «0 blocker». Не вимагається, щоб останній статус кожного рев'юера був `[APPROVED]`, і немає умови з DoD §4 «`major` закриті або свідомо відкладені в бекло́г». Буквально: рев'ю `[CHANGES-REQUESTED]` з major без blocker → автопілот зливає. Це суперечить §4 і GATE 4 цього ж документа. | У §7 п.7 додати: «останній статус `@code-reviewer` (і `@security-reviewer`, якщо був) — `[APPROVED]`; кожен `major` виправлено або заведено тікетом у BACKLOG (ID у PR)». Те саме — в GATE 4 скілу orchestrate. |
| 2 | minor | `docs/team/ORCHESTRATION.md:71` | Схема потоку фічі (§3) закінчується «підсумок користувачу + питання про commit/push/PR» — суперечить автопілоту §7 і новому §8 (push/PR більше не рішення користувача). | Замінити на «PR → CI → review → auto-merge (§7) → звіт користувачу». |
| 3 | minor | `.claude/skills/orchestrate/SKILL.md:50` (Завершення п.3), `:14` (Крок 0 п.3) | п.3 пише `[DONE] … → next: user` ще до push/PR/merge (п.5) — при автопілоті next не користувач. Крок 0 п.3 створює гілку без «від свіжого `main`» (вимога §7 п.2 і CLAUDE.md). | п.3: `→ next: @orchestrator (PR/merge)`; Крок 0 п.3: «від свіжого `main` (`git fetch && git switch -c … origin/main`)». |
| 4 | minor | `scripts/setup.cmd:14,17,21-24` | `exit /b 1` всередині блоку `( … ) > .tmp\setup.log` завершує весь скрипт одразу, тож зовнішній `if errorlevel 1 (echo Setup FAILED …)` ніколи не виконується — при помилці в консолі порожньо (код виходу правильний). До того ж невдалий інформаційний `docker compose ps` теж дасть «FAILED». | Всередині блоку `if errorlevel 1 goto :failed`, після блоку — мітка `:failed` з `echo Setup FAILED. Log: .tmp\setup.log` і `exit /b 1`; або писати ознаку помилки у змінну. Перевірити на Windows. |
| 5 | minor | `.github/workflows/ci.yml:36,39,41` | `actions/checkout@v4`, `actions/setup-node@v4`, `pnpm/action-setup@v4` працюють на runtime Node 20; уже є `checkout@v7`, `setup-node@v7`, `pnpm/action-setup@v6` (перевірено `git ls-remote --tags`). Скіл `ci-pipeline` вимагає звірити версії з актуальними. На runner'і зараз не зламається, але дасть deprecation-попередження і ризик при вимкненні Node 20 runtime. | Підняти до актуальних major після перегляду changelog (особливо `setup-node` — auto-cache з `packageManager` з v5). Можна окремим тікетом. |
| 6 | nit | `.github/workflows/ci.yml:11` | `cancel-in-progress: true` діє і на `push: main`: дві швидкі злиття поспіль скасують прогін першого merge-коміту, і `main` лишиться без результату CI для нього. | `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. |
| 7 | nit | `scripts/*.cmd` | Файли з LF (`git ls-files --eol`: `i/lf`). Прості batch працюють, але мітки/`goto` (див. #4) з LF у cmd ненадійні. | `.gitattributes`: `*.cmd text eol=crlf`. |
| 8 | nit | `.env.example` (поза diff) | Коментар `TEST_DATABASE_URL` «created automatically by scripts/check.cmd» — неправда (devops уже зазначив). | Виправити в CRM-004 разом з Postgres у CI. |
| 9 | nit | `docs/team/BACKLOG.md:11`, `.claude/agents/backend-developer.md:27` | CRM-012 стоїть `done` ще до злиття PR; рядок у BACKLOG вставлено над CRM-002, а §7 п.1 бере «перший `todo`» за порядком у таблиці, не за колонкою пріоритету. У backend-developer.md «push і PR … вирішує користувач» — застаріле формулювання (тепер оркестратор). | Ставити `done` після `[MERGED]`; у §7 п.1 уточнити «за пріоритетом, потім за порядком»; оновити формулювання в backend-developer.md. |

## Перевірки
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` (Node 22.23.5, pnpm 10.28.0) | ✅ pass |
| `pnpm check` (build, typecheck, lint, test 4/4, test:e2e 3/3) | ✅ pass, exit 0 |
| Імітація CI: чистий `git archive HEAD` без `.env`, `CI=true pnpm install --frozen-lockfile` + `pnpm check` з env з `ci.yml` | ✅ pass (4/4, 3/3) |
| `scripts/ensure-env.mjs` з чужого cwd: створює `.env`, повторно — не перезаписує | ✅ pass |
| `pnpm run setup` у чистій копії | ✅ pass |
| `scripts/*.cmd` | ⏭ not run — немає Windows (аналіз коду) |
| `pnpm infra:up/down` | ⏭ not run — немає Docker-демона |
| Реальний прогін GitHub Actions | ⏭ не перевірявся в межах рев'ю — дивитися check-runs head-коміту PR #2 |

## Вердикт: changes-requested
Код і CI придатні до злиття; блокує лише **#1 (major)** у процесних документах CRM-012 — умови auto-merge мають вимагати `[APPROVED]` від рев'юерів і закриті/відкладені major. #2–#4 бажано виправити в цьому ж PR (дрібні правки), #5–#9 можна відкласти в бекло́г.

## Re-review (ітерація 1)

Diff `8ca5bb5..1240494` (коміти `7a84f7e` @orchestrator — процесні документи CRM-012; `9e33f31` @devops-engineer — `setup.cmd`, `ci.yml`, `.gitattributes`, `.env.example`; `1240494` — логи). Рев'юер: @code-reviewer, 2026-12-12.

### Статуси знахідок
| # | Рівень | Статус | Коментар |
| --- | --- | --- | --- |
| 1 | major | ✅ виправлено | ORCHESTRATION §4 DoD, §3 GATE 4, §7 п.7 і `orchestrate/SKILL.md` GATE 4 тепер узгоджено вимагають: останній вердикт кожного рев'юера `[APPROVED]`, 0 відкритих `blocker`/`major` (відкладення major — лише тікетом у BACKLOG і з підтвердженням рев'юера), повторне рев'ю після виправлень. Суперечностей між §4, §7 і скілом не знайшов. |
| 2 | minor | ✅ виправлено | Кінець схеми §3: `push → PR → зелений CI → auto-merge (§7) → звіт користувачу → наступний тікет`. |
| 3 | minor | ✅ виправлено | Завершення п.3: `→ next: CI/merge`, статус у BACKLOG `review`; Крок 0 п.3: гілка від свіжого `main` (`git fetch … && git checkout -B main origin/main`). |
| 4 | minor | ✅ виправлено | `if errorlevel 1 goto :failed` всередині блоку; `goto` виходить із блоку, перенаправлення в лог знімається, `:failed` друкує повідомлення в консоль і `exit /b 1`; успіх — явний `exit /b 0` до мітки (без «провалювання» в `:failed`). `docker compose ps` більше не впливає на результат. `if errorlevel` (не `%errorlevel%`) — коректно всередині блоку без delayed expansion. ⏭ на Windows не запускалось. |
| 5 | minor | ✅ виправлено | `actions/checkout@v7`, `actions/setup-node@v7`, `pnpm/action-setup@v6` — теги існують (`git ls-remote --tags`), у `action.yml` усіх трьох `runs.using: node24`; `setup-node@v7` має input `cache` (pnpm підтримується), а `package-manager-cache` авто-кешує лише npm — коментар у `ci.yml` правдивий; `pnpm/action-setup@v6` без `version` читає `packageManager`. CI на head `1240494`: `build / typecheck / lint / test / e2e` — success. |
| 6 | nit | ✅ виправлено | `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. |
| 7 | nit | ✅ виправлено | `.gitattributes`: `* text=auto`, `*.cmd text eol=crlf`; `git ls-files --eol`: `scripts/*.cmd` → `i/lf w/crlf`; файлів із CRLF в індексі немає, тож `text=auto` не дає масової ренормалізації. |
| 8 | nit | ✅ виправлено | Коментар `TEST_DATABASE_URL` у `.env.example` тепер чесний (не створюється, до CRM-004). |
| 9 | nit | ✅ виправлено | CRM-012 → `review`, правило «`done` лише після `[MERGED]`» додано в §7 і скіл; §7 п.1 — «найвищий пріоритет = порядок рядків, залежності з «Приміток» мають бути `done`» (у BACKLOG прямо написано «Порядок у таблиці — це пріоритет»; колонка, яку я назвав пріоритетом, — це «Майлстоун», тож моє формулювання в #9 було неточним, а виправлення коректне); `backend-developer.md` оновлено. |

### Нові знахідки
| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| 10 | nit | `.claude/skills/orchestrate/SKILL.md:12` (Крок 0 п.1) | Досі «першу задачу зі статусом `todo`/`ready`» — без умови про `done`-залежності, яку додано в §7 п.1. | Послатися на §7 п.1 або продублювати умову про залежності. Можна наступним тікетом. |
| 11 | nit | `docs/team/BACKLOG.md:12-13,20-21` | CRM-002/003/010/011 мають `in-progress`, хоча PR уже на рев'ю; за новим правилом мали б бути `review`. Косметика. | Оновити разом із `done` після `[MERGED]`. |

### Перевірки
| Команда | Результат |
| --- | --- |
| `pnpm check` (build, typecheck, lint, test 4/4, test:e2e 3/3) | ✅ pass, exit 0 |
| `git ls-remote --tags` + `action.yml` для checkout@v7 / setup-node@v7 / action-setup@v6 | ✅ існують, node24, потрібні inputs є |
| GitHub check-runs на `1240494` | ✅ `build / typecheck / lint / test / e2e` — success |
| `git ls-files --eol` | ✅ `*.cmd` → `w/crlf` |
| `scripts/setup.cmd` на Windows | ⏭ not run — немає Windows (аналіз коду) |

### Вердикт: approve
Усі 9 знахідок виправлено, нових проблем виправлення не внесли; нові #10–#11 — `nit`, не блокують.
