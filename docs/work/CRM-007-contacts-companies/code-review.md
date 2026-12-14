# CRM-007 — Code review

- **Рев'юер:** @code-reviewer, 2026-12-14
- **PR:** #11, гілка `feature/CRM-007-contacts-companies` (HEAD `2563ef2`), diff `origin/main...HEAD` — 32 файли, +3498/−25 (≈ 370 рядків продакшн-коду, решта — тести й документація)
- **Вхід:** `design.md`, `spec.md`, ADR 0006, `log.md` (відхилення бекенду), скіли `code-review-checklist`, `tenant-isolation`

## Вердикт: **APPROVED** (approve)

Blocker/major немає. 3 minor і 4 nit — не блокують; minor №3 (винести recording fake) варто зробити першим кроком CRM-036, щоб шаблон не копіювався п'ять разів.

## Що добре

- **Точна відповідність design.md.** Шість маршрутів, ролі, коди, Zod-схеми, `select` без `workspaceId`, порядок перевірок (401 → 404 W → 403 `@MinRole` → 404 malformed id → 400 → 403 `deleted=only` → 404 Company) — один в один із §2/§4. Тихого розширення скоупу немає.
- **ADR 0006 реалізовано дисципліновано.** Кожен виклик `prisma.company.*` будує `where` зі `scoped(...)` (аудит-grep: єдиний виняток — `create`, там `workspaceId` у `data`); `findUnique` немає. Update/restore — `updateManyAndReturn`, delete — `updateMany`, «0 рядків → 404», без read-then-write і транзакцій. `deletedAt` пишуть лише `remove`/`restore`; PATCH будує `data` з whitelist `UPDATABLE`, а не spread тіла.
- **Шари чисті.** Контролер — лише декоратори й делегування; Prisma лише в сервісі; `CompaniesModule` не імпортує `WorkspacesModule` (guard провайдиться локально, як і задумано коментарем у `workspaces.module.ts`); циклів немає.
- **`common/text.ts`** — вдала екстракція: `WorkspaceName = plainText({ max: 100 })` поведінково ідентичний старому (сирий bound 400 = 4×100, ті самі регекспи Cc/Cf, ті самі повідомлення); `workspaces.schemas.spec.ts` і e2e воркспейсів не змінювались і зелені — це і є доказ регресу.
- **`escapeLike`** — мінімальний, задокументований (чому Prisma не екранує, spike S4), покритий unit (U2/U4) і e2e проти реальної БД (`%`, `_`, `e_C`, `\`, `%%`, `%ain`).
- **Тести поведінкові, з повним AC-мапінгом.** Recording fake як сторож ADR 0006 (кожен виклик кожного публічного методу має `where.workspaceId` і ключ `where.deletedAt`); 403 корзини до будь-якого запиту в БД; fail-closed для невідомої ролі. `expectDeletedInvisible` — справді generic (resource/notFound/sorts/patchBody), перебирає GET/PATCH/DELETE, список × sort × order × q і корзину.
- **Детермінізм.** `updatedAt`: `>` лише після `sleep(5)`, інакше `>=` (R5 врахований); сортування в e2e на заданих `createdAt`/`updatedAt` і ASCII-назвах; ICU-порядок перевіряється в int-spec на стабільному наборі (`alpha, Ärger, Beta, Zeta`), а не в e2e. Гонки (×10 PATCH/DELETE, ×5 DELETE, ×5 restore) мають детерміновані асерти незалежно від інтерлівінгу; пул `pg` > 1, тож запити справді паралельні.
- **Міграція і схема.** Ручний `COLLATE "und-x-icu"` + коментар у `schema.prisma` «не прибирати в наступній міграції» + int-тест на `pg_collation` (бо `db:drift` колацію не бачить, S5) — правильний захисний трикутник. Індекси `(workspace_id, <sort>, id)` і FK cascade перевірено в I2; `resetDatabase` явно чистить `companies`.
- **Swagger/README.** Усі застосовні коди задокументовані й перевірені тестом `/docs-json` (AC7.13); контролер не виключено зі Swagger; README-розділ «Companies» короткий і точний (включно з R7-правилом 400/404).
- ESM `.js`-імпорти, `vi.fn()`, без `.only/.skip/console.log/TODO`; нових залежностей немає.

## Знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| 1 | minor | `apps/api/src/common/text.ts:5` (і `text.spec.ts:54,98`) | `CF_EXCEPT_JOINERS = /(?![‌‍])\p{Cf}/u` містить **буквальні** невидимі U+200C/U+200D (перевірено `od -c`), тоді як старий `WorkspaceName` мав `‌‍`. У diff/рев'ю символи не видно, а редактор/форматер, що «чистить» zero-width, тихо перетворить клас на `[]` → почне відхиляти ZWJ-емодзі. Іронічно для правила, яке саме бореться з невидимими символами. U1 спіймає регрес, тому не major | Повернути escape-послідовності: `/(?![‌‍])\p{Cf}/u`; у тестах — `'‍'` |
| 2 | minor | `apps/api/test/integration/companies-concurrency.int-spec.ts:45-46` | AC3.13: якщо PATCH завершився успішно, його `UPDATE` закомітився до DELETE, тож `name` **має** бути `P${i}`; зараз асерт `['Acme', P${i}]` пропускає і «PATCH відповів 200, але зміни втрачено» | `if (patch.status === 'fulfilled') expect(row.name).toBe(\`P${i}\`); else expect(row.name).toBe('Acme');` — для CRM-036+ це еталон |
| 3 | minor (шаблон) | `apps/api/src/companies/companies.service.spec.ts:25-45, 47-75` | Recording fake (`setup()`) і сторож-цикл «кожен виклик scoped» — загальні для всіх soft-delete ресурсів, але живуть у spec компаній. CRM-036–039 скопіюють ~50 рядків чотири рази (ADR 0006 прямо каже «copy») — розбіжності між копіями з часом неминучі | У CRM-036 (перше копіювання) винести в `apps/api/src/testing/soft-delete-guard.ts` (або `test/support`): `recordingDelegate(results)` і `expectScopedCalls(calls, workspaceId)`; компанії перевести на них тим самим PR |
| 4 | nit | `apps/api/src/companies/companies.schemas.ts:59` | Коментар `"body must contain …"` застарів після відхилення №1 (фактично `body: must contain …`) | Оновити коментар; у `design.md` §2.2/§2.3 — так само (див. оцінку відхилень) |
| 5 | nit | `apps/api/src/companies/companies.schemas.ts:57` | Перелік полів у повідомленні продубльовано вручну поруч із `UPDATABLE` | `` `must contain at least one of: ${UPDATABLE.join(', ')}` `` — при копіюванні для контактів не розійдеться |
| 6 | nit | `apps/api/src/workspaces/workspaces.schemas.ts:4-5` / `common/text.ts:9-14` | Зі старого коментаря `WorkspaceName` зникло пояснення, що саме прибирає `trim` (NBSP, U+2000–U+200A, U+3000, U+FEFF) і навіщо відхиляти Cf (спуфінг «Acme»+ZWSP, RLO). Це корисне знання тепер має жити в спільному хелпері | Перенести ці 3–4 рядки в JSDoc `plainText` |
| 7 | nit | `apps/api/test/support/tenancy.ts:127-130` | `snapshotCompanies` — третій однотипний `snapshot*`; з CRM-036–039 буде сім. Не проблема зараз (симетрично `snapshotMemberships`) | Лишити; якщо набридне — один `snapshotRows(delegate, workspaceId)` |

## Оцінка відхилень бекенду (log.md)

1. **`body: must contain …` замість `body must …`** — **приймаю.** Префікс `path: ` додає `StandardSchemaValidationPipe` для будь-якого issue з `path`; отримати design-формат можна лише без `path` (тоді повідомлення без імені поля) або власним форматером — обидва гірші за консистентність з рештою 400. Логіка не змінилась, тест фіксує фактичний формат. Треба лише вирівняти документацію (знахідка №4).
2. **`expectDeletedInvisible` + `patchBody` і перевірка `total === items.length` на одній сторінці** — **приймаю, це покращення.** Валідне PATCH-тіло залежить від ресурсу, без параметра хелпер не generic; умовна перевірка `total` коректна (при `total > limit` порівнювати нема з чим) і робить твердження «total не рахує видалений» явним.
3. `updatedAt` через `>` лише після паузи ≥ 5 мс, інакше `>=` — узгоджено з R5, приймаю.
4. Крок 11 (скіли) — за планом @tech-writer після merge, приймаю.

## Придатність як шаблону для CRM-036–039

- **Копіюється без змін:** `common/{text,escape-like,soft-delete}.ts`, `pageOf`/`PaginationQuery`, `UuidOrNotFoundPipe`, структура модуля (module/controller/service/schemas + spec поруч), `SELECT`+`toView`, патерн `UPDATABLE`→`data`, `expectDeletedInvisible`, структура E2 (T1–T10) та I1.
- **Специфічне для ресурсу (і це нормально):** `Website`/`isHttpUrl` — лишити в `companies.schemas.ts`, доки другий ресурс не попросить; ICU-колація/`citext` — ручна правка міграції + int-тест на кожну колонку (design §11).
- **Перед копіюванням варто:** знахідки №3 і №5; для CRM-036 — `it.todo` T5 замінити реальним тестом `companyId` чужого/видаленого воркспейсу (ADR 0006 п. 7).

## Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass, без зауважень |
| `pnpm test` | ✅ 645 passed (29 файлів) |
| `pnpm test:e2e` | ⏭ not run — за інструкцією оркестратора (QA паралельно використовує `crm_test` і :3100); бекенд і QA ганяють його |
| CI PR #11 (`postgres:17-alpine`, R2 `und-x-icu`) | ⏳ in progress на момент рев'ю — **гейт перед merge** |
| grep `.only/.skip/console.log/TODO/__dirname/jest.` у diff | ✅ порожньо |
| аудит `prisma.company.` без `scoped` | ✅ лише `create` (очікуваний виняток) |

## Re-review (fix round)

Рев'юер: `@code-reviewer` · 2026-12-14 02:30 · обсяг `git diff 6f9e6fb 078c7be` (HEAD `078c7be`, 10 файлів, +38/−20).

### Статус попередніх знахідок

| # | Було | Статус | Перевірка |
| --- | --- | --- | --- |
| 1 | minor — буквальні U+200C/U+200D у `text.ts:5`, Cf-літерали в `text.spec.ts` | ✅ **закрито** | `od -c` старого `text.ts`: `[` `342 200 214` `342 200 215` `]` = `[‌‍]` — новий `/(?![‌‍])\p{Cf}/u` байт-еквівалентний за семантикою. `text.spec.ts`: старі літерали `343 200 200`/`357 273 277`/`302 240`/`342 200 203` = `　﻿ … `, Cf-набір = `​ ‎ ‮ ⁠ ­ \u{E0041} ⁦`, ZWJ/ZWNJ-кейси — `‍`/`‌`; збігаються з новими escape. У `text.ts`/`text.spec.ts` невидимих символів не лишилось (скрипт по `git ls-files`). |
| 2 | minor — асерт гонки AC3.13 | ✅ **закрито** | `companies-concurrency.int-spec.ts:45`: `expect(row.name).toBe(patch.status === 'fulfilled' ? \`P${i}\` : 'Acme')` — тепер ловить «200, але зміни втрачено»; разом з попереднім рядком (rejected ⇒ `NotFoundException`) покриває обидві гілки. |
| 3 | minor (шаблон) — recording fake | ⏭ відкладено до CRM-036, як і пропонувалось | — |
| 4 | nit — коментар `body:` | ✅ закрито | `companies.schemas.ts:62`, `design.md` §2.2/§2.3, назва тесту. |
| 5 | nit — повідомлення з `UPDATABLE` | ✅ закрито | `` `must contain at least one of: ${UPDATABLE.join(', ')}` `` — рядок ідентичний попередньому (порядок `UPDATABLE` = `name, website, industry, phone, notes`), unit AC3.6 зелений. |
| 6–7 | nit | без змін, не блокують | — |

Також перевірено: новий refine website (security #1) — тести додано в unit і e2e, легітимні %-кодовані/query/fragment/IDN/IPv6 URL проходять (деталі — `security-review.md`, Re-review). Уточнення AC3.10/BR14 у `spec.md` відповідає фактичній поведінці (pipe тіла до сервісу) і R7 з QA.

### Нові зауваження

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| N1 | minor (docs) | `docs/work/CRM-007-contacts-companies/spec.md:196` (BR3), `design.md:125-132` | Нове правило 400 для `\ " < > \` { } \| ^` у website — зміна публічного контракту, але BR3 і сніпет `Website` у design.md його не згадують (spec досі каже лише «без пробілів/Cc»). CRM-036+ копіюють із design.md. | Дописати в BR3 одне речення (символи + «кодуйте як `%XX`») і рядок refine у design.md; можна тим самим doc-комітом перед merge. Не блокує. |
| N2 | nit | `apps/api/src/companies/companies.schemas.spec.ts:57,74,82,83,128,141`; `apps/api/test/companies.e2e-spec.ts:79,98,106,155` | Ті самі буквальні невидимі символи (U+3000, Cf-набір, ZWJ/ZWNJ, ZWSP), що виправлено в `text.spec.ts`. Найризиковіші — 82–83 / e2e 106: якщо редактор зітре ZWJ/ZWNJ, тест «allows ZWJ and ZWNJ» тихо стане тестом звичайного рядка й продовжить проходити. | Замінити на `\uXXXX` при копіюванні в CRM-036 (або зараз, це 10 рядків). |
| N3 | nit | `design.md:150` | Сніпет `UpdateCompanyBody` досі з захардкодженим переліком полів, код — з `UPDATABLE.join`. | Синхронізувати разом з N1. |

Добре зроблено: коментар над `Website` пояснює **чому** відкидаємо, а не нормалізуємо (з конкретним прикладом `evil.test\@good.test`); refine поставлено до `isHttpUrl`, тож порядок повідомлень детермінований; асерт гонки став однорядковим і строгішим одночасно.

### Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm --filter @crm/api exec vitest run src` | ✅ 27 files / 609 tests pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass (exit 0) |
| e2e / integration / сервер | ⏭ not run — за інструкцією оркестратора (бекенд звітує e2e 479 passed + 2 todo) |

### Вердикт (fix round): APPROVE

Minor 1, minor 2 і nit `body:` закриті коректно, регексп еквівалентний попередньому, регресій немає. N1 (документація BR3) бажано дописати до merge, N2–N3 — nit.
