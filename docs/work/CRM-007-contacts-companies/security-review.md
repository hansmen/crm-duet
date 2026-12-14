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
