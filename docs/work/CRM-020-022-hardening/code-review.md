# CRM-020…022 — Code review (S-пакет, PR #5)

Гілка `feature/CRM-020-022-hardening`, diff `origin/main...HEAD` (1 коміт `c277a3d`, 13 файлів, +179/−25).
Джерело знахідок: `docs/work/CRM-015-019-hardening/code-review.md` (minor #1–#4, nit #5, nit #6).

## Трасування зауважень PR #4

| Зауваження PR #4 | Тікет | Стан |
| --- | --- | --- |
| minor #1 — завислий in-flight тримає `/ready` = 503; немає таймаутів пулу | CRM-020 | ✅ закрито (`POOL_OPTIONS` + `READINESS_MAX_INFLIGHT_MS`, коментар уточнено) |
| minor #2 — `NODE_ENV` з `.env` пропускає сид у віддалену БД із shell `DATABASE_URL` | CRM-021 | ⚠️ закрито частково — обхід через `?host=` у query-рядку (major #1) |
| minor #3 — GATE 1 для S/M | CRM-022 | ✅ закрито (`orchestrate/SKILL.md`) |
| minor #4 — tech-writer ставить `done` | CRM-022 | ✅ закрито (`tech-writer.md` і `project-status/SKILL.md` узгоджено) |
| nit #5 — маска `capture.cjs` | CRM-022 | ✅ закрито всі три кейси; невелика регресія over-masking (nit #2) |
| nit #6 — `vi.getTimerCount()` | CRM-020 | ✅ у новому тесті max-age |

## Що добре

- **CRM-020, пул**:
  - `POOL_OPTIONS` винесено в константу, на неї є тест через `vi.mock` з `importOriginal` і підкласом `PrismaPg`. Тест перевіряє реальні аргументи конструктора, а не копію констант. Інваріант `query_timeout > statement_timeout` зафіксовано окремо.
  - Таймаути діють лише на runtime-клієнт (`PrismaService` і `createTestPrisma`). `prisma/seed.ts` створює власний `PrismaPg` без них, міграції йдуть через schema engine CLI, тож довгі `migrate`/`seed` не обірвуться.
  - Перевірив `@prisma/adapter-pg`: поза транзакцією запити йдуть через `pool.query`, тому на `query_timeout` pg-pool робить `release(err)` і знищує завислий клієнт, а не повертає його в пул. Механізм справді лікує «black hole».
- **CRM-020, readiness**:
  - Max-age (6 с = 3 × 2 с) зроблено мінімально.
  - Гонки немає: старий проміс скидає `inFlight` лише при `this.inFlight === current`, тож новий запит він не затирає. Rejection старого промісу вже підписаний через `Promise.race` колишніх викликачів, unhandled rejection немає.
  - Кількість одночасно «покинутих» запитів обмежена `query_timeout` (15 с / 6 с ≈ ≤3 з'єднання з 10 у пулі).
  - Тест «just before / past the max age» точно перевіряє межу (`-1` мс) і прибирання таймерів.
- **CRM-021**:
  - `new URL().hostname` замість regex, із регістронезалежністю.
  - IPv6 перевірено: WHATWG URL повертає `[::1]` разом з дужками, і `LOCAL_HOSTS` містить саме `'[::1]'`. Форма `[0:0:0:0:0:0:0:1]` нормалізується до `[::1]`.
  - Тести покривають `localhost.evil.com`, userinfo-обхід `localhost:secret@evil.com`, сміття та `undefined`.
  - Окреме повідомлення без витоку хоста з тестом. README оновлено. CI (`localhost`) і `.env.example` (`localhost`) сумісні.
- **CRM-022** — формулювання GATE 1 за розміром S/M/L чітке. BACKLOG-власність узгоджено у двох місцях (агент і скіл).

## Знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| 1 | major | `apps/api/prisma/seed-data.ts:46-53` (`isLocalDatabase`) | **Обхід guard через query-параметр `host`.** `pg-connection-string`, який використовує `PrismaPg` у `seed.ts`, бере `?host=` з query-рядка і **перезаписує** ним хост з authority. Перевірено: `parse('postgresql://u:p@localhost:5432/db?host=db.prod.example.com').host === 'db.prod.example.com'`, а `new URL(...).hostname === 'localhost'` → guard пропускає. Це не екзотика: стандартний формат Cloud SQL / unix-socket у Prisma й pg — `postgresql://user:pass@localhost/db?host=/cloudsql/proj:region:inst`. Отже, прод-URL такого вигляду з `NODE_ENV=development` з `.env` проходить. Саме цей сценарій закриває CRM-021. Наслідки зараз невеликі (логіну немає), але AC тікета для поширеної форми URL не виконано, а виправлення займає 2 рядки. | Вважати URL локальним лише тоді, коли в `searchParams` немає `host` і `hostaddr`. Або парсити тим самим `pg-connection-string` (`parse(url).host`) і додатково відмовляти при `hostaddr`. Додати тест-кейси `...@localhost/db?host=db.prod.example.com`, `...@localhost/db?host=/cloudsql/x` і `...@localhost/db?hostaddr=10.0.0.5`. |
| 2 | nit | `.claude/skills/evidence/capture.cjs:18` | Жадібний `[^\s\/]*@` маскує зайве, якщо в тому ж токені після URL без пароля є `@`, а `/` перед ним немає: `curl http://localhost:3000?e=a@b` → `http://localhost:***@b`; компактний JSON (не-JSON тіло або `-d` у cmd) `"http://localhost:3000","email":"a@b.c"` → `http://localhost:***@acme...`. Витоку немає, але evidence викривлюється. JSON-тіла форматуються з відступами (`JSON.stringify(…, null, 2)`), тож це рідко. | Виключити з класу пароля роздільники, яких не буває в неекранованому URL-паролі: `[^\s\/?#"'<>,]*@`. |
| 3 | nit | `apps/api/src/health/readiness.service.ts:34,41` | Вік рахується через `Date.now()`, а це не монотонний час. Якщо годинник стрибне назад (NTP), запит не протухне, доки його не обірве `query_timeout` (15 с). | `performance.now()`. Vitest fake timers його теж підміняють. |
| 4 | nit | `docs/work/CRM-020-022-hardening/log.md:1`; `docs/team/BACKLOG.md:23-25` | `log.md` не має заголовка `# CRM-… — Log` і хендоф-блоку `@tech-writer` по CRM-022 (є лише рядки в STATUS.md). У BACKLOG CRM-020…022 досі `todo`, хоча за §7 це відповідальність оркестратора. | Дописати блок CRM-022 у `log.md`. Оркестратору — перевести тікети в `review`. |

Ризик для відома (не знахідка, поза скоупом): усередині інтерактивних транзакцій `@prisma/adapter-pg` робить `release()` без помилки (index.js:715/720). Якщо `query_timeout` спрацює посеред транзакції, клієнт із завислим сокетом може повернутися в пул. Транзакцій у проєкті ще немає, тож варто перевірити, коли з'являться (CRM-005+).

Перевірено й зауважень немає:
- ESM-імпорти з `.js`;
- `vi.fn()`, без `.only`/`.skip`/`console.log`;
- нових env-змінних і залежностей немає (таймаути — свідомо константи);
- архітектурні межі не змінювались.

## Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass |
| `pnpm test` | ✅ 70/70 (6 файлів) |
| `pnpm test:e2e` | ✅ 51/51 (5 файлів) |
| `pg-connection-string` vs `new URL` на `?host=`/`?hostaddr=`/`[::1]` (node) | ❌ `?host=` обходить guard (major #1) |
| `mask()` на 13 рядках (node) | ✅ nit #5 PR #4 закрито; over-masking — nit #2 |

## Вердикт: changes-requested

Blocker немає. Major #1 (обхід seed guard через `?host=`) треба закрити в цьому PR, бо це основна мета CRM-021, а виправлення невелике. Nit #2–#4 — на розсуд виконавця.

---

## Re-review (diff `6bd5733..HEAD`, коміт `623cd7e`)

### Стан зауважень

| # | Рівень | Стан |
| --- | --- | --- |
| 1 | major | ✅ **Закрито.** `isLocalDatabase` відмовляє: (а) за будь-якої схеми, крім `postgresql:`/`postgres:` (`socket:` бере хост зі шляху — `pg-connection-string` рядки 47-48); (б) якщо в `searchParams` є `host` або `hostaddr` (регістронезалежно). Додатково перевірив вектори: `?h%6Fst=evil.com` (`URLSearchParams.keys()` декодує ключ → відмова); `localhost,evil.com` (hostname не в allowlist → відмова); `%6Cocalhost` (WHATWG не декодує → відмова, тобто безпечно); unix-socket `/var/run/...` без схеми (`new URL` падає → відмова). Нешкідливі параметри (`sslmode`, `application_name`) дозволені, на це є тест. 7 нових тест-кейсів. |
| 2 | nit | ✅ Закрито. `http://localhost:3000?e=a@b` і компактний JSON більше не спотворюються. Решта кейсів маскується: неекранований `@`, `%40`, URL у лапках. Див. новий nit R1. |
| 3 | nit | ✅ Закрито: `performance.now()`. Fake timers Vitest його підміняють, тест max-age зелений. |
| 4 | nit | ✅ Частково: заголовок `log.md` додано, BACKLOG CRM-020…022 → `review` (оркестратор). Хендоф-блоку `@tech-writer` по CRM-022 у `log.md` досі немає, є лише рядки в STATUS.md. Не блокує. |

### Нові знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| R1 | nit | `.claude/skills/evidence/capture.cjs:18` | Я запропонував у nit #2 клас `[^\s\/?#"'<>,]`, але він надто вузький. `,` і `'` — sub-delims, які RFC 3986 дозволяє в userinfo без екранування. Тому `postgresql://u:p,w@h/db` тепер **не маскується** (перевірено). Для JSON-кейсу досить `"`. | `[^\s\/?#"<>]*@` (прибрати `,` і `'`). Рідкісний кейс, не блокує. |

### Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass |
| `pnpm test` | ✅ 77/77 (6 файлів) |
| `pnpm test:e2e` | ✅ 51/51 (5 файлів) |
| `pg-connection-string.parse` vs guard на 4 додаткових векторах (node) | ✅ усі відмовлені або безпечні |
| `mask()` на 8 рядках (node) | ✅, крім `,` у паролі (R1) |

### Вердикт (re-review): approve

Blocker і major немає. Major #1 закрито коректно, з тестами. R1 і залишок nit #4 — на розсуд, не блокують злиття.
