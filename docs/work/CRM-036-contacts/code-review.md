# CRM-036 — Code review

- **Рев'юер:** @code-reviewer, 2026-12-14
- **PR:** #12, гілка `feature/CRM-036-contacts`, head `518bf7b`; diff `origin/main...518bf7b` — 39 файлів, +4139/−63 (≈ 460 рядків продакшн-коду, решта — тести, міграція, документація)
- **Вхід:** `spec.md` (AC1.12 узгоджено з BR2 у `518bf7b`), `design.md`, `log.md` (відхилення бекенду), ADR 0006 (amendment), ADR 0007, `docs/work/CRM-007-contacts-companies/code-review.md`
- **Перевірки (локально, з кореня):** `pnpm build` ✅, `pnpm typecheck` ✅, `pnpm lint` ✅ (0 warnings), `pnpm test` ✅ 856/856 (34 файли). `test:e2e`/інтеграційні не запускав (паралельно QA) — за log.md бекенду 607 + 1 todo, I1 тричі поспіль стабільно.

## Вердикт: **APPROVED** (approve)

Blocker/major немає. 2 minor (обидва — у тестовому сторожі S0, не в продакшн-коді) і 7 nit — не блокують. Minor №1 — 1 рядок, варто виправити до merge; minor №2 — до CRM-037 (угоди скопіюють шаблон).

## Що добре

- **Точна відповідність design.md.** Шість маршрутів, ролі, коди, порядок перевірок (401 → 404 W → 403 → 404 malformed → 400 → 403 корзини → 404 Contact → 404 Company → 409), Zod-схеми — один в один із §2.2/§4.1/§4.2. `UuidField` за правилом pipe (`isUuidShaped`) + lower-case, `companyId=` → 400, `prefault({})`, `UPDATABLE.join` у повідомленні (урок N3/№5 CRM-007). Тихого розширення скоупу немає.
- **ADR 0007 реалізовано чисто.** Складений FK `(workspace_id, company_id) → companies(workspace_id, id)` NO ACTION + `Company @@unique([workspaceId, id])`; активність компанії — scoped `findFirst` перед записом без lock/транзакцій; `withCompanies` — рівно один scoped `company.findMany` на сторінку, 0 id → без запиту, видалена/чужа компанія не завантажується взагалі (BR13 тримається конструкцією). Relation `select` свідомо не використано (CRM-027).
- **409 як інваріант БД, а не read-then-write.** `isUniqueViolation` — маленька, задокументована (чому `meta.target` немає), fail-closed (будь-яка інша форма → false → rethrow → 500 як сигнал бага); мапінг лише для `CONTACT_EMAIL_UNIQUE`, U1 покриває інший індекс/P2003/без meta/не-Prisma. Точки мапінгу — create/update/restore.
- **`update` (§4.2).** Порядок 404 Contact → 404 Company → 409 без транзакції: lookup контакта лише на шляху помилки компанії; `data` з whitelist і лише присутніх ключів; `companyId: null` відв'язує без lookup; D7 (повторна перевірка того ж `companyId`) — тест.
- **`nameOrEmailMatches`** — коректна заміна генерованої колонки: гілка на кожен пробіл, `escapeLike` на кожному фрагменті, unit на 0/1/2 підряд пробіли та екранування.
- **Повторне використання.** `scoped`, `pageOf`/`PaginationQuery`, `plainText`/`queryText`, `escapeLike`, `hasRole`, `UuidOrNotFoundPipe`, `normalizeEmail`; `Email` перенесено в `common/email.ts` дослівно (auth тепер імпортує, а не копія — BR2). Модуль компаній не імпортується (немає циклу на майбутнє).
- **Шари.** Контролер — декоратори + делегування, `@Param` перед `@Body`; Prisma лише в сервісі; `ContactsModule` провайдить guard локально, як companies.
- **S0 зроблено як просили CRM-007 (№3, N2, N3).** Окремий коміт `aac59fc` без коду контактів (AC0.8). `guardedPrisma` справді закриває «новий делегат проходить мовчки»: Proxy по всьому `PrismaService`, незаявлене свойство/`$transaction`/`$queryRaw` → throw, `then`/Symbol → `undefined` (не thenable, друкується); незаявлений метод делегата → throw замість `undefined`; один журнал для всіх моделей; помилки через `throw` з `label`+модель+метод (H1 перевіряє `toThrow(/…/)`, 28 тестів, кожне порушення AC0.4). Companies переведено без зміни очікувань.
- **`source-hygiene.spec.ts`** — без залежностей, регексп записано лише escape-ами, вивід `path:line:col U+XXXX (Cat)`, самоперевірка позитивів і негативів (кирилиця, емодзі без ZWJ, `\t`). Обґрунтування «не oxlint» у design переконливе.
- **Міграція = schema.prisma.** Порівняв рядок за рядком: таблиця, 6 індексів, частковий unique з `WHERE ("deleted_at" IS NULL)` і явним ім'ям, `companies_workspace_id_id_key` створюється **до** складеного FK, FK workspace CASCADE, складений FK NO ACTION/NO ACTION, ручні `COLLATE "und-x-icu"` на трьох колонках (включно з `CITEXT`), жодних DROP. Коментар у схемі пояснює все, чого не бачить drift (колації, заборона `workspaceId_email`, чому `NoAction`). I2 перевіряє саме це.
- **Тести гонок** (I1, 10 сценаріїв) — асерти детерміновані для будь-якого інтерлівінгу: класифікація за типом винятку, «будь-що інше = провал» (`onlyHttp`), перевірка стану БД після кожного раунду; AC3.21 одразу з еталонним асертом з CRM-007 №2 (`fulfilled ⇒ P${i}`, інакше `X`). Варіанти регістру/пробілів email — через `CreateContactBody.parse`, тобто реальна нормалізація.
- **Swagger/README.** 409 для create/patch/restore, `@ApiParam` з `format: uuid`, тест `/docs-json` на 6 операцій і відсутність зайвих. README «Contacts» — короткий і точний (unique серед активних, 404 для чужої/видаленої компанії, `company: null` після видалення компанії).
- **Конвенції.** ESM `.js` в усіх відносних імпортах (перевірено grep по diff), `vi.fn()`, без `.only/.skip/jest.`; `it.todo` T5 у companies-isolation замінено реальним тестом. Нових залежностей немає (лише preview `partialIndexes`).
- **Відхилення бекенду обґрунтовані:** AC1.12 (не-ASCII local part → 400) тепер узгоджено зі спекою; додаткове покриття шляху помилки компанії в update; U2 без окремого файлу — валідатор покритий auth- і contacts-тестами.

## Знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| 1 | minor | `apps/api/src/contacts/contacts.service.spec.ts:51-54` | Сторож-кейс «update with companyId (company error path)» робить `.catch(() => undefined)` — ковтає **будь-який** виняток, зокрема `Unexpected prisma.<x> access` / `Unexpected prisma.contact.<m> call`, які кидає сам `guardedPrisma`. Якщо на шляху помилки з'явиться звернення до незаявленого делегата чи методу, `expectScopedCalls` перевірить лише вже записані виклики (журнал непорожній) — і тест пройде. Саме той сценарій, від якого S0 мав захищати (AC0.3c) | `await expect(s.update(member, ID, { companyId: CO })).rejects.toEqual(new NotFoundException('Company not found'));` |
| 2 | minor (шаблон) | `apps/api/test/support/prisma-fake.ts:80-101` | `expectScopedCalls` дивиться лише на `where`/`data` верхнього рівня. Relation-читання в `select`/`include` (напр. `select: { company: { select: { name: true } } }`) і вкладені relation-фільтри (`company: { is: { deletedAt: null } }` без `workspaceId`) проходять сторож. Саме relation select design відкинув (S5: тягне `name` видаленої компанії, неявна транзакція), і ADR 0007 робить його шаблоном для CRM-037..039 — регрес «перейшли на include» сторож не помітить. Наслідок обмежений (складений FK не дає чужого воркспейсу), тому не major | Додати в `expectScopedCalls`: `include` заборонено; кожне значення `select` має бути `true` (плоский select) — з кейсами в H1. Вкладені relation-фільтри — або так само вимагати `workspaceId`+`deletedAt` для `*.is`, або хоча б задокументувати обмеження в JSDoc |
| 3 | nit | `apps/api/test/integration/contacts-concurrency.int-spec.ts:98-115, 162-182` | AC3.23/AC8.9: асерти коректні для будь-якого інтерлівінгу, але критичне вікно «перевірка компанії пройшла → компанію видалено → запис» не форсоване — яка гілка виконалась, залежить від планувальника. Шлях «201 + `company: null` без P2003» доведено опосередковано (I2: FK на soft-deleted компанію OK; e2e S8) | За бажання — детермінований кейс: обгорнути `prisma.company.findFirst` так, щоб після його резолву виконувався `companies.remove`, і перевірити 201/200 з `company: null` |
| 4 | nit | `apps/api/test/support/prisma-fake.ts:23-25` | «`results` читаються під час виклику» стосується лише **значень**: набір методів фіксується `Object.keys(results)` при створенні; ключ, доданий у `results` після `setup()`, дасть `Unexpected … call`. Fail-closed, але неочевидно | Одне речення в JSDoc |
| 5 | nit | `apps/api/src/contacts/contacts.service.spec.ts:61-63` | Налаштування таблиці сторожа: для `list` виставляється `updateManyAndReturn` (не викликається); `create with companyId` повертає рядок без `companyId`, тож `withCompanies` у create під сторожем не проходить (покрито через list) | `if (name.includes('companyId')) contact.create = withCo(CO)`; прибрати зайве для `list` |
| 6 | nit | `apps/api/test/companies-isolation.e2e-spec.ts:144,149` | Дві пари `prisma.contact.findMany({ where: { workspaceId }, orderBy: { id: 'asc' } })` дублюють новий `snapshotContacts` | `await Promise.all([snapshotContacts(prisma, fx.A.id), snapshotContacts(prisma, fx.B.id)])` |
| 7 | nit | `apps/api/src/contacts/contacts.controller.ts:44` | Класовий `@ApiNotFoundResponse` «…or company not found» застосовується й до GET/DELETE/restore, де 404 компанії неможливий | Класовий — «Workspace/contact not found», `company not found` — на POST/PATCH |
| 8 | nit | історія комітів `1380760`, `518bf7b` | `wip(api): contacts backend in progress` містить увесь код контактів, а `feat(api): contacts CRUD …` — лише docs. Для squash-merge неважливо; для rebase/bisect заголовки вводять в оману | Squash-merge з заголовком `feat(api): contacts … [CRM-036]` або reword |
| 9 | nit | `apps/api/test/unit/source-hygiene.spec.ts:56` | Сканує лише `.ts`; `migration.sql`, `schema.prisma`, `docs/**/*.md` — ні (відомо з log.md) | Ок для AC0.5; за бажання розширити на `.sql`/`.prisma` |

