# CRM-045: Повнотекстовий пошук (майлстоун 9) — Design (+ spec, роль BA)

- **Автор:** [@solution-architect] (також BA цього тікета), 2026-12-19. Режим — економний (ORCHESTRATION §2).
- **Вхід:** roadmap §9, поточний пошук (`src/contacts|companies|deals/*.service.ts`, `common/escape-like.ts`,
  `common/text.ts` `queryText`, CRM-035 — обмежений `q`), ADR 0005, 0006, 0010.
- **Розмір:** M–L, один PR; один виконавець (`backend-developer`): міграція → seed-скрипт і вимір «до» → код → вимір «після» → тести.
- **ADR 0013** (`docs/adr/0013-full-text-search.md`) — стисло фіксує D1–D4, бо це шаблон для кожного наступного пошуку.
- **Spike (2026-12-19, локальний PG 16, `C.UTF-8`):** `to_tsvector('simple', 'ІВАН Петренко-Ко ivan.petrenko@acme.com')` →
  `'іван' 'петренко' 'петренко-ко' 'ко' 'ivan.petrenko@acme.com'` (кирилиця переводиться в нижній регістр; email —
  **одна** лексема); `translate(email, '@.+_-', '     ')` → `'ivan' 'petrenko' 'acme' 'com'`; `Мар'яна` / `Мар’яна` →
  `'мар' 'яна'`; `to_tsquery('simple', '''петр'':* & ''ів'':*')` працює як префіксний AND.

## 0. Рішення (коротко)

| # | Рішення | Чому |
| --- | --- | --- |
| D1 | **Згенерована колонка** `search_vector tsvector GENERATED ALWAYS AS (…) STORED` + GIN-індекс на кожній з `contacts`, `companies`, `deals` (не expression-індекс) | Вираз живе в одному місці (DDL), запит пише лише `search_vector @@ query` — expression-індекс спрацьовує тільки при **побайтово тому самому** виразі в кожному запиті (крихко). Prisma описує колонку як `Unsupported("tsvector")?` і GIN-індекс як `@@index([searchVector], type: Gin)` ⇒ `db:drift` бачить колонку й індекс; сам вираз generated drift-сліпий — його перевіряє `schema.int-spec` (як CHECK-и CRM-040). Ціна — місце на диску й переписування таблиці при міграції (виміряти, §5) |
| D2 | Конфігурація **`simple`**, без `english` і без `unaccent` | Індексуємо імена, назви, email, заголовки — переважно власні назви, половина кирилицею. `english` стемить латиницю («Jones» → `jone`), викидає stop-слова й нічого не дає кирилиці; `unaccent` — STABLE (не годиться для generated без «immutable-обгортки») і склеює різні українські літери (`й`→`и`, `ї`→`і`). `simple` = нижній регістр + токенізація, однаково для всіх мов. Пошук «як вводиш» дає префікс `:*`, а не стемінг |
| D3 | **Окремий** `GET /v1/workspaces/:ws/search?q=&types=&limit=&offset=` зі змішаним результатом за рангом; `q` у списках **не змінюється** (ILIKE-підрядок CRM-035) | Контракт списків лишається сумісним (семантика «підрядок, `% _ \` буквальні» задокументована й покрита тестами); глобальний пошук — нова, суто адитивна можливість. Один ендпоінт — один SQL-запит з `UNION ALL` і спільним ранжуванням |
| D4 | Запит будується **в застосунку** з термінів: `q` → токени `[\p{L}\p{N}]+` → нижній регістр → терміни з ≥ 2 кодових точок, до 8 штук → `'t1':* & 't2':* …` → `to_tsquery('simple', $1)` (bound-параметр) | Токени з лише літер/цифр не можуть містити синтаксису tsquery (`& | ! ( ) : '`), тому `to_tsquery` ніколи не дає 500; розбиття відповідає парсеру PG (апостроф, дефіс, `@`, `.` ділять слово). Префікс на кожному терміні — пошук під час набору |
| D5 | Ранг: `ts_rank(search_vector, query)` зі стандартними вагами; ваги полів A/B/C/D (§3.1). Порядок: `rank DESC, updated_at DESC, type, id` | Збіг в імені/назві вище за збіг у нотатках; `type, id` завершують повний порядок (ADR 0005 п. 3) |
| D6 | Короткий `q`: термін з 1 кодової точки відкидається; якщо не лишилось жодного терміна → **400** `q: must contain a word of at least 2 characters`. Окремого «дешевого префіксного» шляху **немає** | Префікс з 1 символу через GIN — це майже вся таблиця + ранжування всього; дешевий префікс для списків уже є (ILIKE зі списків, D3). Вартість найгіршого 2-символьного префікса вимірюється (§5, P3) |
| D7 | Пагінація — ADR 0005 (`{ items, total, limit, offset }`, `limit` 1..100, default 20); **не** курсор | ADR 0010 — лише для append-only стрічок за часом; порядок за рангом не keyset-придатний. `total` — `count(*)` того самого `UNION ALL` |
| D8 | GIN лише на `search_vector` (без `workspace_id`); композитний GIN через `btree_gin` — **не зараз**, лише якщо вимір P5 («шумний сусід») покаже проблему | Фільтр `workspace_id = $ws AND deleted_at IS NULL` застосовується після bitmap-у; на 200k рядків це дешево. Нове розширення + Prisma-опкласи — зайва складність без доказу |

## 1. Spec

**Ролі:** будь-який учасник воркспейсу (member+); неучасник — як в інших ресурсах воркспейсу (`WorkspaceGuard`).
**Помилки:** формат `AllExceptionsFilter`; 400 — масив рядків з префіксом поля. `Cache-Control: no-store`.

### S1. Запит

- **AC1.1** `q` обов'язковий: `queryText(200)`; відсутній, порожній або з самих пробілів → 400 `q: Required` (або чинне повідомлення
  `queryText` для порожнього); > 200 кодових точок / керівні символи → 400 як у `queryText`; повторений `q` → 400.
