# CRM-015…019 — Code review (S-пакет, PR #4)

Гілка `fix/CRM-015-019-hardening`, diff `origin/main...HEAD` (7 комітів, 15 файлів, +231/−25).
Джерело знахідок: `docs/work/CRM-004-prisma/code-review.md` (minor #1–#4) і `security-review.md` (minor #1–#2).

## Що добре

- **CRM-015** — дедуплікація зроблена мінімально й правильно:
  - `probe()` обгортає `$queryRaw` в `async`-IIFE: lazy `PrismaPromise` гарантовано стартує, а синхронний throw стає rejection.
  - Скидання через `.finally()` з перевіркою `this.inFlight === current` захищає від гонки, коли новий проміс уже записано.
  - Кожен `check()` має власний таймер, тож `clearTimeout` у `finally` не дає таймерам витікати.
  - Rejection спільного промісу після таймауту обробляється через підписку `Promise.race`, тому unhandled rejection немає.
  - 5 нових тестів на fake timers покривають ключові сценарії: паралельні виклики, повтор після успіху та після помилки, відсутність множення під час «зависання», власний таймаут у «пізнього» виклику. Тест на 1500/500 мс особливо вдалий.
- **CRM-019** — дослівно реалізовано рекомендацію (а) з security review:
  - allowlist `development|test` + строге `ALLOW_SEED === '1'` (`'true'`, `'0'` і `''` ігноруються, на це є тести);
  - регістр має значення (`Development` відмовляє);
  - повідомлення без URL перевіряє і unit-тест, і інтеграційний тест через реальний `tsx prisma/seed.ts` з невстановленим `NODE_ENV`, який підтверджує, що БД лишилась порожньою.
- **CRM-017**:
  - `mask()` застосовано до всіх текстових точок виводу: title, cmd, status, body, label. `spec.ticket` і Swagger-скріншот секретів не містять.
  - Окрема перевага: раніше `e.message` з `execSync` у тілі картки міг містити незамаскований `PGPASSWORD=…` з команди. Тепер це закрито.
  - Регулярку перевірив на краях: порожній user, `:` у паролі, `redis://`, URL у query-рядку. Звичайні `http://host/path` не зачіпаються.
  - SKILL.md пояснює, звідки береться `playwright`, і чому його свідомо немає в `package.json`.
- **CRM-018** — `overrides` у `pnpm-workspace.yaml` для pnpm 10.28 правильне місце. Перевірив:
  - lockfile містить `overrides: effect: 3.22.1`;
  - `pnpm install --frozen-lockfile` проходить;
  - `pnpm why effect` показує тільки `@prisma/config → effect 3.22.1`;
  - `pnpm audit --prod` пише `No known vulnerabilities found`.
  - Коментар із GHSA та умовою, коли override прибрати, на місці.
- **CRM-016**:
  - Правило «розмір визначає склад етапів, тип — порядок і виконавця» з прикладом bugfix S/M закриває minor #2.
  - DoR для S/M/L і власник BACKLOG (§5 і orchestrate «Завершення» п.1) узгоджені з §2 і §7 (`review` → `done` після `[MERGED]`).

## Знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| 1 | minor | `apps/api/src/health/readiness.service.ts:13`, `:23-31`; `apps/api/src/prisma/prisma.service.ts:15-19` | Поки спільний запит не завершився, кожен `/ready` повертає 503. У pg-пулі немає `query_timeout`/`statement_timeout`/`keepAlive`. Якщо з'єднання вже встановлене, а сокет «завис» (мережевий black hole, failover на інший хост), запит може не завершуватись хвилинами (TCP retransmit, `tcp_retries2`). Весь цей час `/ready` = 503, навіть коли нова БД уже доступна. Тому твердження в коментарі «recovery is seen immediately» тепер неточне. Схожий ризик був і до PR (застаріле idle-з'єднання з пулу), тож це не регресія-блокер. | Follow-up: обмежити тривалість запиту в `PrismaPg` (`query_timeout` або `statement_timeout`, наприклад 5 с, та/або `keepAlive: true`) або скидати `inFlight` після максимального віку (наприклад, `N × READINESS_TIMEOUT_MS`). Уточнити коментар. |
| 2 | minor | `apps/api/prisma/seed-data.ts:49-57`; `apps/api/prisma.config.ts:5-7`; `.env.example:10` | Залишковий ризик зі сценарію security review. Оператор на dev-машині має в shell `DATABASE_URL` на prod і запускає `pnpm db:seed`. Тоді `prisma.config.ts` підтягує з dev-`.env` `NODE_ENV=development`, бо змінну з shell `loadEnvFile` не перезаписує, і allowlist пропускає сид у prod. Виконавець це помітив у log.md, але оцінив як «очікувано». | Не блокує: зараз немає логіну, а вимогу до CRM-005 щодо `passwordHash = null` уже записано. Follow-up на вибір: додатково дозволяти сид без `ALLOW_SEED=1` лише для хостів `localhost`/`127.0.0.1`/`postgres` з `DATABASE_URL` або відмовляти, якщо `DATABASE_URL` прийшов із shell, а `NODE_ENV` — з `.env`. |
| 3 | minor | `.claude/skills/orchestrate/SKILL.md:42` | GATE 1 досі сформульований як «прочитай `spec.md`, пройдися чеклістом §4». Для S/M `spec.md` немає, а новий §4 DoR це вже розрізняє. Частина minor #3 з CRM-004 лишилась. | «GATE 1 (DoR): чекліст §4 відповідно до розміру (L — `spec.md`; M — Brief/AC у `design.md`; S — AC у `log.md`)». |
| 4 | minor | `.claude/agents/tech-writer.md:15` | «Відміть задачу в `BACKLOG.md` як `done`» суперечить новому §5 (BACKLOG веде `@orchestrator`) і §7 (`done` лише після `[MERGED]`). Tech-writer працює до злиття, тож може поставити `done` передчасно. | Замінити на «статус у BACKLOG не змінюєш — його веде оркестратор» або «познач `review`». |
| 5 | nit | `.claude/skills/evidence/capture.cjs:15-16` | Маска не покриває (а) `PGPASSWORD='my secret'` з пробілом у лапках (видно `secret'`), (б) неекранований `@` у паролі URL (`u:p@ss@h` → `u:***@ss@h`), (в) key-value DSN `password=…` (`psql "host=h password=x"`). Усе це рідкісні кейси в evidence-спеках. | За бажання: `/PGPASSWORD=(?:'[^']*'\|"[^"]*"\|\S+)/`, жадібний пароль до останнього `@` перед хостом, `/\bpassword=\S+/gi`. |
| 6 | nit | `apps/api/src/health/readiness.service.spec.ts:100-118` | Нові тести на таймаут при спільному запиті не перевіряють, що таймери прибрано (`vi.getTimerCount() === 0`), як це робить тест «clears the timer». | Додати один `expect(vi.getTimerCount()).toBe(0)` у кінці тесту «times out … does not multiply». |
| 7 | nit | `pnpm-workspace.yaml:10` | Override закріплено точною версією `3.22.1`, а рекомендовано було `^3.22.1`. Точна версія детермінована, тож це прийнятно, але патчі 3.x не підтягуватимуться самі. | Лишити як є (коментар про зняття override є) або `^3.22.1`. |

Перевірено й зауважень немає:
- ESM-імпорти з `.js`;
- `vi.fn()`, без `.only`/`.skip`/`console.log`;
- нових env-змінних у `env.schema.ts` немає: `ALLOW_SEED` читає лише сид-скрипт, документовано в README;
- нових залежностей немає;
- зміни BACKLOG (CRM-004/013/014 → `done` після злиття PR #3, CRM-015…019 → `in-progress`) узгоджені з STATUS.md.

## Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ pass |
| `pnpm check` (build, typecheck, lint, test, test:e2e) | ✅ pass — unit 56/56 (6 файлів), e2e+integration 51/51 (5 файлів, з `seed.int-spec.ts`) |
| `pnpm audit --prod` | ✅ No known vulnerabilities found |
| `pnpm why effect -r` | ✅ лише `@prisma/config 7.10.1 → effect 3.22.1` |
| перевірка `mask()` на 10 рядках (node) | ✅ основні кейси замасковано; краї — у nit #5 |

## Вердикт: approve

Blocker і major немає. Кожен тікет закриває свою знахідку-джерело. Minor #1–#4 пропоную оформити follow-up тікетами (#3–#4 можна закрити одним S-тікетом процесу).
