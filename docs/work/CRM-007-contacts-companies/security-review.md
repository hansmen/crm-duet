# CRM-007 — Security review

Рев'юер: `@security-reviewer` · PR #11 · гілка `feature/CRM-007-contacts-companies` (HEAD `2563ef2`) · 2026-12-14
Обсяг: `git diff origin/main...HEAD` — companies (controller/service/schemas), `common/{soft-delete,escape-like,text}.ts`,
міграція `add_companies`, ADR 0006, тести (unit, e2e, integration). e2e/сервер не запускались (QA використовує `crm_test` і :3100).

## Перевірено — без зауважень

| Область | Результат |
| --- | --- |
| Tenant isolation | Усі 6 викликів Prisma у `companies.service.ts` будують `where` з `{ ...scoped(ctx.workspaceId[, 'deleted']), id }`; `findUnique` немає. `create` бере `workspaceId` лише з `@CurrentWorkspace()`; Zod `z.object` стрипає `workspaceId/id/deletedAt/role`. `scoped()` розгортається першим, решта ключів (`name`, `industry`, `id`) його не перекривають. IDOR: чужий/невідомий/невалідний/видалений id → однаковий 404 (`UuidOrNotFoundPipe` + count/rows = 0). Restore чужого — `scoped(ws,'deleted')` містить `workspaceId` → 404. Покрито e2e AC7.1–AC7.10. |
| Тест-сторож soft delete | Recording fake `prisma.company`: для кожного публічного методу кожен виклик має `where.workspaceId === WS` і ключ `deletedAt` (`null`/`{not:null}`); `findUnique`/`$queryRaw`/`$transaction` відсутні у фейку → TypeError → тест падає. Пропущений `scoped()` (голий `{ workspaceId, id }` або `{ id }`) ловиться. Підміна стану (`'deleted'` замість `'active'`) сторожем не ловиться, але ловлять AC4.1 (точний `where`) і e2e `expectDeletedInvisible`. |
| Витік видалених | get/patch/delete → 404; list (default, кожен sort×order, `q`, `industry`), `total` — без видалених; корзина лише `deleted=only`. Гонки: умовні single-statement `updateMany`/`updateManyAndReturn` з `deleted_at IS NULL` у `WHERE` (READ COMMITTED re-check) — PATCH не «воскрешає», N delete → 1×204, N restore → 1×200 (integration-тести). |
| Ролі / enumeration | DELETE і restore — `@MinRole('admin')` (guard до pipe): member отримує 403 незалежно від існування id → enumeration неможливий. `deleted=only` для member → 403 після Zod, без інформації про записи. Admin: restore активного = 404, як невідомого (нема 409). |
| LIKE-ін'єкція | `escapeLike` екранує `\`, `%`, `_` (порядок через одну regex — без подвійного екранування). Prisma 7 `contains`+`insensitive` → `ILIKE` з параметром, без власного екранування; дефолтний ESCAPE у PostgreSQL — `\`. e2e AC4.11 доводить літеральність `%`, `_`, `e_C`, `\`, `%%`. `industry` — рівність по `citext`, без wildcard. SQL — параметризований, raw SQL немає. |
| Sort/order | `z.enum` whitelist (`name/createdAt/updatedAt`, `asc/desc`); масиви/об'єкти з query-парсера (`sort[$ne]`, `q=a&q=b`) → 400. |
| Website | Вимагає `^https?://` (case-insensitive) + `URL.canParse` + непорожній host + без userinfo; `javascript:`/`data:`/`vbscript:`/`mailto:`/`//x`/`http:x` → 400. Unicode-обходи схеми (fullwidth, Cf/bidi, пробіли, Cc) відкидаються (регекс схеми ASCII, `\s\p{Cc}` і Cf заборонені). Довжина ≤ 2048 code points, сирий bound 8192 units. |
| Plain text / XSS | `plainText`: trim, ліміти, без Cc (notes: лише `\t\n\r`), без Cf крім ZWJ/ZWNJ (літеральні U+200C/U+200D у класі перевірено `od`). Контракт — plain text, API віддає JSON (helmet). |
| DoS | `q` ≤ 100 code points, `limit` ≤ 100, `offset` ≤ 1e6, body ≤ 100 KB. ICU-колація `und-x-icu` детермінована (LIKE працює), сортування по індексу `(workspace_id, name, id)`. |
| Mass assignment | `update` копіює лише ключі з `UPDATABLE`; `create` — явний `data`; `deletedAt` пишуть лише `remove`/`restore`. |
| Відповіді | `SELECT` без `workspaceId`; помилки — стандартний формат, без стек-трейсів. |
| Залежності | `pnpm audit --prod` — No known vulnerabilities found. Нових залежностей немає. |