- **AC1.2** Токенізація (D4, D6) — чиста функція `buildTsQuery(q): string | null` у `src/search/search-query.ts`, unit-тести таблицею:

| `q` | Результат |
| --- | --- |
| `Петр` | `'петр':*` |
| `іван  ПЕТР` | `'іван':* & 'петр':*` |
| `ivan.petrenko@acme.com` | `'ivan':* & 'petrenko':* & 'acme':* & 'com':*` |
| `O'Brien` / `Мар’яна` | `'brien':*` / `'мар':* & 'яна':*` (1-символьне `o` відкинуто) |
| `a & b | !c` , `x`, `%_\` | `null` → 400 (AC1.3) |
| 10 слів | лише перші 8 термінів |
| `foo:* bar'` | `'foo':* & 'bar':*` (синтаксис tsquery не проходить) |

- **AC1.3** `buildTsQuery` = `null` → 400 `q: must contain a word of at least 2 characters`.
- **AC1.4** `types` — необов'язковий список через кому з `contact,company,deal` (без повторів у сенсі множини; порядок не важливий);
  невідоме значення / порожній елемент → 400 `types: …`; без `types` — усі три. `limit`/`offset` — спільна схема ADR 0005.

### S2. Результат

- **AC2.1** 200 `{ items, total, limit, offset }`; елемент `{ type: 'contact'|'company'|'deal', id, title, subtitle }`:
  contact — `title` = `firstName` + (` ` + `lastName`, якщо є), `subtitle` = `email | null`; company — `name`, `website | null`;
  deal — `title`, `null`. Ранг у відповідь **не** віддається (не контракт).
- **AC2.2** Знаходить за кожним проіндексованим полем (§3.1): ім'я, прізвище, email (і за частиною: `acme`), посада, нотатки
  контакту; назва, сайт, галузь, нотатки компанії; заголовок, нотатки угоди. Телефон, суми, дати — **ні**.
- **AC2.3** Регістр і кирилиця: `ІВАН`, `іван`, `Іван` знаходять `Іван`; `петр` знаходить `Петренко` (префікс); `петренко ко`
  знаходить `Петренко-Ко`; `ренко` **не** знаходить `Петренко` (не підрядок — задокументовано в Swagger-описі `q`).
- **AC2.4** Кілька термінів — AND: `іван петр` знаходить «Іван Петренко», не знаходить «Іван Коваль».
- **AC2.5** Порядок: збіг у вазі A вище за збіг лише в D (контакт «Ковальчук» вище за угоду з «Ковальчук» лише в нотатках); рівний
  ранг → `updated_at DESC`, далі `type`, `id`. Сторінки `offset=0,limit=2` і `offset=2,limit=2` не перетинаються й разом дають
  перші 4 з `limit=4`.
- **AC2.6** `types=deal` повертає лише угоди; `total` рахує лише відфільтровані типи; `offset` за кінцем → `items: []` з реальним `total`.
- **AC2.7** Нічого не знайдено → 200 `{ items: [], total: 0, … }`.

### S3. Ізоляція й видалені (`search-isolation.e2e-spec.ts`)

