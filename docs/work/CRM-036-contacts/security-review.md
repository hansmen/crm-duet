# CRM-036 — Security review

**Обсяг:** `git diff origin/main...HEAD` на `feature/CRM-036-contacts` (head `518bf7b`, PR #12): S0 (`test/support/prisma-fake.ts`, source-hygiene, `\uXXXX`), ресурс контактів (`src/contacts/*`, `common/email.ts`, `common/prisma-errors.ts`), міграція `20261214025213_add_contacts`, ADR 0006 (доповнення) / 0007, тести. e2e/сервер не запускались (паралельно QA).

## Перевірено — без зауважень

| Область | Висновок |
|---|---|
| Ізоляція (scoped) | Кожен виклик Prisma у `ContactsService` (contact.findMany/count/findFirst/create/updateMany/updateManyAndReturn і **company**.findFirst/findMany) будується з `scoped(ctx.workspaceId, state)`; `create` бере `workspaceId` лише з `ctx`. `findUnique`/`upsert`/`delete`/згенерований `workspaceId_email` не використовуються. Сторож `guardedPrisma` + `expectScopedCalls` покриває обидва делегати (закриває nit #4 CRM-007). `workspaceId` береться з guard-контексту, не з тіла. |
| T5 (крос-воркспейс companyId) | Двоє рубежів: сервісна перевірка `company.findFirst({ ...scoped(ws), id })` (невідома/чужа/видалена → один і той самий 404 `Company not found`, без оракула існування) **і** складений FK `contacts(workspace_id, company_id) → companies(workspace_id, id)` — навіть при обході перевірки чи гонці контакт фізично не може вказати на компанію іншого воркспейсу. Фільтр списку `companyId` додатково обмежений `company: { is: scoped(ws) }` → чужа/видалена дає порожню сторінку. PATCH: 404 контакта має пріоритет над 404 компанії (BR18), тобто чужий `:id` не дає дізнатися про компанію. |
| `withCompanies` | Один пакетний запит `company.findMany({ ...scoped(ws), id: { in } })`: чужі й видалені компанії не завантажуються → `company: null`, ім'я не витікає. Гонка create/PATCH vs soft delete компанії (AC8.9/AC3.23) дає лише `company: null` — прийнято в spec/design, крос-тенантних наслідків немає. |
| Email-409 як оракул | Партіальний unique-індекс `WHERE deleted_at IS NULL` → 409 виникає лише проти **активних** контактів, які member і так бачить (список/`email=`). Контакти в корзині email не займають, тому member не може через 409 дізнатися email видаленого (невидимого йому) контакта. 409 на restore доступний лише admin+, який бачить корзину. Тіло 409 — фіксований текст без id/даних конфліктуючого запису. У різних воркспейсах дублікати дозволені → крос-тенантного оракула немає. |
| Мапінг P2002 | `isUniqueViolation(err, 'contacts_workspace_id_email_active_key')` — лише P2002 з точною назвою індексу; будь-який інший P2002/P2003/не-Prisma помилка перекидається (500, деталі лише в лог). Покрито unit (`prisma-errors.spec.ts`) і int (AC1.32, 3.22, 6.12). |
| Ролі | `DELETE` і `POST /restore` — `@MinRole('admin')` (guard бере найсуворішу з handler/class); корзина `deleted=only` — перевірка `hasRole(ctx.role,'admin')` у сервісі (після Zod → спершу 400, потім 403). GET/POST/PATCH — будь-який member (за spec). Restore/delete працюють лише з відповідного стану (`scoped(…,'deleted')`/`'active'`), PATCH видаленого → 404, «воскресіння» неможливе. |
| Mass assignment | `z.object` відкидає `id`, `workspaceId`, `company`, `createdAt`, `updatedAt`, `deletedAt`; `create` складає `data` явно; `update` копіює лише ключі з whitelist `UPDATABLE`. `SELECT` явний — `workspaceId` у відповідь не потрапляє. |
| LIKE / `q` | `escapeLike` (`\ % _`) застосовано до `contains`, `startsWith`, `endsWith`, у т.ч. до обох половин повного імені (`nameOrEmailMatches`). `email=` — рівність по citext, без шаблонів. Sort — `z.enum` whitelist. |
| Ліміти | Тіла: глобальний ліміт 100 KB; поля — `plainText` з сирим bound `4×max` до trim, Cc/Cf заборонені; `Email` max 320 сирих / 254 після нормалізації (той самий валідатор, що в auth); `q` ≤100, `email=` ≤320 code points; `limit` ≤100, `offset` ≤1e6; повторені параметри → 400. `statement_timeout` 10 s. |
| PII у логах/помилках | Нових логів немає; `AllExceptionsFilter` логує лише stack не-HTTP помилок (повідомлення Prisma P2002/P2003 містять назву обмеження, не значення). 400 називають поле, не значення; 404/409 — фіксовані тексти. |
| Міграція | Лише `CREATE TABLE`/`CREATE INDEX`/`ADD CONSTRAINT`, жодного `DROP`/`ALTER … TYPE`. FK на компанію `ON DELETE NO ACTION ON UPDATE NO ACTION` (Prisma-дефолт `SetNull` обнулив би й `workspace_id`); FK на workspace — `CASCADE` (як у companies). `@@unique([workspaceId, id])` на companies — ціль складеного FK. |
| Залежності | `pnpm audit --prod` — No known vulnerabilities found. |

## Знахідки

| # | Severity | Місце | Опис | Сценарій | Рекомендація |
|---|---|---|---|---|---|
| 1 | minor (carry-over CRM-007 #2) | `apps/api/src/contacts/contacts.service.ts:69-79, 98-112, 115` | Немає квоти/rate limit на не-auth ендпойнтах; тепер це ресурс із PII і `q`, що розгортається в `3 + (кількість пробілів)` ILIKE-гілок (q зі 100 символів `"a a a …"` → ~52 гілки × `findMany` + `count`, seq scan у межах воркспейсу). | Скомпрометований member масово створює контакти (~20 KB notes) або шле паралельні `GET ?q=a a a …` → навантаження на спільну БД; обмежено `statement_timeout` 10 s і власним тенантом. Масове вивантаження PII (`limit=100`, пагінація) теж нічим не стримується — але member легітимно має доступ до всіх контактів. | Той самий окремий тікет, що й для CRM-007 #2: глобальний `@nestjs/throttler` на мутації/списки, квота записів; за бажання — обмежити кількість пробілів у `q` (напр. схлопувати повторні пробіли або ≤ 10 токенів). |
| 2 | nit | `apps/api/src/contacts/contacts.schemas.ts:69` (`email=` у query) | Email-фільтр передається в URL (`GET …/contacts?email=…`), а `AllExceptionsFilter` повертає `path: req.url`. | PII потрапляє в access-логи reverse proxy/LB, історію браузера й `Referer` — не в логи самого API. Реального витоку зараз немає (access-логування API відсутнє). | При додаванні access-логів/APM — редагувати query string (`email`, `q`); як варіант на майбутнє — пошук через тіло POST. |
| 3 | nit (carry-over CRM-007 #3, #5) | `contacts.service.ts:22-34` (`SELECT` списку), `contacts.schemas.ts` | Список віддає `notes` (до ~20 KB) × 100; імена/notes з `= + - @` приймаються (CSV-injection при майбутньому експорті). | Ампліфікація трафіку; formula injection лише при експорті. | Без змін у цьому PR; врахувати в тікеті експорту/оптимізації списку. |
| 4 | nit | `apps/api/prisma/migrations/20261214025213_add_contacts/migration.sql:41` | `CREATE UNIQUE INDEX companies_workspace_id_id_key` без `CONCURRENTLY` блокує записи в `companies` на час побудови. | На поточних обсягах — мілісекунди; на великій таблиці в проді — короткий простій записів компаній (доступність, не конфіденційність). | Прийнятно зараз (Prisma migrate у транзакції); зафіксувати практику для майбутніх індексів на великих таблицях. |

Blocker: 0 · major: 0 · minor: 1 · nit: 3.

## Перевірки

- `pnpm --filter @crm/api exec vitest run src` — 30 файлів, 773 passed.
- `pnpm typecheck` — exit 0; `pnpm --filter @crm/api lint` (oxlint type-aware) — exit 0.
- `pnpm audit --prod` — No known vulnerabilities found.
- Ручний огляд: сервіс/контролер/схеми контактів, `prisma-errors.ts`, `email.ts`, `soft-delete.ts`, `escape-like.ts`, `text.ts`, `pagination.ts`, `all-exceptions.filter.ts`, guard ролей, `prisma-fake.ts`, schema.prisma, міграція, ADR 0007, spec BR3/BR8, design Q2.
- Не запускались: e2e, integration (I1/I2), сервер — паралельно QA. Коректність форми `meta.driverAdapterError…index` для 409 (R1) підтверджується лише int/e2e (AC1.15, AC1.32) — якщо вони впадуть, наслідок — 500 замість 409, не витік.

## Вердикт: APPROVED

Блокерів і major немає. Ізоляція воркспейсів (усі запити через `scoped()`, включно з делегатом компаній), T5 (сервісна перевірка + складений FK), відсутність оракула через email-409 і 404 компанії, точковий мапінг P2002, ролі на delete/restore/корзині, mass assignment, LIKE-екранування повного імені, ліміти й міграція — коректні та покриті тестами. Minor #1 — у вже наявний тікет rate limiting/квот.
