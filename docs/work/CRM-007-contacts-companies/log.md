# CRM-007 — log

2026-12-14 01:54 | [CRM-007] [@orchestrator] [IN-PROGRESS] Старт після merge PR #9 (M6 закрито). Шаблон: ADR 0004/0005, tenancy.ts, сторож маршрутів.

## [CRM-007] [@product-manager] [DONE] — 2026-12-14 02:15

**Що зроблено:**
- Написано brief першого CRM-зрізу; L розбито: CRM-007 (компанії) + CRM-036 (контакти і зв'язок).
- У BACKLOG додано CRM-036 (контакти), CRM-037 (пайплайни/стадії + угоди), CRM-038 (задачі), CRM-039 (історія активностей) зі статусом todo; рядок CRM-007 уточнено; наступний вільний ID: CRM-040.
- Продуктові дефолти: ролі (member створює/редагує, видаляє й відновлює admin+), soft delete з корзиною `deleted=only` і restore, без hard delete, назва компанії не унікальна, email контакта унікальний серед активних.

**Артефакти:**
- `docs/work/CRM-007-contacts-companies/brief.md`
- `docs/team/BACKLOG.md` (оновлено)

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run (лише документація) |

**Відкриті питання / ризики:**
- Блокуючих питань немає; 4 дефолти в brief §«Питання до користувача». Ризик: патерн soft delete тиражується на всі ресурси.
- Решту рядків PROJECT_STATUS.md (чекліст CRM-007) PM не чіпав: оновлює tech-writer/оркестратор після merge.

**Наступний крок:** @business-analyst — AC для компаній (CRM-007), потім CRM-036.

## [CRM-007] [@business-analyst] [DONE] — 2026-12-14 03:10

**Що зроблено:**
- Написано spec.md лише для компаній (контакти — CRM-036): 7 stories (create, get, PATCH, список/пошук/фільтри/пагінація, soft delete, restore/корзина, ізоляція T1–T10), AC з ID, BR1–BR21, матриця ролей, erDiagram.
- Рішення BA: name 1..200 code points (правила CRM-006: trim, Cc, Cf крім ZWJ/ZWNJ); website лише http(s) ≤2048 без userinfo, зберігається дослівно; industry — вільний текст ≤100, фільтр точний збіг case-insensitive; phone ≤50 без валідації; notes ≤5000 (дозволені \n\r\t); optional очищується лише null, "" → 400; повторний delete і restore активної → 404 (409 немає); q trim, ≤100, % _ \ буквальні, порожній q/industry ігнорується; deleted=exclude|only, інше → 400, member+only → 403 (після 400); sort name/createdAt/updatedAt, order asc/desc, дефолт createdAt desc, хвіст id; відповідь із deletedAt, без workspaceId.

**Артефакти:**
- `docs/work/CRM-007-contacts-companies/spec.md`

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run (лише документація) |

**Відкриті питання / ризики:**
- Блокуючих для користувача немає. Архітектору Q1–Q6: колація/ILIKE, notes у списку (~0.5 МБ при limit=100), 403 vs 404 для deleted=only, спільний Zod-хелпер для Cc/Cf, можливий поділ restore/корзини в окремий PR.
- T5 у цьому зрізі не застосовний (немає зв'язків) — перенесено в CRM-036.

**Наступний крок:** @solution-architect — design.md (ендпойнти, Zod, міграція `companies`, індекси, колація).

## [CRM-007] [@solution-architect] [DONE] — 2026-12-14 02:08

**Що зроблено:**
- design.md: модуль `src/companies`, контракт 6 ендпойнтів (`GET|POST /companies`, `GET|PATCH|DELETE /companies/:companyId`, `POST …/:companyId/restore`, `?deleted=exclude|only`), Zod-схеми, сервіс, модель/міграція `companies`, мапінг AC→тести (U1–U5, E1–E3, I1–I2), план із 11 кроків, ризики R1–R9.
- ADR 0006 (accepted): soft delete = `deleted_at` + явний хелпер `scoped(workspaceId, 'active'|'deleted')` у кожному `where` + умовні одно-операторні записи (`updateManyAndReturn`/`updateMany`, 0 рядків → 404), без Prisma extension/RLS/interactive-транзакцій; сторожі: recording-fake unit, `test/support/soft-delete.ts` (`expectDeletedInvisible`), int-гонки.
- Q1: `name` — `text COLLATE "und-x-icu"` (однаковий порядок dev/CI/prod), `q` — Prisma `contains` + власний `escapeLike` (Prisma НЕ екранує % _ \), `industry` — `citext` + `equals`; хвіст `id` у напрямку сортування. Q2: довідника галузей не треба. Q3: `notes` лишаються в списку. Q4: `common/text.ts` (`plainText`, `queryText`), WorkspaceName через нього. Q5: 403 для member на `deleted=only`. Q6: PR не ділимо.
- Індекси `(workspace_id, created_at|updated_at|name, id)` замість `(workspace_id, deleted_at, …)` з brief: spike показав, що `deleted_at IS NULL` не дає впорядкованого скану.
- Уточнення спеки: для UUID-подібного `companyId` 400 тіла PATCH іде раніше 404 компанії (пайпи до хендлера; узгоджено з шапкою спеки й CRM-032); AC3.10/BR14 читати так.
- Spike-и S1–S9 на scratch-БД `crm_spike_007` (PG 16.15, Prisma 7.10.1), БД і scratch-файли видалено.

**Артефакти:**
- `docs/work/CRM-007-contacts-companies/design.md` — дизайн
- `docs/adr/0006-soft-delete-pattern.md` — ADR soft delete (accepted)

**Перевірки:**
| Команда | Результат |
| --- | --- |
| spike-и S1–S9 (psql, prisma migrate diff, tsx + згенерований клієнт) | ✅ результати в design.md |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run (лише документація, продуктовий код не змінено) |

**Відкриті питання / ризики:**
- R2: наявність ICU-колації `und-x-icu` у `postgres:17-alpine` перевіряється на кроці DB у CI (очікується так).
- R3: citext/ILIKE для кирилиці залежать від ctype БД — e2e з кириличними кейсами.
- R7: відхід від AC3.10/BR14 щодо пріоритету 400/404 — BA/QA враховують.
- Hard delete/purge/retention — рішення користувача, поза скоупом.

**Наступний крок:** @database-engineer — модель `Company` + міграція `add_companies` з ручною `COLLATE "und-x-icu"` (design §3, план крок 1), I2 у `schema.int-spec.ts`, `db:drift`; далі @backend-developer — кроки 2–10.

## [CRM-007] [@database-engineer] [DONE] — 2026-12-14 02:11

**Що зроблено (крок 1 плану, design §3):**
- Модель `Company` + `Workspace.companies`; таблиця `companies`, FK `workspace_id` → `workspaces` ON DELETE CASCADE, `industry` citext, три індекси `(workspace_id, created_at|updated_at|name, id)`.
- Міграція `20261214020904_add_companies`: згенерована через `db:migrate:dev --create-only`, вручну дописано `"name" TEXT COLLATE "und-x-icu" NOT NULL` ДО першого застосування, далі `db:migrate:dev` застосував її на dev-БД `crm` без reset і без втрати даних. Жодних DROP/rename.
- `und-x-icu` доступна (`pg_collation`, provider `i`) на локальному PG16; у CI-образі `postgres:17-alpine` не перевірялась (див. ризики).
- `resetDatabase`: `companies` додано в TRUNCATE.
- I2: `schema.int-spec.ts` (блок companies: колація, ICU-порядок сортування, citext, індекси, FK cascade, AC7.14, дефолти/not-null, resetDatabase), `migrations.int-spec.ts` (список таблиць і FK).

**Артефакти:**
- `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261214020904_add_companies/migration.sql`
- `apps/api/test/support/db.ts`, `apps/api/test/integration/{schema,migrations}.int-spec.ts`

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm db:test:migrate` | ✅ |
| `pnpm db:drift` | ✅ No difference detected |
| `pnpm build` / `typecheck` / `lint` | ✅ |
| `pnpm test` | ✅ 436 passed |
| `pnpm test:e2e` | ✅ 398 passed, 1 todo |

**Відкриті питання / ризики:**
- R2: `und-x-icu` у `postgres:17-alpine` (CI) не перевірено локально (немає Docker); I2-тест колації впаде в CI, якщо ICU там немає — тоді до архітектора. Alpine-образ postgres офіційно збирається з ICU, але підтвердить лише CI.
- Колація не видна `db:drift`; майбутні міграції не повинні її прибирати (коментар у schema.prisma).
- Сид не змінювався (поза скоупом). Гілку не перемикав, не комітив.

**Наступний крок:** @backend-developer — кроки 2–10 плану (common/text, escape-like, soft-delete, схеми, сервіс, контролер, тести).

## [CRM-007] [@backend-developer] [DONE] — 2026-12-14 02:20

**Що зроблено (кроки 2–10 плану; крок 11 — за @tech-writer після merge):**
- `common/text.ts` (`plainText`, `queryText`, `CF_EXCEPT_JOINERS`) + U1; `WorkspaceName = plainText({ max: 100 })`, повідомлення без змін (U5 і e2e воркспейсів зелені без правок).
- `common/escape-like.ts` + U2; `common/soft-delete.ts` (`scoped()`) + тест.
- `companies.schemas.ts` + U3 (Create/Update/List/View, website через `isHttpUrl`).
- `CompaniesService`: лише через `scoped()`; update/restore — `updateManyAndReturn`, delete — `updateMany`, 0 рядків → 404; `deleted=only` для member → 403 до запиту в БД; без транзакцій. U4: recording fake, сторож `scoped`/`deletedAt`, orderBy з хвостом `id` у тому ж напрямку, escapeLike, `data` лише з присутніх ключів.
- `CompaniesController` (6 маршрутів, `@WorkspaceScoped`, `@MinRole('admin')` на delete/restore, `UuidOrNotFoundPipe`, `@Param` перед `@Body`, Swagger на всіх кодах), `CompaniesModule`, `AppModule`. Сторож маршрутів E3 бачить 6 маршрутів без змін.
- Тести: E1 `companies.e2e-spec.ts` (54), E2 `companies-isolation.e2e-spec.ts` (T1–T10, ролі, multi, колишній член; T5 — `it.todo`), I1 `companies-concurrency.int-spec.ts` (гонки ×10/×5, 3 прогони поспіль стабільні), `test/support/soft-delete.ts` (`expectDeletedInvisible`), `snapshotCompanies` у `tenancy.ts`.
- README: розділ «Companies».

**Відхилення (мінімальні):**
1. Формат 400 для порожнього PATCH: фільтр дає `"body: must contain at least one of: …"` (з двокрапкою, як усі поля), а не `body must…` з design §2.3; логіка не змінена, тести фіксують фактичний формат.
2. `expectDeletedInvisible` отримав додатковий параметр `patchBody` (валідне тіло PATCH залежить від ресурсу) і перевіряє `total === items.length`, коли все влазить на одну сторінку.
3. `updatedAt` у тестах — через `>` лише з паузою ≥ 5 мс, інакше `>=` (R5).
4. Крок 11 (скіли `tenant-isolation`/`api-contract`) не виконано: за планом це @tech-writer після merge.

**Перевірки (з кореня):**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ |
| `pnpm typecheck` | ✅ |
| `pnpm lint` | ✅ без зауважень |
| `pnpm test` | ✅ 645 passed (29 файлів) |
| `pnpm test:e2e` | ✅ 472 passed, 2 todo (25 файлів, включно з int-spec) |
| `pnpm db:drift` | ✅ No difference detected |

**Артефакти:** `apps/api/src/common/{text,escape-like,soft-delete}.ts(+spec)`, `apps/api/src/companies/*`, `apps/api/src/workspaces/workspaces.schemas.ts`, `apps/api/src/app.module.ts`, `apps/api/test/{companies,companies-isolation}.e2e-spec.ts`, `apps/api/test/integration/companies-concurrency.int-spec.ts`, `apps/api/test/support/{soft-delete,tenancy}.ts`, `README.md`.

**Відкриті питання / ризики:**
- R2: `und-x-icu` у `postgres:17-alpine` (CI) не перевірено локально — підтвердить лише CI (I2).
- Аудит-grep `prisma.company.` без `scoped`: єдиний виняток — `create` (`workspaceId` у `data`).
- Гілку не перемикав, не комітив, не пушив.

**Наступний крок:** @qa-engineer — перевірити AC → тести (особливо AC3.10/R7 за уточненням design), exploratory; далі security-reviewer + code-reviewer; @tech-writer — крок 11 після merge.

## [CRM-007] [@security-reviewer] [APPROVED] — 2026-12-14 02:23

**Що зроблено:**
- Security review PR #11 (`git diff origin/main...HEAD`, HEAD `2563ef2`): tenant isolation, soft delete за ADR 0006 (усі read/write шляхи, гонки, restore чужого), ролі й порядок 403/404, LIKE-екранування, sort whitelist, website-валідація, plain text, DoS, mass assignment, залежності.
- Перевірено, що recording-fake сторож реально ловить пропущений `scoped()` (нема ключа `deletedAt`/`workspaceId` або виклик `findUnique`/`$queryRaw` → падіння).
- Ручна перевірка `isHttpUrl` на 16 кейсах обходу (node).
- Рев'ю опубліковано: https://github.com/hansmen/crm-duet/pull/11#pullrequestreview-6323917436

**Артефакти:**
- `docs/work/CRM-007-contacts-companies/security-review.md` — чекліст, 6 знахідок, вердикт APPROVED

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm --filter @crm/api exec vitest run src` | ✅ pass (27 files / 601 tests) |
| `pnpm audit --prod` | ✅ No known vulnerabilities |
| `pnpm test:e2e` / сервер | ⏭ not run (за інструкцією: QA використовує crm_test і :3100) |

**Відкриті питання / ризики:**
- minor #1: website приймає `\` в authority (`https://evil.test\@good.test` → host evil.test) і сирі `"<>` у шляху — фішинг/спуфінг у клієнті; рекомендація: відкидати ці символи або зберігати `URL.href`.
- minor #2: нема квоти записів / rate limit на мутації — окремий тікет.
- nit: notes у списку (~2 MB/сторінка), fake-сторож лише для `prisma.company` (для CRM-036 — Proxy по всіх делегатах), CSV-формули при майбутньому експорті, IDN-гомогліфи.

**Наступний крок:** @code-reviewer — рев'ю коду; @backend-developer — за бажанням закрити minor #1 у цьому PR (не блокує).

## [CRM-007] [@code-reviewer] [APPROVED] — 2026-12-14 02:24

**Що зроблено:**
- Рев'ю PR #11 (diff origin/main...HEAD, 32 файли) за design.md, ADR 0006, spec AC і чеклістом; оцінено відхилення бекенду (1–4 прийнято).
- Знахідки: 0 blocker, 0 major, 3 minor, 4 nit. Опубліковано рев'ю COMMENT у PR #11.

**Артефакти:**
- `docs/work/CRM-007-contacts-companies/code-review.md` — вердикт, знахідки, придатність як шаблону

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass |
| `pnpm test` | ✅ 645 passed |
| `pnpm test:e2e` | ⏭ not run (за інструкцією: QA використовує crm_test і :3100) |
| CI PR #11 | ⏳ in progress на момент рев'ю (R2 und-x-icu на postgres:17-alpine) |

**Відкриті питання / ризики:**
- Minor 1: буквальні невидимі ZWNJ/ZWJ у `common/text.ts:5` — замінити на \u-escape.
- Minor 2: асерт гонки AC3.13 слабкий для успішного PATCH.
- Minor 3: recording fake / scoped-сторож винести в спільний хелпер до CRM-036.
- Merge лише після зеленого CI (R2).

**Наступний крок:** @orchestrator — дочекатися зеленого CI, QA та security-review; minor 1–2 можна виправити в цьому PR (за бажанням), minor 3 — першим кроком CRM-036.

## [CRM-007] [@qa-engineer] [APPROVED] — 2026-12-14 02:40

**Що зроблено:** матриця AC→тест, перевірка асертів (soft-delete невидимість, однаковий 404, ролі, `%`/`_`, кирилиця, ICU, PATCH null, гонки); знайдено 4 прогалини — додано `apps/api/test/companies-qa.e2e-spec.ts` (7 тестів); evidence на живому API; вердикт pass, дефектів blocker/major немає.

**Артефакти:** `docs/work/CRM-007-contacts-companies/qa-report.md`; `apps/api/test/companies-qa.e2e-spec.ts` (не закомічено); evidence — гілка `evidence`, `CRM-007/`, коміт 96b81ec.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ |
| `pnpm typecheck` | ✅ |
| `pnpm lint` | ✅ |
| `pnpm test` | ✅ 645 |
| `pnpm test:e2e` | ✅ 479 passed, 2 todo (з Q-файлом) |
| `pnpm db:drift` | ✅ |

**Відкриті питання / ризики:** R7 (400 раніше 404 для UUID-id) — оновити AC3.10/BR14 у спеці; `und-x-icu` на postgres:17-alpine лише в CI; T5 — у CRM-036.

**Наступний крок:** @orchestrator — закомітити `companies-qa.e2e-spec.ts`; PR готовий до merge (security/code review вже approved).

## [CRM-007] [@backend-developer] [DONE] — 2026-12-14 (раунд виправлень за рев'ю)
Зроблено: security minor #1 (website відкидає `\ " < > ` { } | ^` на додачу до пробілів/Cc/Cf; кейси `https://evil.test\@good.test`, `https://a.test/"><script>` у unit та e2e); code-review minor 1 (літеральні U+200C/U+200D та інші невидимі символи в text.ts/text.spec.ts замінені на `\uXXXX`, `\p{Cf}` у файлах не лишилось); minor 2 (AC3.13: `name === P${i}` при успішному PATCH, інакше `Acme`); nit (коментар `body: must…`, повідомлення будується з `UPDATABLE`, design.md виправлено); QA #1 (spec.md AC3.6/AC3.10/BR14: для валідного UUID 400 тіла раніше за 404).
Не робилось (за рішенням): спільні хелпери recordingDelegate/expectScopedCalls (CRM-036), квота (security minor #2).
Перевірки: build, typecheck, lint зелені; test 653/653 (29 файлів); test:e2e 479 passed + 2 todo (26 файлів).
Ризики: немає; рядок-повідомлення AC3.6 незмінний. Наступний крок: @code-reviewer.

## [CRM-007] [@security-reviewer] [APPROVED] — 2026-12-14 02:30 (re-review fix round)
Зроблено: рев'ю `git diff 6f9e6fb 078c7be`. Minor #1 закрито: `Website` відкидає `\ " < > \` { } | ^` до `isHttpUrl` (unit + e2e). Probe 18 кейсів: %-кодування, query/fragment, IDN/Unicode, IPv6, порт, `@` у шляху — OK; `evil.test\@good.test`, `http://\\evil.test`, `"><script>` — 400. Зміна AC3.10/BR14 (400 тіла раніше 404 для валідного UUID) не дає оракула існування.
Нові: N1 nit (сирі `| { } ^` у реальних URL → 400, UX-компроміс), N2 nit (`'` дозволена — клієнт має екранувати атрибути).
Артефакти: `security-review.md` → «Re-review (fix round)». Перевірки: vitest src 609/609, typecheck, lint — зелені; e2e не запускались (за інструкцією).
Ризики: minor #2 (квота/rate limit) — окремий тікет. Наступний крок: @orchestrator.

## [CRM-007] [@code-reviewer] [APPROVED] — 2026-12-14 02:30 (re-review fix round)
Зроблено: рев'ю `git diff 6f9e6fb 078c7be`. Minor 1 закрито (`/(?![‌‍])\p{Cf}/u` еквівалентний старому класу з літералами U+200C/U+200D — перевірено `od -c`; escape у `text.spec.ts` збігаються з колишніми байтами). Minor 2 закрито (строгий асерт AC3.13). Nit `body:` і `UPDATABLE.join` — закрито.
Нові: N1 minor (docs) — BR3 у spec.md і сніпет `Website` у design.md не згадують нові заборонені символи; N2 nit — буквальні невидимі символи лишились у `companies.schemas.spec.ts` і `companies.e2e-spec.ts`; N3 nit — сніпет `UpdateCompanyBody` у design.md.
Артефакти: `code-review.md` → «Re-review (fix round)». Перевірки: vitest src 609/609, typecheck, lint — зелені.
Ризики: немає блокуючих. Наступний крок: @orchestrator (N1 бажано дописати doc-комітом до merge).