- **AC3.1** Рядки іншого воркспейсу з тим самим словом ніколи не потрапляють ні в `items`, ні в `total`; неучасник → як у
  `WorkspaceGuard` (той самий статус, що й `GET /contacts`).
- **AC3.2** М'яко видалені контакти/компанії/угоди не знаходяться (і `total` їх не рахує); після restore — знаходяться знову.
- **AC3.3** Оновлення поля (PATCH імені / назви / заголовка) одразу змінює результат пошуку (generated-колонка, без фонового
  перерахунку): старе слово не знаходить, нове — знаходить.

### S4. Схема, міграція, контракт

- **AC4.1** Міграція `add_full_text_search`: три колонки `search_vector` (generated stored, `attgenerated = 's'`, вираз містить
  `'simple'::regconfig`) і три GIN-індекси; `schema.int-spec` перевіряє це через `pg_attribute`/`pg_get_expr`/`pg_indexes`.
  `db:drift` чистий.
- **AC4.2** Існуючі рядки отримують `search_vector` міграцією (generated ⇒ без окремого backfill); `migrations.int-spec` зелений.
- **AC4.3** Списки `GET /contacts|companies|deals?q=` поводяться **без змін** (усі їхні e2e зелені без правок).
- **AC4.4** Swagger: ендпоінт, параметри (`q` — «до 8 слів, префіксний пошук, мінімум 2 символи в слові, не підрядок»),
  схема відповіді з Zod.
- **AC4.5** Тест кодування: `schema.int-spec` або e2e перевіряє, що `to_tsvector('simple','ІВАН')` у тестовій БД дає `'іван'`
  (захист від БД з `LC_CTYPE=C`, де кирилиця не переводиться в нижній регістр, §6 R2).

### S5. Виміри (`perf.md`, не CI)

- **AC5.1** Скрипт `apps/api/scripts/seed-search-perf.ts` (§5.1) відмовляється працювати, якщо хост `DATABASE_URL` не
  `localhost|127.0.0.1|::1`, або встановлено `CI`, або немає `PERF_SEED=1`; не потрапляє у vitest (`*.spec.ts`/`*.int-spec.ts` —
  ні) і в `test:e2e`; має `--reset`, що видаляє лише свої дані (маркер `perf-` у назвах воркспейсів/email власника).
- **AC5.2** `docs/work/CRM-045-full-text-search/perf.md` містить для кожного запиту P1–P6 (§5.2) план `EXPLAIN (ANALYZE, BUFFERS)`
  «до» і «після» (ключові вузли + Execution Time + shared hit/read), розміри таблиць/індексів до й після, час міграції на 200k
  контактів, версію PG і `datctype`, і висновок (зокрема D8: чи потрібен `btree_gin`).

**Разом: 21 AC.**

## 2. API-контракт

`GET /v1/workspaces/:workspaceId/search` — `SearchController` у новому `src/search/` (`SearchModule`: controller, service,
`search.schemas.ts`, `search-query.ts` + `*.spec.ts`). Throttling — глобальний, як у списків.

```ts
// search.schemas.ts
export const SEARCH_TYPES = ['contact', 'company', 'deal'] as const;
export const SearchQuery = PaginationQuery.extend({        // спільна схема ADR 0005
  q: queryText(200).pipe(/* required: undefined → 400 */),
  types: z.string().max(40).optional()                       // "contact,deal" → Set<SearchType>; помилка → 400 `types: ...`
});
export const SearchItem = z.object({ type: z.enum(SEARCH_TYPES), id: z.uuid(), title: z.string(), subtitle: z.string().nullable() });
// Відповідь — pageOf(SearchItem)
```

## 3. Модель даних і міграція `add_full_text_search`

### 3.1 Вирази (ваги A > B > C > D)

```sql
-- contacts
setweight(to_tsvector('simple', coalesce(first_name, '') || ' ' || coalesce(last_name, '')), 'A') ||
setweight(to_tsvector('simple', translate(coalesce(email::text, ''), '@.+_-', '     ')), 'B') ||
setweight(to_tsvector('simple', coalesce(job_title, '')), 'C') ||
setweight(to_tsvector('simple', coalesce(notes, '')), 'D')
-- companies
setweight(to_tsvector('simple', name), 'A') ||
setweight(to_tsvector('simple', translate(coalesce(website, ''), '/:.-_', '     ') || ' ' || coalesce(industry::text, '')), 'B') ||
setweight(to_tsvector('simple', coalesce(notes, '')), 'D')
-- deals
setweight(to_tsvector('simple', title), 'A') ||
setweight(to_tsvector('simple', coalesce(notes, '')), 'D')
```