## Знахідки

| # | Серйозність | Файл:рядок | Проблема | Сценарій атаки | Рекомендація |
| --- | --- | --- | --- | --- | --- |
| 1 | minor | `apps/api/src/companies/companies.schemas.ts:15-29` (`isHttpUrl`, BR3 «зберігаємо сирий рядок») | Приймається `\` в authority: `https://evil.test\@good.test`, `http://\\evil.test`. WHATWG-парсер (і браузер) трактує `\` як `/`, тож реальний host — `evil.test`, `username` порожній, перевірка userinfo проходить. Сирий рядок повертається як є. | Член воркспейсу вписує компанії website `https://evil.test\@bank.example/login`; колега в клієнті бачить текст, що «закінчується» на `@bank.example`, а клік веде на `evil.test` (фішинг усередині тенанта). Також `"`, `<`, `>`, `` ` `` у шляху зберігаються сирими (`https://a.test/"><x`) — безпечно лише за умови, що клієнт екранує атрибути. Наразі веб-клієнта немає (ADR 0001), тому minor. | Відкидати `\` (і, бажано, `"<>`` ` ``\|{}^`) у website, або зберігати/віддавати нормалізований `new URL(s).href` (percent-encoding, `\`→`/`). Додати кейси в `companies.schemas.spec.ts`. |
| 2 | minor | `apps/api/src/companies/companies.service.ts:66` (`create`) | Немає ліміту кількості компаній на воркспейс і rate limiting на не-auth ендпойнтах. | Будь-який member (у т.ч. скомпрометований) скриптом створює мільйони рядків по ~20 KB notes → роздування БД, повільні `count(*)` і `ILIKE '%q%'` (seq scan у межах воркспейсу) для всіх членів воркспейсу. Вплив обмежений власним тенантом і спільною БД. | Окремим тікетом: глобальний `@nestjs/throttler` для мутацій та/або квота записів на воркспейс; для пошуку — trigram-індекс, коли з'являться обсяги. |
| 3 | nit | `apps/api/src/companies/companies.service.ts:11-21` (`SELECT` у `list`) | Список повертає `notes` (до 5000 code points ≈ 20 KB UTF-8) × `limit=100` ≈ до 2 MB на сторінку. | Ампліфікація трафіку одним GET; не критично. | Розглянути список без `notes` (лише в `GET /:id`) до того, як шаблон скопіюють CRM-036..039. |
| 4 | nit | `apps/api/src/companies/companies.service.spec.ts:24-45` | Recording fake підміняє лише `prisma.company`. Коли CRM-036 (contacts) перевірятиме `companyId` через `prisma.company`, виклики іншої моделі в сервісі контактів сторож не побачить (фейк зламається, але не з повідомленням сторожа). | Майбутній сервіс додає `prisma.company.findFirst({ where: { id } })` для перевірки зв'язку (T5) — пропущений `scoped()` не буде зловлено цим патерном, якщо фейк копіюють лише для однієї моделі. | У шаблоні для CRM-036..039 робити fake через `Proxy` по всіх делегатах soft-deletable моделей і застосовувати ту саму перевірку `where` до кожного. Зафіксувати в розділі «soft delete» скілу `tenant-isolation`. |
| 5 | nit | `companies.schemas.ts` (`CompanyName`, `Industry`, `Notes`) | Значення, що починаються з `= + - @` (CSV/formula injection), приймаються. Експорту ще немає. | Актуально лише при майбутньому CSV-експорті. | В тікеті експорту — префіксувати такі клітинки `'`. Записати в backlog/ризики. |
| 6 | nit | `companies.schemas.ts` (`Website`) | IDN-гомогліфи (`https://аpple.com`, кирилична «а») приймаються; host стає punycode лише при парсингу. | Візуальний спуфінг посилання в клієнті. | Клієнту показувати `URL.host` (punycode) поруч із текстом; на API змін не потрібно. |

Blocker: 0 · major: 0 · minor: 2 · nit: 4.

## Перевірки
| Команда | Результат |
| --- | --- |
| `pnpm --filter @crm/api exec vitest run src` | ✅ 27 files / 601 tests pass |
| `pnpm audit --prod` | ✅ No known vulnerabilities |
| Ручна перевірка `isHttpUrl` (node, 16 кейсів) | див. знахідку #1 |
| `pnpm test:e2e`, сервер | ⏭ not run — за інструкцією (QA паралельно використовує `crm_test` і :3100) |

## Вердикт: APPROVED