## Відповідність AC/design — вибірково

| Що | Стан |
| --- | --- |
| AC0.1–0.4 хелпери + самоперевірка | ✅ H1 (28) — кожне порушення AC0.4 окремим кейсом |
| AC0.5 `\uXXXX` + автоперевірка | ✅ H2 + 5 файлів; скан зелений |
| AC0.6 / AC0.9 | ✅ companies на хелперах; contacts — рівно `contact` + `company` (з застереженням №1) |
| AC0.8 S0 першим комітом | ✅ `aac59fc`, unit 692 ≥ 653 |
| AC1.12 vs BR2 | ✅ спеку виправлено в `518bf7b`, тест фіксує 400 для не-ASCII local part |
| AC1.15/3.22/6.12 409 лише для `CONTACT_EMAIL_UNIQUE` | ✅ U1, U4 (інший P2002/P2003 → rethrow) |
| AC3.14/3.15 порядок 404 | ✅ U4 + e2e |
| AC4.26 company без N+1 | ✅ U4: один `company.findMany`, 0 id → без запиту |
| AC7.5 T5 / AC8.10 SQL-інваріант | ✅ E2 + `afterAll` запит на «висячі»/крос-воркспейсні посилання; I2 23503 |
| AC7.16 Swagger | ✅ `/docs-json` тест |
| Міграція ↔ schema.prisma ↔ design §3 | ✅ збігаються; drift за log.md порожній |

## Наступний крок
@orchestrator: minor №1 бажано виправити тим самим PR (1 рядок, re-review не потрібен — достатньо зеленого `pnpm test`); minor №2 — у CRM-037 до копіювання шаблону (або окремим S-тікетом); nit — на розсуд.