Усі функції IMMUTABLE за явного `'simple'` (обов'язково для generated). Поле-параметр `regconfig` пишеться літералом; у
запиті — той самий `'simple'`.

### 3.2 Prisma і SQL міграції

```prisma
searchVector Unsupported("tsvector")? @map("search_vector")
@@index([searchVector], type: Gin, map: "contacts_search_vector_idx")   // аналогічно companies_, deals_
```

`prisma migrate dev --create-only`, потім вручну замінити `ADD COLUMN "search_vector" tsvector` на
`ADD COLUMN "search_vector" tsvector GENERATED ALWAYS AS (<§3.1>) STORED` (drift сліпий до виразу — AC4.1).
Prisma-клієнт не читає й не пише `Unsupported`-поля; сирі `INSERT` у `deal-statements.ts` перелічують колонки явно — змін не
треба. **Шлях міграції:** `ADD COLUMN … GENERATED … STORED` переписує таблицю під `ACCESS EXCLUSIVE`, `CREATE INDEX` у
транзакції Prisma — не `CONCURRENTLY`. Для цього проєкту (dev/demo, ≤ 200k рядків) прийнятно; час фіксується в `perf.md`.
Для великої продакшн-таблиці шлях був би інший (nullable-колонка + тригер + пакетний backfill + `CREATE INDEX CONCURRENTLY`
окремою міграцією) — записано в ADR 0013 як наслідок, не реалізуємо.

## 4. Запит (`SearchService`, один `$queryRaw` через `Prisma.sql`, усі значення — параметри)

```sql
WITH q AS (SELECT to_tsquery('simple', $tsq) AS query),
hits AS (
  SELECT 'contact' AS type, c.id, c.updated_at, ts_rank(c.search_vector, q.query) AS rank,
         trim(c.first_name || ' ' || coalesce(c.last_name, '')) AS title, c.email::text AS subtitle
    FROM contacts c, q WHERE c.workspace_id = $ws AND c.deleted_at IS NULL AND c.search_vector @@ q.query
  UNION ALL SELECT 'company', … FROM companies …          -- гілка лише якщо тип увімкнено (будується в TS)
  UNION ALL SELECT 'deal', …    FROM deals …
)
SELECT type, id, title, subtitle, count(*) OVER () AS total
  FROM hits ORDER BY rank DESC, updated_at DESC, type, id LIMIT $limit OFFSET $offset;
```

`count(*) OVER ()` дає `total` одним запитом; якщо сторінка порожня (offset за кінцем) — окремий `SELECT count(*) FROM hits`
(лише тоді). Виконавець може замінити на два запити (page + count), якщо вимір покаже, що віконна функція дорожча — записати в `perf.md`.

## 5. Виміри

### 5.1 Seed (`seed-search-perf.ts`, `pnpm --filter api exec tsx scripts/seed-search-perf.ts [--reset]`)

Детермінований (без `Math.random`; індекси `(i * 7919) % n`), масові вставки `INSERT … SELECT generate_series(…)` по
одному запиту на таблицю/воркспейс. Один власник `perf-owner@example.test`, 16 воркспейсів `perf-*`:

| Воркспейс | contacts | companies | deals |
| --- | --- | --- | --- |
| `perf-big` (W) | 50 000 | 10 000 | 20 000 |
| `perf-01` … `perf-15` | по 10 000 (разом 150 000) | по 2 000 | по 4 000 |

Разом 200k контактів. Імена: 40 українських + 40 англійських імен, 60 + 60 прізвищ (50 % кирилиця); email
`<first>.<last><i>@<domain>` з 50 доменів; 30 % контактів/угод мають нотатки ~200 символів зі словника 300 слів; 5 % видалені
(`deleted_at`). Маркери: слово `кенгуру` — у нотатках рівно 10 контактів W; слово `quokka` — у 5 рядках W і 5 000 рядках
інших воркспейсів. Після seed — `VACUUM ANALYZE`.

### 5.2 Запити (у воркспейсі W, теплий кеш: 3 прогони, записати останній)

| # | Що | «До» (поточний SQL списків, з Prisma query log) | «Після» |
| --- | --- | --- | --- |
| P1 | рідкісне слово `кенгуру` | `GET /contacts?q=` не шукає в нотатках — записати «n/a» | search |
| P2 | типове прізвище `Петренко` (~400 рядків) | contacts + companies + deals list `q` (page + count кожного) | search |
| P3 | 2-символьний префікс `ma` (тисячі рядків) | те саме | search (найгірший випадок D6) |
| P4 | два терміни `іван петр` | contacts list `q=іван петр` (split-гілки CRM-035) | search |
| P5 | «шумний сусід» `quokka` | contacts list | search — дивитися `Rows Removed by Filter`/`Heap Blocks` (D8) |
| P6 | нічого не знайдено `zzqx` | contacts list | search |

Орієнтир (не ворота): P1, P2, P4–P6 «після» < 20 мс на dev-машині; P3 — лише записати. Якщо P5 «після» читає > 10× рядків,
ніж повертає, — у висновку `perf.md` запропонувати `btree_gin` як follow-up (не реалізовувати).

## 6. Ризики

| # | Ризик | Пом'якшення |
| --- | --- | --- |
| R1 | `db:drift` у Prisma 7 побачить різницю для generated-колонки | Перевірити першим кроком. Fallback: звичайна nullable-колонка + тригер `BEFORE INSERT OR UPDATE` з тим самим виразом (тригер drift-сліпий, перевіряє `schema.int-spec`) + backfill `UPDATE` у міграції. Записати в handoff |
| R2 | БД з `LC_CTYPE=C` (не `C.UTF-8`) не переводить кирилицю в нижній регістр | AC4.5 ловить у CI (`postgres:17-alpine`, `en_US.utf8`) і локально (`C.UTF-8` — spike OK) |
| R3 | Префікс-запит на 2 символи дорогий | D6 + вимір P3; follow-up лише за даними |
| R4 | Семантика «не підрядок» здивує користувача | Списки зберігають ILIKE-підрядок (D3); Swagger-опис `q` пояснює |

## 7. План для одного виконавця

1. Seed-скрипт → `perf.md` «до» (на main-схемі). 2. Prisma-схема + міграція (§3) → `db:drift` (R1). 3. `src/search/` +
unit `search-query.spec.ts`. 4. e2e `search.e2e-spec.ts` (S1, S2) і `search-isolation.e2e-spec.ts` (S3); `schema.int-spec`
(AC4.1, AC4.5). 5. `perf.md` «після» + висновок. 6. Повний набір перевірок один раз.

## 8. Матриця AC ↔ тести

| AC | Тест |
| --- | --- |
| 1.1, 1.3, 1.4 | `search.e2e-spec.ts` (валідація) |
| 1.2 | `src/search/search-query.spec.ts` (таблиця) |
| 2.1–2.7 | `search.e2e-spec.ts` |
| 3.1–3.3 | `search-isolation.e2e-spec.ts` |
| 4.1, 4.5 | `test/integration/schema.int-spec.ts` |
| 4.2 | `migrations.int-spec.ts` |
| 4.3 | наявні e2e списків без змін |
| 4.4 | `app.e2e-spec.ts` (OpenAPI-документ містить шлях і схему) |
| 5.1, 5.2 | рев'ю `perf.md` і скрипта (не CI) |

## 9. План M9

- **CRM-045** (цей файл) — пошук + виміри до/після (рядок roadmap «FTS + query plans» і «measure slow queries»).
- **CRM-046 — idempotency keys + audit log.** `Idempotency-Key` (необов'язковий) на `POST` створення contacts/companies/deals/tasks:
  таблиця ключів (workspace, user, key, метод+шлях, хеш тіла, збережені статус+тіло, TTL 24 год, чистка — BullMQ як у CRM-024);
  повтор → та сама відповідь + `Idempotent-Replayed: true`; той самий ключ з іншим тілом → 422; паралельний «у процесі» → 409.
  Audit log: append-only `audit_events` (actor, action, entity, diff полів) у **тій самій транзакції**, що й create/update/delete/restore
  contacts/companies/deals; `GET …/audit-events` лише admin+, курсор ADR 0010. **Поза скоупом:** transactional outbox (немає
  споживача до webhooks), аудит auth-подій, ідемпотентність PATCH/DELETE (вони й так ідемпотентні за семантикою).
- **CRM-047 — стабільний OpenAPI + Redis throttler.** Скрипт `openapi:export` → закомічений `apps/api/openapi.json`; CI регенерує й
  падає на `git diff --exit-code`; правило версіонування `/v1` (лише адитивні зміни). Throttler зі сховищем у Redis (частина CRM-031)
  при `REDIS_URL`, in-memory у тестах; задокументована й протестована поведінка при недоступному Redis (рішення fail-open/closed —
  у design CRM-047). **Поза скоупом:** scoped API keys, signed webhooks («later» у roadmap), кешування.
- **Exit check M9** закривається документом `docs/api/external-api.md` (CRM-047): ретраї та ідемпотентність (CRM-046), 429 +
  `Retry-After`, матриця ролей, таблиця збоїв (Redis/БД/пошта недоступні → статус, `/ready`) — **кожен рядок з посиланням на тест**.