Блокерів і major немає. Ізоляція воркспейсів, soft delete (усі read/write шляхи, гонки), ролі й порядок 403/404, LIKE-екранування, whitelist сортування і mass assignment реалізовані коректно й покриті тестами. Minor #1 (`\` у website) рекомендовано виправити в цьому PR або окремим fix-тікетом до появи веб-клієнта; #2 — окремий тікет.

## Re-review (fix round)

Рев'юер: `@security-reviewer` · 2026-12-14 02:30 · обсяг `git diff 6f9e6fb 078c7be` (HEAD `078c7be`).

### Статус попередніх знахідок

| # | Було | Статус | Перевірка |
| --- | --- | --- | --- |
| 1 | minor — `\` в authority (`https://evil.test\@good.test` → host `evil.test`), сирі `"<>` у шляху | ✅ **закрито** | `companies.schemas.ts:31` — окремий refine `!/[\\"<>`{}\|^]/`, повідомлення з префіксом `website`. Перевірено вручну (тимчасовий vitest-probe, видалено): `https://evil.test\@good.test`, `http://\\evil.test`, `https://a.test/"><script>`, `{x}` → 400. Кейси є в unit (`companies.schemas.spec.ts:120-127`) і e2e (`AC1.12`). Refine стоїть **до** `isHttpUrl`, тож нормалізація WHATWG (`\`→`/`) не встигає «сховати» символ; сирий рядок далі зберігається дослівно (BR3) — і тепер це безпечно. |
| 2 | minor — квота/rate limit | ⏭ відкладено (окремий тікет, як і рекомендовано) | — |
| 3–6 | nit | без змін, не блокують | — |

### Регресії — легітимні URL не відкидаються

| Вхід | Результат |
| --- | --- |
| `https://acme.test/a%20b?x=1&y=%7Bz%7D#frag`, `…?q=a+b&r=%22#sec-2`, `https://a.test/%5C` (percent-encoding, у т.ч. закодовані `{ } " \`) | ✅ OK |
| `https://münchen.de/straße`, `https://xn--mnchen-3ya.de`, `https://例え.jp/パス?キー=値` (IDN / Unicode path+query) | ✅ OK |
| `http://acme.test:8080/`, `https://[::1]:8443/x` (порт, IPv6-літерал — `[]` не заборонені) | ✅ OK |
| `https://acme.test/#!/route`, `?a[]=1`, `~user/a;b=c`, `/a@b` (@ у шляху), `HTTPS://ACME.TEST` | ✅ OK |
| `https://fonts.test/css?family=Roboto\|Open+Sans` (сирий `\|` у query) | ❌ 400 — див. N1 |

### Нові зауваження

| # | Серйозність | Файл:рядок | Проблема | Сценарій | Рекомендація |
| --- | --- | --- | --- | --- | --- |
| N1 | nit | `companies.schemas.ts:31` | Сирі `\| { } ^` трапляються в реальних URL (легасі Google Fonts `family=A\|B`, шаблонні шляхи); користувач отримає 400 і мусить percent-закодувати. Безпекового сценарію немає — це UX-компроміс «відкидати, а не нормалізувати». | — | Прийнятно; зафіксувати в BR3 (див. code-review N1), щоб клієнт міг підказати `%7C`. |
| N2 | nit | `companies.schemas.ts:31` | `'` (одинарна лапка) дозволена: `https://a.test/x'onmouseover=…` зберігається сирим. Exploitable лише в клієнті, що вставляє значення в атрибут з одинарними лапками без екранування; браузер сам кодує `'` лише в query. Веб-клієнта немає (ADR 0001). | Той самий клас, що й `"` у #1, але лише для `'`-атрибутів. | Не блокує. Клієнт має екранувати атрибути (стандарт будь-якого шаблонізатора); за бажання додати `'` до класу або зберігати `new URL(s).href`. |

Tenant isolation, ролі, soft delete — diff їх не зачіпає. Зміна AC3.10/BR14 (для валідного UUID 400 тіла раніше за 404) — **не** створює оракула існування: тіло валідується pipe-ом однаково для існуючого, чужого й видаленого id, тож відповідь не залежить від стану запису; для `MALFORMED_IDS` і валідного тіла — однаковий 404.

### Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm --filter @crm/api exec vitest run src` | ✅ 27 files / 609 tests pass |
| `pnpm typecheck`, `pnpm lint` | ✅ pass (lint exit 0) |
| Website probe (18 кейсів, тимчасовий spec, видалено) | ✅ див. таблиці вище |
| e2e / сервер | ⏭ not run — за інструкцією |

### Вердикт (fix round): APPROVED

Minor #1 закрито коректно, без регресій для %-кодованих, query/fragment, IDN, IPv6 і портів. Нових blocker/major/minor немає; N1–N2 — nit.
