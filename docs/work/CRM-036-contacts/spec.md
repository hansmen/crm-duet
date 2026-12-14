# CRM-036: Контакти (другий CRM-зріз M7) — Specification

- **Автор:** @business-analyst, 2026-12-14
- **Вхід:** `docs/work/CRM-007-contacts-companies/{brief,spec,design,handoff}.md` (брифу CRM-036 відповідає розділ «Скоуп CRM-036»), ADR 0004, 0005, 0006, `docs/work/CRM-005-auth/spec.md` (BR2 email), `src/companies/*`, `src/common/{text,escape-like,soft-delete,pagination,normalize-email,code-points,uuid-or-not-found.pipe}.ts`, `test/support/{tenancy,soft-delete}.ts`, скіл `tenant-isolation` (T1–T10)
- **Наступний етап:** @solution-architect (`design.md`)
- **Скоуп:** ресурс **контактів** і зв'язок контакт→компанія (та сама воркспейс, активна компанія). Перший крок PR — борг CRM-007 (S0). Угоди/задачі/активності — CRM-037..039.

> **Прийняті дефолти PM (brief CRM-007, «Скоуп CRM-036»):** member створює/редагує, видаляє й відновлює admin+; без hard delete/purge; email унікальний серед активних контактів воркспейсу (409, включно з restore), контакт без email дозволений; soft delete компанії не каскадується на контакти (`company: null`, після restore компанії зв'язок знову видно). У цій спеці вони не переглядаються.
>
> **Позначення маршрутів.** `W` — воркспейс, де викликач член; база `/v1/workspaces/:workspaceId/contacts` (ADR 0004). Помилки — формат `AllExceptionsFilter` (`{ statusCode, error, message, path, timestamp }`; `message` для 400 — масив рядків, кожен починається з назви поля). **Порядок перевірок** (як у CRM-007/CRM-032): 401 → 404 (воркспейс, guard) → 403 (`@MinRole`, guard) → 404 (невалідний `:contactId`, pipe) → 400 (тіло/query) → 403 за значенням query (`deleted=only`, сервіс) → 404 `Contact not found` (запис не в потрібному стані) → 404 `Company not found` (`companyId` з тіла) → 409 (конфлікт email).
>
> **Невидимі символи в цьому документі** записано escape-ами (`\u200B`), а не буквально; саме так вони мають бути записані в тестах (S0, AC0.5).

## Глосарій

| Термін | Значення |
| --- | --- |
| **Workspace / Member / Роль** | Як у CRM-006: тенант; членство з роллю `owner` > `admin` > `member`; роль лише з БД на кожному запиті. |
| **Contact (контакт)** | Людина (клієнт/партнер/лід) у спільній базі воркспейсу. Належить рівно одному воркспейсу; може бути пов'язана з **однією** компанією цього ж воркспейсу або ні. |
| **Активний контакт** | `deletedAt = null`. Видимий у списку, `GET`, `PATCH`; бере участь в унікальності email. |
| **Видалений контакт (корзина)** | `deletedAt ≠ null`. Невидимий на всіх звичайних read-шляхах; доступний лише в `GET ...?deleted=only` і через restore; **не** займає email. |
| **Корзина** | `GET .../contacts?deleted=only` (admin+). |
| **Зв'язок із компанією** | `companyId` — посилання на компанію того ж воркспейсу (багато контактів → одна компанія, кожен контакт — максимум одна компанія). Компанія в контакті — лише `{ id, name }`. |
| **Видима компанія** | Компанія, що активна (`deletedAt = null`) у воркспейсі контакта. Якщо компанія видалена, контакт **зберігає** `companyId`, але для читання вважається «без видимої компанії»: `company: null`. |
| **Нормалізований email** | `normalizeEmail()` (`trim` + `toLowerCase()`; крапки, `+tag`, IDN не чіпаються) — те саме, що для `users.email` (CRM-004 BR2, CRM-005 BR2). |
| **Not found (контакта)** | Єдина 404-відповідь `Contact not found` для: невалідного id, неіснуючого, чужого воркспейсу, видаленого (де запис має бути активним), активного (restore). Нерозрізнювані. |
| **Not found (компанії)** | `Company not found` для `companyId` з тіла/query, який не є активною компанією цього воркспейсу (неіснуюча, чужа, видалена). Те саме повідомлення й тіло, що в ресурсі компаній. |
| **Deal, Pipeline, Stage, Task, Activity** | Поза скоупом (CRM-037..039). |

## Ролі

`owner`, `admin`, `member` у W; **не-член**; **анонім**. Ті самі правила, що для компаній (admin і owner рівні).

| Дія | member | admin | owner | не-член / невідомий W | анонім |
| --- | --- | --- | --- | --- | --- |
| list (активні), get | ✓ | ✓ | ✓ | 404 `Workspace not found` | 401 |
| create, update (у т.ч. зміна/зняття `companyId`) | ✓ | ✓ | ✓ | 404 `Workspace not found` | 401 |
| delete (soft) | 403 | ✓ | ✓ | 404 `Workspace not found` | 401 |
| restore | 403 | ✓ | ✓ | 404 `Workspace not found` | 401 |
| list `deleted=only` (корзина) | 403 | ✓ | ✓ | 404 `Workspace not found` | 401 |

## Відповідь контакта (`ContactView`)

Рівно ключі: `id` (uuid), `firstName` (string), `lastName` (string | null), `email` (string | null, нормалізований), `phone` (string | null), `jobTitle` (string | null), `notes` (string | null), `companyId` (uuid | null), `company` (`{ id, name }` | null), `createdAt`, `updatedAt` (ISO-8601), `deletedAt` (ISO-8601 | null). Без `workspaceId`. Інваріанти: `company` ≠ null ⇒ `company.id === companyId` і компанія активна; `companyId` = null ⇒ `company` = null; **видалена компанія ⇒ `companyId` зберігається, `company: null`**. Однакова форма для create/get/update/restore і елементів списку (BR13).

---

## Stories

### S0. Борг CRM-007 (перший крок PR, до коду контактів)
Як розробник, я хочу винести повторюване сторож-тестування в спільні хелпери й прибрати невидимі символи з тестів, щоб ресурси CRM-036..039 копіювали перевірений шаблон, а тести можна було читати очима й ревьюити.

Джерело: `docs/work/CRM-007-contacts-companies/handoff.md` («Відкладено»): code review minor 3, security nit 4, re-review N2, N3. Це **не** змінює поведінку API; змінюється лише тестова інфраструктура й документація.

**Acceptance criteria**
- AC0.1 (спільний `recordingDelegate`) Given локальний `setup()` із записуючою підробкою делегата в `companies.service.spec.ts` When його замінено на спільний хелпер `recordingDelegate(results)` (одне місце в тестовій підтримці, що імпортується і companies-, і contacts-спеками) Then хелпер повертає делегат, у якому кожен метод із `results` — `vi.fn`, що записує `{ model, method, args }` і повертає значення з `results`; метод, якого немає в `results`, при виклику **кидає** помилку з назвою моделі й методу (а не повертає `undefined`).
- AC0.2 (спільний `expectScopedCalls`) Given записані виклики When `expectScopedCalls(calls, workspaceId, label)` Then для кожного виклику: (a) `create`/`createMany`: `data.workspaceId === workspaceId` і `data` не містить `deletedAt`; (b) решта методів: `where.workspaceId === workspaceId` **і** `where` має ключ `deletedAt` зі значенням `null` або `{ not: null }`; (c) `findUnique`, `findUniqueOrThrow`, `upsert`, `delete`, `deleteMany` заборонені (провал із назвою методу); (d) повідомлення про провал містить `label` (назву операції) і метод. Поведінка еквівалентна поточному inline-циклу в `CompaniesService soft-delete guard`.
- AC0.3 (Proxy-сторож по всіх делегатах) Given тест сервісу When PrismaService підробляється через `guardedPrisma(delegates, { allow })` — `Proxy`, що огортає весь об'єкт Prisma Then (a) звернення до будь-якого свойства, якого немає в `delegates` і `allow` (наприклад, `prisma.company` у тесті контактів, `prisma.$transaction`, `prisma.$queryRaw`, `prisma.membership`), **кидає** `Unexpected prisma.<name> access`; (b) записи всіх делегатів потрапляють в один журнал викликів із полем `model`, тож `expectScopedCalls` перевіряє **усі** виклики сервісу, зокрема виклик до `company` з сервісу контактів; (c) нова модель soft-delete-ресурсу, додана сервісом без оновлення тесту, ламає тест, а не проходить мовчки.
- AC0.4 (самоперевірка хелперів) Given `*.spec.ts` самих хелперів Then тест доводить, що вони **ловлять** порушення: виклик без `workspaceId`; виклик без ключа `deletedAt`; `deletedAt: undefined`; `findUnique`; звернення до незаявленого делегата; `create` з `deletedAt` у `data`; виклик методу без значення в `results`. Кожне порушення → провал хелпера з читабельним повідомленням (перевіряється `expect(() => …).toThrow(...)`).
- AC0.5 (`\uXXXX` замість буквальних невидимих символів) Given `src/companies/companies.schemas.spec.ts` і `test/companies.e2e-spec.ts` (а також, за тим самим сканом, `src/workspaces/workspaces.schemas.spec.ts`, `test/workspaces.e2e-spec.ts`, `src/common/normalize-email.spec.ts`) When їх переглянуто Then жодного буквального символа категорій `\p{Cf}` (ZWSP, ZWJ, ZWNJ, LRM/RLM, BOM, bidi-керування, soft hyphen, word joiner) і `\p{Zs}` крім U+0020 (NBSP, U+2000–200A, U+3000 тощо), а також Cc крім `\n`/`\t` форматування файла; такі значення записано як `\uXXXX` (для рядків, що виходять за BMP, — `\u{…}`); значення рядків після парсингу **ідентичні** попереднім (ті самі assert-значення; кількість тестів не зменшилась). Перевірка автоматизована (unit-тест «source hygiene», що скануює `src/**/*.spec.ts` і `test/**/*.ts` регулярним виразом з `\p{Cf}`/`\p{Zs}`, або правило лінтера — вибір architect) і падає, якщо з'явиться буквальний невидимий символ. Видимі емодзі та кирилиця дозволені.
- AC0.6 (companies переведено на хелпери) Given `companies.service.spec.ts` When перероблено Then тест `soft-delete guard` викликає `guardedPrisma` + `expectScopedCalls` для всіх 8 операцій; решта тестів сервісу компаній проходять без зміни очікувань.
- AC0.7 (design.md CRM-007, N3) Given `docs/work/CRM-007-contacts-companies/design.md` Then фрагмент `UpdateCompanyBody` приведено у відповідність до реального коду (`companies.schemas.ts`). Лише документація.
- AC0.8 (порядок і чистота кроку) Given PR CRM-036 Then S0 — перший(і) коміт(и) гілки, **до** будь-якого коду контактів; після нього `build`, `typecheck`, `lint`, `test`, `test:e2e`, `db:drift` зелені з тією самою кількістю тестів компаній (653 unit / 479 e2e + todo — не менше).
- AC0.9 (контакти користуються хелперами) Given `contacts.service.spec.ts` Then сторож-тест контактів побудований лише на `guardedPrisma`/`expectScopedCalls`/`recordingDelegate` (локальних копій немає); `guardedPrisma` для сервісу контактів дозволяє рівно делегати `contact` і `company`.

### S1. Створення контакта
Як member/admin/owner воркспейсу, я хочу додати контакт з ім'ям, контактними даними й (за потреби) компанією, щоб вести базу людей.

**Acceptance criteria** (`POST /v1/workspaces/W/contacts`, body `{ firstName, lastName?, email?, phone?, jobTitle?, notes?, companyId? }`)
- AC1.1 (happy, мінімум) Given member W When `POST { "firstName": "Олена" }` Then 201, `ContactView`: `firstName: "Олена"`, `lastName/email/phone/jobTitle/notes/companyId/company: null`, `deletedAt: null`, `id` — uuid, `createdAt` = `updatedAt` ≈ now; у БД рівно 1 новий рядок із `workspace_id = W`.
- AC1.2 (happy, усі поля, з компанією) Given активна компанія C у W (`name: "Acme"`), admin When `POST { "firstName": "Олена", "lastName": "Коваль", "email": "Olena.Koval+crm@Acme.TEST", "phone": "+380 (44) 123-45-67 ext. 2", "jobTitle": "CTO", "notes": "Рядок 1\nРядок 2", "companyId": "<C>" }` Then 201; `email = "olena.koval+crm@acme.test"` (BR2), `companyId = C`, `company = { id: C, name: "Acme" }`, решта поля дослівно (після trim, BR1/BR4–BR6).
- AC1.3 (ролі) Given member, admin, owner When кожен створює контакт Then 201 для всіх трьох.
- AC1.4 (trim) Given `firstName: "  Олена \t"`, `lastName: " Коваль\n"`, `jobTitle`, `phone`, `notes`, `email: "  A@B.test  "` When create Then 201, значення обрізано (`"Олена"`, `"Коваль"`, `"a@b.test"`); внутрішні пробіли не змінюються (`"Anna  Maria"` лишається).
- AC1.5 (межі firstName, 400/201) Given `firstName` після trim: 0 символів (`""`, `"   "`, `"\t\n"`, `"\u3000"`, `"\u00A0"`) → 400; 1 символ → 201; 100 code points → 201; 101 → 400; `"😀".repeat(100)` → 201, `"😀".repeat(101)` → 400 (довжина в Unicode code points). 400: `message` містить `firstName`; нового рядка немає.
- AC1.6 (тип/відсутність firstName, 400) Given тіло `{}`, порожнє, не-JSON, `{ "firstName": null }`, `{ "firstName": 123 }`, `{ "firstName": ["a"] }`, `{ "firstName": {} }`, `{ "lastName": "Коваль" }` (без firstName) Then 400, `message` містить `firstName`; нових рядків немає.
- AC1.7 (керуючі та невидимі символи, 400) Given `firstName`, `lastName`, `jobTitle` містять усередині `\u0000`, `\n`, `\r`, `\t` (Cc) або символ Cf, крім ZWJ/ZWNJ (`\u200B`, `\u2060`, `\uFEFF` усередині, `\u202E`, `\u2066`, `\u200E`, `\u200F`, `\u00AD`) Then 400, `message` містить назву поля; не 500, нових рядків немає. Крайні пробільні символи (`\u00A0`, `\uFEFF`, `\n`) обрізає trim (AC1.4), а не помилка.
- AC1.8 (ZWJ/ZWNJ дозволені) Given `firstName: "می\u200Cخواهم"` (ZWNJ) і `lastName: "👩\u200D💻"` (ZWJ) When create Then 201, значення збережено дослівно.
- AC1.9 (unicode і спецсимволи дослівно) Given `firstName` ∈ {`"Ґалина"`, `"Zoë"`, `"李"`, `"<script>alert(1)</script>"`, `"'; DROP TABLE contacts;--"`} When create Then 201, повернуто й збережено дослівно (без екранування, санітизації, зміни регістру, Unicode-нормалізації); таблиця ціла.
- AC1.10 (lastName необов'язкове) Given `lastName` `"Коваль"` → 201; 100 code points → 201; 101 → 400; `""`/`"   "` → 400; Cc/Cf (крім ZWJ/ZWNJ) → 400; `123`/`[]` → 400; `null` → 201 (`lastName: null`). `message` містить `lastName`.
- AC1.11 (дублікати імен дозволені) Given у W є «Олена Коваль» When create «Олена Коваль» (з іншим email або без) ще раз Then 201, різні `id` (ім'я не унікальне, BR2).
- AC1.12 (email, валідні й нормалізація) Given `email` ∈ {`"a@b.test"`, `"  John.Doe+crm@ACME.test  "`, `"a@b.co"`, рядок 254 символи (після нормалізації)} When create Then 201; повернуто нормалізований (`"john.doe+crm@acme.test"`); крапки й `+tag` збережено; у БД лежить нормалізоване значення. *(Fix round: приклад `ÉLODIE@Example.TEST` прибрано — за BR2 використовується той самий ASCII-валідатор, що в реєстрації; не-ASCII local part → 400, узгоджено з auth. Розширення на EAI — окремий тікет за потреби.)*
- AC1.13 (email, невалідні, 400) Given `email` ∈ {`""`, `"   "`, `"acme.test"`, `"a@"`, `"@b.test"`, `"a b@c.test"`, `"a@b"` (за правилом того ж валідатора, що в auth), `"a@b.test\u0000"`, `"a@b.test, c@d.test"`, 255 символів після нормалізації, рядок > 320 до trim, `123`, `["a@b.test"]`, `{}`} Then 400, `message` містить `email`; нового рядка немає. Формат перевіряється **після** нормалізації (BR2).
- AC1.14 (email: null/відсутній) Given `{ "firstName": "A", "email": null }` і `{ "firstName": "A" }` When create двічі й ще раз Then 201 кожного разу, `email: null`; кілька контактів без email у W допустимі (BR3).
- AC1.15 (унікальність email → 409) Given у W є активний контакт з `email = "a@b.test"` When create з `"a@b.test"`, `"A@B.TEST"`, `"  a@B.test "` Then 409 `Contact with this email already exists` (`statusCode: 409`, єдиний формат, без створення); кількість рядків не змінилась; повідомлення **не** містить id/імені існуючого контакта.
- AC1.16 (email вільний після видалення) Given контакт X з `a@b.test` видалений (S5) When create нового контакта з `a@b.test` Then 201 (видалений email не займає; обидва рядки існують).
- AC1.17 (email в іншому воркспейсі) Given активний контакт у W з `a@b.test` When create у `W2` (де викликач — член) з `a@b.test` Then 201 (унікальність у межах воркспейсу, BR3); відповіді 409 не розкривають наявність email в чужому воркспейсі.
- AC1.18 (phone) Given `phone` `"+380441234567"`, `"(044) 123-45-67"`, `"ext. 5 / ddi 12"`, `"abc"` → 201 (формат не перевіряється, BR4); 50 code points → 201; 51 → 400; `""`/`"   "` → 400; Cc/Cf (крім ZWJ/ZWNJ) → 400; не-рядок → 400. `message` містить `phone`.
- AC1.19 (jobTitle) Given `jobTitle` `"CTO"` → 201; 100 code points → 201; 101 → 400; `""`/`"   "` → 400; Cc/Cf → 400; не-рядок → 400. `message` містить `jobTitle`.
- AC1.20 (notes) Given `notes` 5000 code points → 201; 5001 → 400; `""`/`"   "` → 400; текст із `\n`, `\r\n`, `\t` усередині → 201 (дослівно); `\u0000` або інший Cc крім `\n`, `\r`, `\t`, або Cf (крім ZWJ/ZWNJ) → 400; не-рядок → 400. `message` містить `notes`. `<b>x</b>` зберігається дослівно (BR7).
- AC1.21 (null у create) Given `{ "firstName": "A", "lastName": null, "email": null, "phone": null, "jobTitle": null, "notes": null, "companyId": null }` Then 201, ці поля `null` (еквівалентно відсутнім). `{ "firstName": null }` — 400 (AC1.6).
- AC1.22 (companyId: невалідний формат, 400) Given `companyId` ∈ {`""`, `"abc"`, `"123"`, `"'; DROP TABLE companies;--"`, uuid із зайвим символом, `123`, `["<uuid>"]`, `{}`} Then 400, `message` містить `companyId`; нового рядка немає (рішення D6: формат — 400, на відміну від path-параметра).
- AC1.23 (companyId: активна компанія W) Given активна компанія C у W; `companyId` у верхньому регістрі Then 201; `companyId` у відповіді — канонічний нижній регістр; `company = { id, name }`. Те саме для admin/owner/member.
- AC1.24 (companyId: не знайдено → 404, нічого не створено; T5) Given `companyId` ∈ {uuid неіснуючої компанії, компанія воркспейсу B (викликач не член B і член B), **видалена** компанія W, видалена компанія B} When create у W Then 404 `Company not found` (однакове тіло без `path`/`timestamp` для всіх чотирьох); у БД **жодного** нового контакта; компанія B не змінена.
- AC1.25 (кілька помилок) Given `{ "firstName": "", "email": "x", "companyId": "z" }` Then 400, `message` містить `firstName`, `email` і `companyId`; нічого не створено. Помилки валідації (400) мають пріоритет над 404 компанії й 409.
- AC1.26 (порядок: 404 компанії перед 409) Given у W є активний контакт з `a@b.test` і `companyId` чужої/неіснуючої компанії When create з `a@b.test` і цим `companyId` Then 404 `Company not found` (не 409); нічого не створено.
- AC1.27 (mass assignment, T6) Given тіло `{ "firstName": "X", "id": "<uuid>", "workspaceId": "<uuid WB>", "deletedAt": "2000-01-01T00:00:00Z", "createdAt": "2000-01-01T00:00:00Z", "updatedAt": "2000-01-01T00:00:00Z", "company": { "id": "<cB>", "name": "Hack" }, "role": "owner", "foo": 1 }` When create у W Then 201; `id` згенеровано сервером, `createdAt`/`updatedAt` ≈ now, `deletedAt: null` (контакт активний і видимий у списку), запис у W (не в WB), `companyId: null`, `company: null` (об'єкт `company` у тілі ігнорується); `foo` ігнорується; відповідь без `foo`/`workspaceId`.
- AC1.28 (workspaceId лише з шляху) Given `?workspaceId=<uuid WB>` у query і/або заголовок `X-Workspace-Id: <uuid WB>` When create у W Then запис створено у W; WB не змінено.
- AC1.29 (auth) Given немає cookie / сміттєва / прострочена / відкликана (після logout) сесія When `POST` Then 401 (без створення).
- AC1.30 (не-член) Given користувач не член W (або W неіснуючий/невалідний) When `POST` з валідним і з невалідним тілом Then 404 `Workspace not found` (однаково); нічого не створено.
- AC1.31 (розмір тіла) Given body > 100 KB When create Then 413 (глобальне обмеження); нічого не створено.
- AC1.32 (гонка create з тим самим email, int) Given у W немає контакта з `race@b.test` When одночасно (≥ 5 паралельних запитів, також у варіантах `race@b.test` / `RACE@B.TEST` / ` race@b.test `) `POST` з цим email Then **рівно один** 201, решта 409 `Contact with this email already exists`; жодного 500; у БД рівно один активний контакт із цим email (БД-інваріант, а не перевірка «прочитати, потім записати»). Повторювати ≥ 10 разів.
- AC1.33 (гонка create без email) Given ≥ 5 паралельних `POST` без `email` Then усі 201, рівно N нових рядків (відсутність email не створює конфлікту).

### S2. Перегляд контакта
Як член воркспейсу, я хочу відкрити контакт за id, щоб побачити його дані й компанію.

**Acceptance criteria** (`GET /v1/workspaces/W/contacts/:contactId`)
- AC2.1 (happy) Given активний контакт X у W (з активною компанією), будь-яка роль When `GET` Then 200, `ContactView` зі значеннями з БД (рівно ключі BR13), `deletedAt: null`, `company = { id, name }`.
- AC2.2 (без компанії) Given X без `companyId` Then 200, `companyId: null`, `company: null`.
- AC2.3 (id у різному регістрі) Given uuid X у верхньому регістрі Then 200, `id` у відповіді — канонічний нижній регістр.
- AC2.4 (not found) Given `:contactId` — uuid, якого немає в БД Then 404 `Contact not found`.
- AC2.5 (невалідний id → 404, не 400/500) Given `:contactId` ∈ `MALFORMED_IDS` Then 404 `Contact not found`, відповідь (без `path`/`timestamp`) така сама, як у AC2.4; запит не доходить до PostgreSQL.
- AC2.6 (видалений невидимий) Given X видалений (S5) When `GET` будь-якою роллю, включно з owner Then 404 `Contact not found` — як для неіснуючого (BR9).
- AC2.7 (лише читання) Given AC2.1 Then виклик не змінює рядок (`updatedAt` та решта незмінні).
- AC2.8 (auth) Given без валідної сесії / відкликана Then 401 (не 404).
- AC2.9 (не-член) Given не член W When `GET` Then 404 `Workspace not found` (T1).
- AC2.10 (ім'я компанії актуальне) Given X пов'язаний з C When C перейменовано (PATCH компанії) Then наступний `GET` X показує нове `company.name` (назва не копіюється в контакт).

### S3. Часткове оновлення контакта (у т.ч. зв'язок із компанією)
Як член воркспейсу, я хочу змінити окремі поля контакта, перепривʼязати його до іншої компанії або відвʼязати, щоб дані лишались актуальними.

**Acceptance criteria** (`PATCH /v1/workspaces/W/contacts/:contactId`, body — підмножина `{ firstName, lastName, email, phone, jobTitle, notes, companyId }`)
- AC3.1 (happy, часткове) Given активний X `{ firstName: "Old", lastName: "L", email: "x@b.test", phone: "1", jobTitle: "J", notes: "n", companyId: C1 }` When member `PATCH { "firstName": "  New  " }` Then 200; `firstName = "New"`, решта полів і `companyId`/`company` **без змін**; `createdAt` без змін; `updatedAt` > попереднього; тіло — повний `ContactView`; БД збігається з відповіддю.
- AC3.2 (кілька полів) Given AC3.1 When `PATCH { "jobTitle": "CEO", "phone": "+1" }` Then 200; змінені лише ці два поля.
- AC3.3 (null очищує необов'язкові) Given AC3.1 When `PATCH { "lastName": null, "email": null, "phone": null, "jobTitle": null, "notes": null }` Then 200; ці поля `null` у відповіді й у БД; `firstName` і `companyId` без змін.
- AC3.4 (відсутній ключ ≠ null) Given AC3.1 When `PATCH { "notes": "x" }` Then `lastName`, `email`, `phone`, `jobTitle`, `companyId` лишаються.
- AC3.5 (firstName не можна очистити) Given AC3.1 When `PATCH { "firstName": null }`, `{ "firstName": "" }`, `{ "firstName": "   " }` Then 400, `message` містить `firstName`; запис і `updatedAt` без змін.
- AC3.6 (порожнє тіло, 400) Given `PATCH` з `{}`, порожнім тілом, не-JSON, або лише невідомі/службові ключі (`{ "workspaceId": "…" }`, `{ "id": "…" }`, `{ "deletedAt": null }`, `{ "company": {…} }`, `{ "foo": 1 }`) Then 400 (`message` — «потрібне хоча б одне поле: firstName, lastName, email, phone, jobTitle, notes, companyId»); запис без змін. Для невалідного id (`MALFORMED_IDS`) пріоритет у 404 (pipe) — AC3.14.
- AC3.7 (валідація полів) Given PATCH з полями, що порушують BR1–BR7 (`firstName` 101; `email: "a"`; `jobTitle` 101; `phone` 51; `notes` 5001; `""` в optional; Cc/Cf; не-рядки; `companyId: "abc"`) Then 400, `message` містить назву кожного поля-порушника; запис без змін, `updatedAt` без змін. Частково валідне тіло **не** застосовується частково (атомарність).
- AC3.8 (повтор тих самих значень) Given `PATCH` зі значеннями, що вже збережені (у т.ч. власний `email` контакта в іншому регістрі: `"X@B.TEST"` для `x@b.test`) Then 200, дані не змінились; **не** 409 (контакт не конфліктує сам із собою); `updatedAt` не нижче попереднього.
- AC3.9 (зміна email) Given активний X (`x@b.test`) When `PATCH { "email": "  New@B.test " }` Then 200, `email = "new@b.test"`; `GET` — те саме; старий email `x@b.test` вільний (інший контакт у W може його взяти: 201).
- AC3.10 (email → 409) Given активні X (`x@b.test`) і Y (`y@b.test`) When `PATCH X { "email": "Y@B.test" }` Then 409 `Contact with this email already exists`; X без змін (`email`, `updatedAt`); Y без змін. Якщо в тому ж тілі є інші валідні зміни (`firstName`) — **не** застосовуються (атомарність).
- AC3.11 (email = email видаленого контакта) Given Z видалений з `z@b.test`, X активний When `PATCH X { "email": "z@b.test" }` Then 200 (видалений не займає email). Подальший restore Z → 409 (AC6.7).
- AC3.12 (companyId: перепривʼязка) Given X з C1, активна компанія C2 у W When `PATCH { "companyId": "<C2>" }` Then 200; `companyId = C2`, `company = { id: C2, name }`; решта без змін; `updatedAt` оновлено.
- AC3.13 (companyId: null відвʼязує) Given X з C1 When `PATCH { "companyId": null }` Then 200; `companyId: null`, `company: null`; у БД `company_id IS NULL`; сама компанія C1 не змінилась і не видалена. Відсутній ключ `companyId` зв'язок **не** змінює (AC3.4).
- AC3.14 (not found) Given `:contactId` неіснуючий, чужого воркспейсу, невалідний (`MALFORMED_IDS`) або **видалений** Then 404 `Contact not found` (однакова відповідь) для валідного тіла PATCH; видалений контакт не змінюється й не відновлюється. Пріоритет: для **валідного** формату id і структурно валідного тіла 404 контакта передує 404 компанії й 409; для невалідного тіла 400 передує 404 запису (як у CRM-007 AC3.10); невалідний `:contactId` → 404 навіть для порожнього/невалідного тіла (pipe раніше).
- AC3.15 (companyId: не знайдено → 404, нічого не змінено; T5) Given активний X у W, `companyId` ∈ {неіснуюча, компанія воркспейсу B, видалена компанія W, видалена компанія B} When `PATCH { "companyId": "<…>" }` (і з додатковими валідними полями) Then 404 `Company not found` (однакове тіло); X **без жодної зміни** (включно з додатковими полями й `updatedAt`); поточний зв'язок X лишився.
- AC3.16 (companyId: формат, 400) Given `PATCH { "companyId": "abc" }`, `""`, `123`, `[]` Then 400, `message` містить `companyId` (AC1.22).
- AC3.17 (повторне посилання на видалену компанію, D7) Given X пов'язаний з C, C видалена (`company: null`, `companyId = C`) When `PATCH X { "companyId": "<C>" }` (те саме значення) Then 404 `Company not found` (будь-яке непорожнє `companyId` у тілі має бути активною компанією, навіть якщо збігається зі збереженим); `PATCH X { "firstName": "N" }` без `companyId` → 200, `companyId = C` збережено, `company: null`; `PATCH X { "companyId": null }` → 200, зв'язок знято.
- AC3.18 (ролі) Given member, admin, owner When `PATCH` (у т.ч. зміна й зняття `companyId`) Then 200 для всіх.
- AC3.19 (mass assignment, T6) Given `PATCH { "firstName": "N", "id": "<інший uuid>", "workspaceId": "<WB>", "deletedAt": "2000-01-01T00:00:00Z", "createdAt": "2000-01-01T00:00:00Z", "updatedAt": "2000-01-01T00:00:00Z", "company": { "id": "<cB>" } }` Then 200; змінилось лише `firstName`; `id`, `createdAt`, `companyId` без змін, `updatedAt` ≈ now, `deletedAt` лишилось `null`.
- AC3.20 (auth/не-член) Given без сесії → 401; не-член W → 404 `Workspace not found` (T2); запис без змін.
- AC3.21 (гонка update vs delete, int) Given активний X When одночасно `PATCH` і `DELETE` (admin), ≥ 10 повторів Then `DELETE` 204; `PATCH` 200 або 404; у БД після завершення `deletedAt ≠ null`; PATCH ніколи не «воскрешає» запис.
- AC3.22 (гонка PATCH email, int) Given активні X, Y без email When одночасно `PATCH X { "email": "same@b.test" }` і `PATCH Y { "email": "SAME@b.test" }` Then рівно один 200 і один 409; жодного 500; у БД рівно один активний контакт із цим email.
- AC3.23 (гонка PATCH companyId vs delete компанії, int) Given активна компанія C, активний X When одночасно `PATCH X { "companyId": "<C>" }` і `DELETE` компанії C (admin), ≥ 10 повторів Then PATCH дає 200 (`company` після цього може вже бути `null`, якщо C видалена) або 404 `Company not found`; жодного 500; інваріант відповіді BR13 (`company` ≠ null лише для активної) виконується в будь-якому разі.

### S4. Список, пошук, фільтри, сортування, пагінація
Як член воркспейсу, я хочу переглядати контакти списком із пошуком, фільтром за компанією й email, сортуванням і сторінками, щоб швидко знаходити потрібних людей.

**Acceptance criteria** (`GET /v1/workspaces/W/contacts?q=&companyId=&email=&sort=&order=&limit=&offset=&deleted=`)
- AC4.1 (happy, формат і дефолти, ADR 0005) Given у W 3 активні контакти Then `GET` без параметрів → 200 `{ items, total: 3, limit: 20, offset: 0 }`; кожен елемент — `ContactView`; усі `deletedAt: null`; порядок за замовчуванням — `createdAt` ↓, при рівності — за `id` (BR10).
- AC4.2 (порожній воркспейс) Given у W немає контактів Then 200 `{ items: [], total: 0, limit: 20, offset: 0 }`.
- AC4.3 (пагінація: межі, 400) Given `limit` ∈ {`0`, `-1`, `101`, `abc`, `1.5`, `""`} або `offset` ∈ {`-1`, `1000001`, `abc`, `1.5`} Then 400, `message` містить `limit` / `offset`. `limit=1`, `limit=100`, `offset=0`, `offset=1000000` → 200 (у відповіді — застосовані значення).
- AC4.4 (пагінація: вікна) Given 45 активних контактів, `sort=lastName&order=asc` When `limit=20&offset=0/20/40` Then 20/20/5; сторінки не перетинаються, об'єднання = усі 45; `total = 45` на кожній.
- AC4.5 (offset за межами) Given 3 контакти When `offset=100` Then 200, `items: []`, `total: 3`, `offset: 100`.
- AC4.6 (повний порядок, ADR 0005 п. 3) Given 30 контактів із **однаковим** `createdAt` (і окремо — однаковим `lastName`/`firstName`/`email`, у т.ч. багато `null`) When `GET` по сторінках для кожного `sort` Then жодних дублів/пропусків між сторінками; повторний запит дає той самий порядок.
- AC4.7 (sort/order, happy) Given контакти з різними значеннями When `sort ∈ {firstName, lastName, email, createdAt, updatedAt}` × `order ∈ {asc, desc}` Then 200 і порядок відповідає полю й напрямку (для текстових полів — на тестових даних одного регістру/алфавіту, BR10); `sort` без `order` → `desc`; `order` без `sort` застосовується до `createdAt`.
- AC4.8 (NULL у сортуванні) Given контакти, у частини `lastName`/`email` = `null` When `sort=lastName` або `sort=email`, `order=asc` і `order=desc` Then контакти з `null` йдуть **завжди в кінці** (в обох напрямках), у межах `null`-групи — за `id` (BR10); пагінація по такому списку без дублів/пропусків.
- AC4.9 (sort/order, 400) Given `sort` ∈ {`notes`, `deletedAt`, `id`, `phone`, `company`, `companyId`, `name`, `FirstName`, `first_name`, `""`, `firstName,asc`}, `order` ∈ {`ASC`, `up`, `""`}, або повторений параметр (`sort=firstName&sort=createdAt`) Then 400, `message` містить `sort` / `order`; не 500.
- AC4.10 (q: підрядок у імені/прізвищі/email, регістр) Given контакти «Олена Коваль» (`olena@acme.test`), «Anna ACME» (`anna@x.test`), «Іван Петренко» (`ivan@acme.test`), «Zed» (`zed@z.test`, без lastName) When `q=acme` Then знайдено «Anna ACME» (lastName) та «Іван Петренко» (email `ivan@acme.test`) і «Олена Коваль» (email); `q=ACME` — те саме; `q=ковал` / `q=КОВАЛЬ` → «Олена Коваль» (case-insensitive, кирилиця); `q=zzz` → `items: []`, `total: 0`.
- AC4.11 (q: повне ім'я) Given «Олена Коваль» When `q=олена ков` або `q=Олена Коваль` або `q=а к` Then знайдено (збіг по `firstName + " " + lastName`); контакт без `lastName` («Zed») збігається лише за `firstName`, а не за `"Zed "`; `q` не шукає в `phone`, `jobTitle`, `notes`, у назві компанії.
- AC4.12 (q: екранування % _ \\) Given імена/email `"100% Pure"`, `"Anna_B"`, `"AnnaXB"`, `"back\\slash"`, `"Plain"` When `q=%` Then лише «100% Pure»; `q=_` → лише `"Anna_B"`; `q=a_b` → лише `"Anna_B"` (а не `"AnnaXB"`); `q=\\` → лише `"back\\slash"`; `q=%%` → `[]`; `q=%ain` не знаходить `"Plain"` (wildcard-семантики немає).
- AC4.13 (q: trim і порожній) Given `q=%20olena%20` Then 200, як `q=olena`; `q=` або `q=%20%20` → 200, фільтр не застосовується.
- AC4.14 (q: межі) Given `q` 100 code points → 200; 101 → 400, `message` містить `q`; `q` із `\u0000` чи іншим Cc → 400 (не 500); повторений `q` → 400.
- AC4.15 (companyId: фільтр) Given контакти X1, X2 (компанія C1), X3 (C2), X4 (без компанії) When `companyId=<C1>` Then `total: 2` (X1, X2); `companyId` у верхньому регістрі — те саме; відповіді містять `company` для кожного.
- AC4.16 (companyId: невалідний → 400; нерелевантний → порожньо) Given `companyId` ∈ {`abc`, `""` , `123`, `'; DROP…`, повторений параметр} Then 400, `message` містить `companyId`. Given `companyId` — валідний uuid, але неіснуючий / компанії воркспейсу B / видаленої компанії W Then 200, `items: []`, `total: 0` (**не** 404 і не відрізняється від порожнього результату: фільтр не розкриває існування чужої компанії; BR12).
- AC4.17 (filter за видаленою компанією, D8) Given C видалена, контакт X пов'язаний з C (`company: null`) When `companyId=<C>` Then `items: []`; X не знаходиться за цим фільтром (контакт з видаленою компанією для читання «без компанії»); після restore C — `companyId=<C>` знову повертає X.
- AC4.18 (email: точний збіг) Given контакти `a@b.test`, `a@b.test.uk`, `aa@b.test`, `null` When `email=A@B.test` (або `%20a@b.test%20`) Then `total: 1` (лише `a@b.test`; нормалізація trim+lowercase до порівняння; підрядка/wildcard немає: `email=%` → `[]`, `email=b.test` → `[]`); `email=` / `%20` → фільтр не застосовується; > 320 code points, Cc → 400, `message` містить `email`; повторений → 400. Формат email у фільтрі **не** перевіряється (нерозпізнаний → `[]`, не 400).
- AC4.19 (комбінація фільтрів і total) Given `q=acme&companyId=<C1>&email=…&sort=lastName&order=asc&limit=1&offset=1` Then фільтри поєднуються через AND; `total` — кількість записів, що відповідають усім фільтрам (не лише сторінці); `items` — відповідне вікно.
- AC4.20 (видалені не в списку) Given 5 активних і 2 видалені контакти Then `GET` (без `deleted`) і `deleted=exclude` → `total: 5`, жодного елемента з `deletedAt ≠ null`; `q`/`companyId`/`email`, що збігаються з видаленим, його **не** повертають.
- AC4.21 (корзина, admin+) Given 5 активних і 2 видалені When admin/owner `GET ?deleted=only` Then 200, `total: 2`, лише видалені, кожен з `deletedAt` = ISO-дата; `q`, `companyId`, `email`, `sort`, `order`, `limit`, `offset` працюють так само; активних немає. Видалений контакт з активною компанією показує `company = { id, name }`, з видаленою — `company: null`.
- AC4.22 (корзина, member → 403) Given member When `?deleted=only` Then 403 `Insufficient role` (єдиний формат); за невалідного значення іншого параметра (`limit=0`) — 400 пріоритетніше.
- AC4.23 (deleted: значення, 400) Given `deleted` ∈ {`all`, `true`, `ONLY`, `""`, `1`}, або повторений Then 400, `message` містить `deleted` (для будь-якої ролі).
- AC4.24 (невідомі query-ключі) Given `?foo=1&workspaceId=<uuid WB>` Then ігноруються; дані лише з W.
- AC4.25 (лише читання, T4) Given будь-який запит списку Then жодного рядка не змінено; список W не містить жодного контакта з B.
- AC4.26 (company у списку без N+1-помилок) Given 100 контактів з різними активними й видаленими компаніями на одній сторінці Then кожен елемент має коректний `company` (`{id,name}` для активних, `null` для видалених/відсутніх); поведінка не залежить від розміру сторінки (кількість запитів до БД — рішення architect, не поведінка).

### S5. Видалення контакта (soft delete)
Як admin/owner, я хочу прибрати контакт зі списків без втрати даних, щоб при потребі його відновити.

**Acceptance criteria** (`DELETE /v1/workspaces/W/contacts/:contactId`)
- AC5.1 (happy) Given активний X, admin/owner When `DELETE` Then 204 без тіла; у БД рядок **лишається**, `deletedAt ≈ now`, решта полів (у т.ч. `email`, `companyId`) без змін; `updatedAt` оновлено.
- AC5.2 (невидимий після видалення, BR9) Given AC5.1 Then `GET /:id` → 404, `PATCH /:id` → 404, список (без `deleted`) не містить X, `?q=<ім'я X>`, `?email=<email X>` і `?companyId=<компанія X>` не знаходять X, повторний `DELETE` → 404 `Contact not found`.
- AC5.3 (повторний delete → 404) Given X уже видалений When admin `DELETE` ще раз Then 404 `Contact not found`; `deletedAt` не змінилось.
- AC5.4 (member → 403) Given member When `DELETE` існуючого активного X Then 403; X лишився активним, `updatedAt` без змін. Те саме для неіснуючого/видаленого/невалідного `:contactId` — 403 (роль перед id).
- AC5.5 (admin і owner рівні) Given admin і owner When кожен видаляє свій активний контакт Then 204 для обох.
- AC5.6 (not found) Given `:contactId` неіснуючий, чужого воркспейсу, невалідний (`MALFORMED_IDS`) Then 404 `Contact not found`; нічого не змінено.
- AC5.7 (email звільняється) Given X видалений з `a@b.test` When create/PATCH іншого контакта з `a@b.test` Then 201/200 (AC1.16, AC3.11).
- AC5.8 (не hard delete) Given AC5.1 Then жоден ендпойнт не видаляє рядок фізично; кількість рядків `contacts` не зменшилась.
- AC5.9 (видалення контакта не чіпає компанію) Given X з C When `DELETE X` Then C лишається активною, її дані без змін; список компаній не змінився.
- AC5.10 (атомарність, int) Given активний X When 5 паралельних `DELETE` (admin) Then рівно одна 204, решта 404; `deletedAt` проставлено один раз.
- AC5.11 (auth/не-член) Given без сесії → 401; не-член W → 404 `Workspace not found`; рядок не змінено.
- AC5.12 (роль з БД) Given admin, якого щойно понижено до member прямо в БД When `DELETE` з тією самою сесією Then 403; контакт не видалений.

### S6. Відновлення контакта і корзина
Як admin/owner, я хочу переглянути корзину й відновити помилково видалений контакт, щоб команда знову його бачила.

**Acceptance criteria** (`POST /v1/workspaces/W/contacts/:contactId/restore`; список — AC4.21)
- AC6.1 (happy) Given видалений X (email `a@b.test`, компанія C активна) When admin/owner `POST .../restore` (без тіла) Then 200, `ContactView` із `deletedAt: null` і **усіма полями як до видалення** (`firstName`, `lastName`, `email`, `phone`, `jobTitle`, `notes`, `companyId`, `company`, `createdAt`, `id`); `updatedAt` оновлено.
- AC6.2 (знову видимий) Given AC6.1 Then `GET /:id` → 200, список містить X, `deleted=only` — не містить; `PATCH` працює; `email=a@b.test` знаходить X.
- AC6.3 (restore активного → 404) Given активний X When admin `restore` Then 404 `Contact not found` (не 200 і не 409); X не змінився.
- AC6.4 (повторний restore → 404) Given AC6.1 When `restore` ще раз Then 404 `Contact not found`.
- AC6.5 (not found) Given `:contactId` неіснуючий, чужого воркспейсу, невалідний Then 404 `Contact not found` (те саме тіло, що в AC6.3).
- AC6.6 (member → 403) Given member When `restore` видаленого X Then 403; X лишається видаленим. Для неіснуючого/активного/невалідного id — теж 403.
- AC6.7 (restore → 409 при зайнятому email) Given X видалений (`a@b.test`), потім інший активний контакт Y створено/змінено на `a@b.test` When admin `restore X` Then 409 `Contact with this email already exists`; X **лишається видаленим** (`deletedAt` без змін, `updatedAt` без змін); Y без змін. Після зміни/видалення Y повторний restore X → 200.
- AC6.8 (restore без email і з однаковими іменами) Given X видалений без email, активний Y з тим самим іменем When restore X Then 200 (унікальність лише за email).
- AC6.9 (restore з видаленою компанією) Given X видалений, його компанія C **теж** видалена When restore X Then 200, `companyId = C` збережено, `company: null` (restore контакта не відновлює компанію й не змінює зв'язок). Після restore C (admin, ресурс компаній) `GET X` показує `company = { id: C, name }`.
- AC6.10 (restore компанії відновлює видимість зв'язку) Given активний X з C; C видалена (`company: null`); When restore C Then `GET X` → `company = { id: C, name }`, `companyId = C`; список `companyId=<C>` знову повертає X (AC4.17).
- AC6.11 (гонка restore ×N, int) Given видалений X When 5 паралельних `restore` Then рівно одна 200, решта 404; жодного 500.
- AC6.12 (гонка restore vs create того ж email, int) Given видалений X (`r@b.test`) When одночасно `restore X` і `POST` нового контакта з `r@b.test` Then рівно один успіх (restore 200 **або** create 201), другий — 409; у БД рівно один активний контакт із цим email; жодного 500. Повторити ≥ 10 разів.
- AC6.13 (гонка restore двох видалених з однаковим email, int) Given видалені X1, X2 з однаковим `r@b.test` (допустимо, бо видалені) When одночасно `restore X1` і `restore X2` Then рівно одна 200 і одна 409; жодного 500.
- AC6.14 (цикл delete→restore→delete) Given активний X When delete → restore → delete → restore Then 204/200/204/200; поля без змін.
- AC6.15 (тіло ігнорується) Given `restore` з тілом `{ "firstName": "Hack", "deletedAt": null, "workspaceId": "<WB>", "companyId": "<cB>" }` Then тіло ігнорується; поля й зв'язок без змін.
- AC6.16 (auth/не-член) Given без сесії → 401; не-член W → 404 `Workspace not found`; рядок не змінено.

### S7. Ізоляція воркспейсів (T1–T10)
Як член воркспейсу A, я хочу, щоб контакти воркспейсу B були недоступні й невидимі мені, а також щоб я не міг привʼязати свій контакт до чужої компанії, щоб дані клієнтів різних воркспейсів не змішувалися.

Фікстура `createTenantFixture` (A: ownerA, adminA, memberA, multi=owner; B: ownerB, multi=member; outsider). `kB` — контакт у B (створений ownerB через API) із `companyId = cB`; `kBdel` — видалений контакт B; `cB` — активна компанія B; `cBdel` — видалена компанія B; `cA` — активна компанія A. Дві осі 404: чужий/невідомий/невалідний `workspaceId` → `Workspace not found` (guard); чужий/невідомий/невалідний `contactId` при власному `workspaceId` → `Contact not found`; чужий/неіснуючий/видалений `companyId` у тілі → `Company not found`.

**Acceptance criteria**
- AC7.1 (T1, GET) Given outsider і ownerA When `GET /A/contacts/<kA>` outsider-ом → 404 `Workspace not found`; `GET /A/contacts/<kB>` ownerA-м → 404 `Contact not found`; `GET /B/contacts/<kB>` ownerA-м (не член B) → 404 `Workspace not found`; у тілах жодних даних B (імена, email, компанія, id).
- AC7.2 (T2, PATCH) Given `PATCH` на `/A/contacts/<kB>` (ownerA), `/B/contacts/<kB>` (ownerA, не член B), `/A/contacts/<kA>` (outsider) з валідним тілом Then 404 (відповідно `Contact`/`Workspace`/`Workspace not found`); знімок рядків контактів A і B (`snapshotContacts`, усі колонки, включно з `updatedAt`, `deletedAt`, `companyId`) без змін.
- AC7.3 (T3, DELETE і restore) Given `DELETE /A/contacts/<kB>`, `DELETE /B/contacts/<kB>` (ownerA), `POST /A/contacts/<kBdel>/restore`, `POST /B/contacts/<kBdel>/restore` (ownerA) Then 404 (`Contact not found` / `Workspace not found`); `kB` лишається активним, `kBdel` — видаленим; жодний рядок не змінено.
- AC7.4 (T4, список і корзина) Given у A і B є контакти з однаковими іменами, email і спільним `q` When ownerA `GET /A/contacts` (будь-які `q`, `email`, `companyId`, `sort`, `limit=100`, `deleted=only`) Then `items` і `total` містять лише записи A; жодного `id` з B; `total` не залежить від кількості контактів у B. Те саме для admin/member A. `GET /B/contacts` ownerA-м → 404 `Workspace not found`. `?companyId=<cB>` у A → `items: []`, `total: 0`.
- AC7.5 (T5, посилання на чужу компанію) Given ownerA, `cB`, `cBdel`, `cA` When (a) `POST /A/contacts { firstName, companyId: <cB> }`, (b) `POST /A/contacts { firstName, companyId: <cBdel> }`, (c) `PATCH /A/contacts/<kA> { companyId: <cB> }`, (d) `PATCH … { companyId: <cB>, firstName: "N" }`, (e) те саме для member/admin A Then усі: 404 `Company not found` (однакове тіло з неіснуючим `randomUUID()` і видаленою компанією A — компанії B не відрізнити від неіснуючої); в (a)/(b) жодного нового рядка в `contacts`; в (c)/(d) `kA` без змін (знімок); `cB` без змін. `POST /A/contacts { companyId: <cA> }` → 201 (контроль: власна активна компанія проходить).
- AC7.6 (T5, зворотний напрям і підміна контексту) Given ownerA, що також член B (`multi`) When `POST /B/contacts { companyId: <cA> }` (компанія іншого воркспейсу, хоча викликач член обох) Then 404 `Company not found`; зв'язок між воркспейсами неможливий навіть для користувача, що є членом обох; `POST /A/contacts { companyId: <cB> }` → 404. Жодного контакта з `companyId` з іншого воркспейсу не існує в БД (перевірка SQL-запитом: для кожного контакта `contacts.workspace_id = companies.workspace_id`).
- AC7.7 (T6, mass assignment) AC1.27, AC1.28, AC3.19, AC4.24, AC6.15 виконуються в e2e-наборі T6: `workspaceId`, `id`, `deletedAt`, `createdAt`, `updatedAt`, `company` у body/query/заголовку не впливають на воркспейс, ідентифікатор, стан видалення чи зв'язок.
- AC7.8 (T7, ролі) Given memberA When `DELETE /A/contacts/<kA>`, `POST /A/contacts/<kA>/restore`, `GET /A/contacts?deleted=only` Then 403; рядок `kA` без змін (знімок); adminA/ownerA — дозволено. member на `GET/POST/PATCH` — дозволено.
- AC7.9 (T8, анонім) Given немає cookie / сміттєва cookie When кожен з 6 маршрутів (list, create, get, patch, delete, restore) Then 401 (навіть для неіснуючих/чужих id, 401 перед 404).
- AC7.10 (T9, відкликана сесія) Given користувач виконав `POST /v1/auth/logout`, access cookie ще не сплила When кожен з 6 маршрутів Then 401.
- AC7.11 (T10, неіснуючі та невалідні id) Given `workspaceId` ∈ {`randomUUID()`, `MALFORMED_IDS`} Then усі 6 маршрутів дають той самий 404 `Workspace not found`, що й для чужого B (без `path`/`timestamp`); `contactId` ∈ {`randomUUID()`, `MALFORMED_IDS`, uuid контакта B, uuid видаленого контакта A} при власному `workspaceId` (get/patch/delete) дають той самий 404 `Contact not found`.
- AC7.12 (колишній член) Given користувач був членом A і членство видалено When викликає будь-який з 6 маршрутів A з ще дійсною сесією Then 404 `Workspace not found`; його раніше створені контакти лишились у A.
- AC7.13 (multi: роль залежить від воркспейсу) Given `multi` — owner A і member B When `DELETE /B/contacts/<kB>` Then 403; `DELETE /A/contacts/<kA>` → 204.
- AC7.14 (унікальність email не протікає між воркспейсами) Given в A і B контакти з однаковим email When ownerA `PATCH`/`POST` з email, що є лише в B Then 200/201 (конфлікту немає); 409 виникає лише за активним контактом **того самого** воркспейсу; жодна відповідь A не залежить від даних B.
- AC7.15 (видалення компанії B не торкається A) Given контакти A і B з однаковими назвами компаній When ownerB видаляє `cB` Then контакти A (та їхні `company`) не змінюються.
- AC7.16 (сторож маршрутів) Given `test/workspace-routes.e2e-spec.ts` Then шість нових маршрутів (`GET|POST /v1/workspaces/:workspaceId/contacts`, `GET|PATCH|DELETE .../contacts/:contactId`, `POST .../contacts/:contactId/restore`) автоматично перебираються: не-член отримує 404 на кожному; параметр називається `workspaceId`; жоден маршрут не прихований від OpenAPI (`/docs-json` містить усі шість зі статусами 2xx, 400, 401, 403, 404 (+409 для create/patch/restore) за застосовністю).
- AC7.17 (сторож soft-delete на кожен read/write-шлях) Given `expectDeletedInvisible` (`test/support/soft-delete.ts`) Then його виклик для `/contacts` (`searchText` — унікальне ім'я, `sorts` = 5 значень, `patchBody = { firstName: "x" }`, `notFound: "Contact not found"`) проходить; крім того e2e перевіряє, що видалений контакт не з'являється ні у списку з `email=`, ні з `companyId=`.
- AC7.18 (видалення воркспейсу — не в цьому зрізі) Given контакти мають FK на воркспейс з каскадом Then видалення воркспейсу (CRM-034) видаляє його контакти (враховуючи видалені); не перевіряється в CRM-036 (немає ендпойнта).

### S8. Зв'язок контакт↔компанія протягом життя компанії
Як член воркспейсу, я хочу, щоб контакти не зникали й не ламались, коли компанію видаляють або відновлюють, щоб історія зв'язків не втрачалась.

**Acceptance criteria**
- AC8.1 (видалення компанії не чіпає контакти) Given активні X1, X2 з C When admin `DELETE` компанії C (ресурс компаній) Then X1, X2 лишаються **активними**: `GET` → 200, у списку присутні, `deletedAt: null`, `updatedAt` **не змінено**; `companyId = C` збережено; `company: null`.
- AC8.2 (відновлення компанії) Given AC8.1 When admin `restore` C Then `GET X1` → `company = { id: C, name }`; зв'язок відновлено без жодної дії над контактами.
- AC8.3 (видалена компанія не доступна для нового зв'язку) Given C видалена When create/PATCH контакта з `companyId = C` Then 404 `Company not found` (AC1.24, AC3.17).
- AC8.4 (перепривʼязка контакта з видаленою компанією) Given X з видаленою C, активна C2 When `PATCH X { "companyId": "<C2>" }` Then 200, `company = C2`.
- AC8.5 (PATCH інших полів контакта з видаленою компанією) Given X з видаленою C When `PATCH X { "firstName": "N" }` Then 200; `companyId = C` (не скинуто); `company: null`.
- AC8.6 (кілька контактів, одна компанія) Given 3 активні контакти з C Then `?companyId=<C>` → `total: 3`; контакти різних email/імен; видалення одного не впливає на решту.
- AC8.7 (компанія перейменована) Given C перейменована Then `company.name` усіх її контактів у списку й `GET` — нова назва (AC2.10).
- AC8.8 (cross-resource, ізоляція ресурсів) Given контакти й компанії в одному воркспейсі Then списки/корзини двох ресурсів незалежні: `GET /companies?deleted=only` не містить контактів, `GET /contacts?deleted=only` — компаній; id контакта як `:companyId` → 404 `Company not found`, і навпаки (`Contact not found`).
- AC8.9 (гонка create контакта vs delete компанії, int) Given активна C When одночасно `POST /contacts { firstName, companyId: <C> }` і `DELETE` C, ≥ 10 повторів Then create дає 201 (у відповіді `company` — об'єкт або `null`, залежно від порядку; `companyId = C` у БД) або 404 `Company not found`; жодного 500; якщо 201 — контакт існує й видимий у списку.
- AC8.10 (зміна компанії не залишає «висячих» посилань) Given контакт у БД Then для кожного контакта `company_id` або `NULL`, або id існуючого рядка `companies` того ж `workspace_id` (включно з видаленою компанією); перевіряється SQL-запитом після всіх e2e-сценаріїв (cross-workspace немає).

---

## Бізнес-правила

**BR1. Ім'я й текстові поля контакта.** `firstName` — обов'язкове; `lastName`, `jobTitle` — необов'язкові. Для кожного перед валідацією `trim()` (усі ECMAScript-пробіли); після trim довжина **1…100 Unicode code points** (не UTF-16, не байти); внутрішні пробіли не схлопуються. Усередині заборонені Cc (включно з `\u0000`, `\n`, `\r`, `\t`) і `\p{Cf}`, **крім** U+200C (ZWNJ) і U+200D (ZWJ) — спільний хелпер `plainText` (`src/common/text.ts`), той самий, що для `Company.name`/`WorkspaceName` (рішення BA: повторне використання, не копія). Решта Unicode (кирилиця, CJK, емодзі, `<>`, лапки) дозволена; дослівне збереження після trim без регістру/Unicode-нормалізації.

**BR2. Email: нормалізація.** `email` (необов'язкове) — рядок; **сирий** вхід ≤ 320 code points (межа до trim, як у `auth.schemas.ts`); далі `normalizeEmail()` = `trim` + `toLowerCase()` (спільна функція, не копія), **потім** перевірка формату тим самим валідатором, що для реєстрації (`z.email()`, ASCII-подібне правило Zod 4 для user-частини/домену — **без** нового форматного правила) і довжини ≤ 254 після нормалізації. Збережене й повернуте значення — нормалізоване. Крапки, `+tag`, IDN не чіпаються. `""`/пробіли → 400 (очищення лише через `null`). У БД колонка `citext` (регістронезалежне порівняння на рівні БД — страхує від обходу нормалізації), як `users.email`.

**BR3. Email: унікальність (рішення BA).** Унікальність — **серед активних контактів воркспейсу**: два активні контакти одного воркспейсу не можуть мати однаковий (нормалізований, регістронезалежний) email; видалені контакти email не займають; в різних воркспейсах однаковий email дозволений; `null`/відсутність email не конфліктує ні з чим (будь-яка кількість контактів без email). Порушення — **409** `Contact with this email already exists` для **create, PATCH і restore**. Перевірка має бути **інваріантом БД** (унікальний індекс, обмежений активними записами: `WHERE deleted_at IS NULL`; див. ADR 0006 п. 6 і питання Q1), а не прочитати-потім-записати: інакше AC1.32/AC3.22/AC6.12/AC6.13 нестійкі. 409 мапиться з помилки унікальності БД (а не з `SELECT` перед записом). Тіло 409 не розкриває id/дані конфліктуючого контакта. Підбір «чи існує email» через 409 можливий лише всередині власного воркспейсу (поріг: member+, який і так бачить усі контакти воркспейсу) і тому не є витоком.

**BR4. `phone`** (необов'язкове). Після trim 1…50 code points, будь-який формат, без валідації E.164 і без нормалізації; Cc/Cf (крім ZWJ/ZWNJ) заборонені (BR1). Не унікальний. Вибір BA (як у CRM-007 BR4): нормалізація/дедуплікація за телефоном — окремий тікет.

**BR5. `jobTitle`** (необов'язкове). Після trim 1…100 code points, вільний текст, Cc/Cf (крім ZWJ/ZWNJ) заборонені. Назва поля — `jobTitle` (як у brief; не `position`/`title`, щоб не конфліктувати з майбутнім `title` угод і не плутати з «позицією» в сортуванні).

**BR6. `notes`** (необов'язкове). Після trim 1…5000 code points, plain text; дозволені `\n`, `\r`, `\t` усередині; інші Cc і Cf (крім ZWJ/ZWNJ) заборонені (як CRM-007 BR5). HTML/Markdown не інтерпретуються й не санітизуються.

**BR7. Ім'я: `firstName` + `lastName`, не єдине `name` (рішення BA).** Обґрунтування: (a) brief (дефолт PM) визначає `firstName` (обов'язкове) і `lastName`; (b) сортування й пошук за прізвищем — базовий CRM-сценарій, який із єдиного `name` довелося б розбирати евристиками (мононімні імена, «ван дер Берг», прізвище-перше в різних культурах); (c) сумісність із майбутнім імпортом CSV (M8) та email-листами (звернення за іменем) — колонки First/Last є де-факто стандартом; (d) вартість — один необов'язковий стовпець. Компроміс: мононімні імена пишуться в `firstName` (`lastName: null`). `lastName` необов'язковий (рішення BA: примус заповнювати прізвище відсікав би реальні записи — лід «Zed», контакт з email-листа). Окремого обчислюваного `fullName` у відповіді немає (клієнт склеює сам; один спосіб); повне ім'я використовується лише в `q` (BR11).

**BR8. Зв'язок із компанією.** `companyId` (необов'язковий, uuid): контакт належить **не більше ніж одній** компанії; компанія — того ж воркспейсу й **активна** на момент встановлення зв'язку. Інакше (неіснуюча, чужа, видалена) — 404 `Company not found` (повідомлення ресурсу компаній), нічого не створюється/не змінюється (T5). Невалідний формат `companyId` у **тілі/query** — 400 (поле валідується, а не шукається); у **шляху** (`:contactId`, `:companyId` компаній) невалідний формат — 404. Це рішення D6: 400 розкриває лише «рядок не uuid», не існування ресурсу. `companyId: null` у PATCH знімає зв'язок; відсутній ключ — без змін; кожне непорожнє `companyId` у тілі create/PATCH перевіряється наново (навіть якщо збігається зі збереженим, D7). Перевірка компанії й запис контакта — без вікна гонки, що залишає контакт із компанією іншого воркспейсу (FK/складений ключ або умовний запис — архітектор; поведінка в AC1.24, AC3.15, AC8.9, AC8.10).

**BR9. Soft delete і видимість.** Як CRM-007 BR8/ADR 0006: видалення проставляє `deletedAt`, рядок не знищується; видалений контакт невидимий на жодному read-шляху (get/patch/delete → 404, список, `q`, `email`, `companyId`, `total`), крім корзини (`deleted=only`, admin+) і restore. Hard delete/purge немає. Будь-яка нова операція, що читає контакти (CRM-037+: угоди, задачі, активності), мусить виключати видалені й не виставляти зв'язок з видаленим контактом.

**BR10. Сортування і пагінація (ADR 0005).** `limit` 1..100 (default 20), `offset` 0..1 000 000 (default 0); відповідь `{ items, total, limit, offset }`; `total` — кількість записів, що відповідають усім фільтрам (`q`, `companyId`, `email`, `deleted`). Білий список: `sort ∈ {firstName, lastName, email, createdAt, updatedAt}`, `order ∈ {asc, desc}`; регістр значень значущий; інакше 400. Дефолт — `createdAt desc`; `order` без `sort` → до `createdAt`; `sort` без `order` → `desc`. Текстове сортування (`firstName`, `lastName`, `email`) — за тим самим правилом порівняння, що `name` компаній (ICU-колація; кирилиця/регістр коректні — архітектор). **NULL (`lastName`, `email`) завжди в кінці** при `asc` і `desc` (рішення BA: порожнє значення не має «бути найбільшим/найменшим»; користувач сортує, щоб бачити заповнені насамперед). Порядок **повний**: останній ключ — `id` у тому самому напрямку, що й основний (як у CRM-007 BR10).

**BR11. Пошук `q`.** Після trim: порожній → без фільтра; інакше ≤ 100 code points, без Cc, інакше 400. Підрядковий пошук **без урахування регістру** (Unicode, кирилиця) за **будь-яким із**: `firstName`, `lastName`, `email`, повного імені `firstName + " " + lastName` (якщо `lastName` null — лише `firstName`, без хвостового пробілу). `notes`, `phone`, `jobTitle`, назва компанії не входять. `%`, `_`, `\` — буквальні (екранування перед `LIKE`, `escapeLike`; значення параметризується). Повнотекстовий пошук — M9. Повторений `q` → 400.

**BR12. Фільтри `companyId` і `email`.** `companyId` (uuid, нечутливий до регістру): повертає контакти, чий `companyId` збігається **і** чия компанія активна (D8: видалена компанія → порожньо, узгоджено з `company: null`); невалідний формат/повтор → 400; валідний, але неіснуючий/чужий/видалений → `items: []`, `total: 0`, не 404 (фільтр не діє як оракул існування). `email`: після `normalizeEmail` точний збіг, без підрядка й wildcard (`%`, `_` буквальні); порожній → фільтр не застосовується; ≤ 320 code points, без Cc, інакше 400; формат не перевіряється; повтор → 400. Усі фільтри — AND.

**BR13. Відповідь контакта.** Ключі рівно: `id`, `firstName`, `lastName`, `email`, `phone`, `jobTitle`, `notes`, `companyId`, `company`, `createdAt`, `updatedAt`, `deletedAt`; необов'язкові — `null`, а не відсутні; `company` — `{ id, name }` для **активної** компанії воркспейсу, інакше `null`; `companyId` — збережене значення (також для видаленої компанії); без `workspaceId`; дати ISO-8601 UTC. Та сама форма для create (201), get/update/restore (200), елементів списку й корзини. `notes` у списку лишається в єдиній схемі (default D9; питання Q3 нижче).

**BR14. PATCH-семантика.** Часткове оновлення: змінюються лише присутні ключі; `null` для `lastName`/`email`/`phone`/`jobTitle`/`notes`/`companyId` = «очистити/відвʼязати»; `null`/`""` для `firstName` → 400; `""`/пробіли в optional → 400 (очищення лише через `null`). Тіло, що після відкидання невідомих/службових ключів (`id`, `workspaceId`, `createdAt`, `updatedAt`, `deletedAt`, `company`, `foo`) порожнє → 400. Запит **атомарний**: помилка валідації, 404 компанії або 409 email → жодних змін (у т.ч. інших полів у тому ж тілі). Повтор тих самих значень → 200 (власний email не конфліктує сам із собою). `updatedAt` оновлюється при кожному успішному PATCH.

**BR15. Службові й чужі поля (mass assignment).** `id`, `workspaceId`, `createdAt`, `updatedAt`, `deletedAt`, `company` та невідомі ключі в body (create, PATCH, restore) і `workspaceId` у query/заголовку ігноруються: воркспейс — лише з шляху; `deletedAt` змінюється лише `DELETE` і `restore`; зв'язок — лише через `companyId`.

**BR16. Ролі.** Матриця вище; admin і owner рівні; member — list/get/create/update (включно з перепривʼязкою компанії). Роль береться з БД на кожному запиті; `@MinRole` (403) — **перед** перевіркою `:contactId` (404); `deleted=only` — 403 за значенням query в сервісі (після 400).

**BR17. 404-правила.** Для `get/patch/delete/restore` за `:contactId`: невалідний, неіснуючий, чужого воркспейсу, видалений (get/patch/delete), активний (restore) → **один і той самий** 404 `Contact not found`; невалідний відсікається `UuidOrNotFoundPipe('Contact not found')` до БД; верхній регістр приймається. Чужий/невідомий `workspaceId` → 404 `Workspace not found` (guard). 404 `Company not found` — лише для `companyId` з тіла create/PATCH. Порівняння відповідей — без `path`/`timestamp`.

**BR18. Конфлікти і порядок помилок.** 400 (валідація, усі поля разом) → 404 `Contact not found` → 404 `Company not found` → 409. Помилка на будь-якому кроці лишає БД без змін.

**BR19. Ізоляція.** Кожен запит сервісу фільтрується за `workspaceId` з `@CurrentWorkspace()` (T1–T10); `findUnique` без `workspaceId` заборонено; update/delete/restore — `where { id, workspaceId, deletedAt <стан> }` з перевіркою кількості уражених рядків (атомарно). Перевірка компанії — також з `workspaceId` і `deletedAt: null` (`scoped(ws)` на моделі компанії). Контакти видаляються разом із воркспейсом (FK cascade). Інваріант: `contact.workspaceId === company.workspaceId` для кожного непорожнього зв'язку.

**BR20. Помилки валідації.** 400: `message` — масив рядків, кожен починається з назви поля (`firstName`, `lastName`, `email`, `phone`, `jobTitle`, `notes`, `companyId`, `q`, `sort`, `order`, `limit`, `offset`, `deleted`); помилки по всіх полях разом; 500 від некоректного вводу (NUL, дуже довгі рядки) неприпустимі. 409 і 404 — формат `AllExceptionsFilter`.

**BR21. Без побічних ефектів на читанні.** `GET` (list/get) нічого не змінює, не оновлює `updatedAt`; soft delete/restore **компанії** не змінює жодного рядка контактів (AC8.1).

**BR22. Тестова інфраструктура (S0).** Спільні хелпери `recordingDelegate`, `guardedPrisma`, `expectScopedCalls` у єдиному місці; сторож-тест кожного сервісу soft-delete-ресурсу будується лише на них; заборона буквальних невидимих символів у тестових джерелах перевіряється автоматично.

## Доменна модель

```mermaid
erDiagram
  WORKSPACE ||--o{ COMPANY : owns
  WORKSPACE ||--o{ CONTACT : owns
  COMPANY |o--o{ CONTACT : "employs (companyId, optional, same workspace)"
  COMPANY |o--o{ DEAL : "for (CRM-037, не в цьому зрізі)"
  CONTACT |o--o{ DEAL : "for (CRM-037, не в цьому зрізі)"
  CONTACT {
    uuid id PK
    uuid workspaceId FK "обов'язкове, незмінне"
    string firstName "1..100 code points"
    string lastName "null | <=100"
    string email "null | нормалізований, citext, <=254, унікальний серед активних у воркспейсі"
    string phone "null | <=50"
    string jobTitle "null | <=100"
    string notes "null | <=5000, plain text"
    uuid companyId FK "null | активна компанія того ж воркспейсу при встановленні"
    datetime createdAt
    datetime updatedAt
    datetime deletedAt "null = активний"
  }
```

| Сутність | Атрибут | Обов'язковість | Правило |
| --- | --- | --- | --- |
| Contact | `id` | авто | uuid, сервер |
| Contact | `workspaceId` | так | зі шляху; незмінний; FK, cascade |
| Contact | `firstName` | так | BR1 (1…100) |
| Contact | `lastName` | ні (`null`) | BR1 (1…100) |
| Contact | `email` | ні (`null`) | BR2, BR3: нормалізований; унікальний серед активних у воркспейсі |
| Contact | `phone` | ні (`null`) | BR4 (≤ 50, без нормалізації) |
| Contact | `jobTitle` | ні (`null`) | BR5 (≤ 100) |
| Contact | `notes` | ні (`null`) | BR6 (≤ 5000, plain text) |
| Contact | `companyId` | ні (`null`) | BR8: компанія того ж воркспейсу, активна при встановленні; зберігається після soft delete компанії |
| Contact | `createdAt` / `updatedAt` | авто | сервер; `updatedAt` оновлюється при PATCH, delete, restore (не при зміні компанії) |
| Contact | `deletedAt` | ні (`null`) | `null` = активний (BR9) |

**Кардинальність:** Company 1 — 0..N Contact; Contact 0..1 — Company. Contact N — 1 Workspace.

**Інваріанти:** (1) контакт належить рівно одному воркспейсу, `workspaceId` не змінюється; (2) `contact.workspaceId = company.workspaceId` для непорожнього зв'язку; (3) серед активних контактів воркспейсу `email` (якщо задано) унікальний; (4) видалений контакт невидимий ніде, крім корзини (admin+) і restore; (5) `deletedAt` змінюється лише delete/restore; (6) soft delete/restore компанії не змінює контакти; `company` у відповіді ≠ null лише для активної компанії; (7) поля не втрачаються при delete→restore.

## Нефункціональні вимоги

- Пагінація: ADR 0005 (BR10); `PaginationQuery`, `pageOf`, `UuidOrNotFoundPipe`, `codePoints`, `plainText`/`queryText`, `escapeLike`, `normalizeEmail`, `scoped` перевикористовуються з `src/common`.
- Кожен AC покривається щонайменше одним тестом; unit — валідація полів (BR1–BR8, межі, Cc/Cf, нормалізація email, екранування `q`), мапінг помилок сервісу (404 контакта/компанії, 409), сторож-тест через `guardedPrisma`/`expectScopedCalls` (S0); e2e — CRUD, список, soft delete/restore, T1–T10 (+ T5 на `companyId`), ролі; integration (реальна БД) — гонки AC1.32, AC1.33, AC3.21–3.23, AC5.10, AC6.11–6.13, AC8.9 і SQL-інваріант AC7.6/AC8.10.
- `Cache-Control: no-store` (ADR 0004 п. 5) на всіх відповідях.
- Swagger: схеми запитів/відповідей, приклади для шести операцій, 409 для create/patch/restore; короткий розділ README.
- Міграція `contacts` (таблиця з `workspace_id` cascade, FK `company_id`, унікальний частковий індекс email, індекси `(workspace_id, <sort>, id)`) — `db:drift` зелений; деталі — architect/database-engineer.
- Нових залежностей пакетів не потрібно.

## Відкриті питання

**Блокуючих для користувача (NEEDS-INPUT) немає.** Рішення, що змінюють/видаляють дані користувача, вартість чи скоуп, не потрібні: контакти нічого не видаляють назавжди (hard delete/purge — поза скоупом, як у CRM-007).

Рішення BA за замовчуванням (для затвердження архітектором/PM; не блокують розробку):
- **D1.** Ім'я — `firstName` (обов'язкове, 1…100) + `lastName` (необов'язкове, 1…100); єдиного `name` і `fullName` у відповіді немає (BR7).
- **D2.** Назва поля посади — `jobTitle` (BR5), як у brief.
- **D3.** Email нормалізується `trim + lowercase`, формат — той самий валідатор, що для реєстрації; унікальність серед активних контактів воркспейсу (409 на create/patch/restore); контакти без email не конфліктують (BR2, BR3). Повідомлення 409 — `Contact with this email already exists`.
- **D4.** Restore при зайнятому email → 409, контакт лишається видаленим; автоматичного перейменування/злиття немає (AC6.7).
- **D5.** Порядок помилок: 400 → 404 контакта → 404 компанії → 409 (BR18).
- **D6.** Невалідний формат `companyId` у тілі/query → 400 `companyId`; валідний, але не активна компанія воркспейсу → 404 `Company not found` (BR8). У фільтрі списку — `[]`, не 404 (BR12).
- **D7.** Будь-яке непорожнє `companyId` у create/PATCH перевіряється як активне, навіть якщо збігається зі збереженим (контакт з видаленою компанією не може «повторно привʼязатися» до неї; зняти зв'язок — `null`).
- **D8.** Фільтр `companyId` знаходить лише контакти з активною компанією (видалена компанія → порожньо), узгоджено з `company: null`; `companyId` у відповіді при цьому зберігається.
- **D9.** `notes` лишається в елементах списку (одна схема, як у CRM-007 BR13); ризик розміру — Q3.
- **D10.** NULL у сортуванні (`lastName`, `email`) завжди в кінці при обох напрямках (BR10).
- **D11.** `q` шукає по `firstName`, `lastName`, `email` і повному імені; `email=` — окремий точний фільтр (BR11, BR12). Фільтра «без компанії» (`companyId=none`) немає (відкладено; додати окремим тікетом за потреби).
- **D12.** Борг CRM-007 (S0) виконується першим кроком PR: хелпери + Proxy-сторож + `\uXXXX`; поведінка API не змінюється (S0). Охоплення `\uXXXX` розширено на `workspaces.*` і `normalize-email.spec.ts` за результатом скану (AC0.5).

Для @solution-architect (деталі реалізації, не блокують):
- **Q1.** Часткова унікальність email: `@@unique(..., where: { deletedAt: null })` через preview-фічу `partialIndexes` (ADR 0006 п. 6 — «CRM-036 перевіряє власним spike»): підтвердити, що `db:drift` бачить індекс; як мапити помилку унікальності (`P2002`) на 409 для `create`, `updateManyAndReturn` (patch) і restore; citext + partial unique.
- **Q2.** Гарантія «компанія того ж воркспейсу» на рівні БД: складений FK `(company_id, workspace_id) → companies(id, workspace_id)` проти перевірки в сервісі; поведінка при soft delete компанії (не каскад, FK не `SET NULL`); як зробити атомарними create/patch із компанією без інтерактивних транзакцій (ADR 0006 п. 3; AC8.9 — гонка create vs delete компанії).
- **Q3.** `notes` у списку (до ~2 МБ на сторінку 100×5000 символів): залишити (D9) чи прибрати зі списку (тоді зміниться BR13/AC4.1; узгодити з CRM-007, де `notes` лишено). Рекомендація BA — залишити до окремого рішення про легкий список.
- **Q4.** Індекси сортування `(workspace_id, first_name|last_name|email|created_at|updated_at, id)` і колація (ICU, як `name` компаній); NULLS LAST для `lastName`/`email` (BR10); вираз для `q` по повному імені (генероване поле vs `concat_ws` vs OR по двох полях).
- **Q5.** Як підтягувати `company { id, name }` без N+1 і без витоку видаленої: `include` + пост-обробка (ADR 0006 п. 7: to-one `include` не фільтрується) чи join з умовою `deleted_at IS NULL`; чи має запис контакта працювати з `company` у відповіді update/restore (AC3.1, AC6.1).
- **Q6.** Розбиття PR, якщо розмір зашкодить: S0 (борг) можна виділити окремим PR **перед** контактами (AC0.8 тоді виконується тривіально); restore/корзину (S6, AC4.21) — окремим, як дозволено в CRM-007 Q6.
- **Q7.** Місце спільних хелперів S0 (`test/support/…` vs `src/test-support`), доступність для `src/**/*.spec.ts`, спосіб автоматизації AC0.5 (unit-тест vs правило `no-irregular-whitespace`/`no-misleading-character-class`/власне правило ESLint).

## Definition of Ready (ORCHESTRATION §4)

- [x] У `brief.md` (CRM-007, розділ «Скоуп CRM-036») є проблема, цінність, скоуп, out-of-scope.
- [x] У `spec.md` кожна story (S0–S8) має AC Given/When/Then, включно з негативними кейсами, ізоляцією (S7, T1–T10, T5) і гонками.
- [x] Відкриті питання розв'язані або винесені: блокуючих для користувача немає; питання Q1–Q7 архітектору не блокують.
- [x] Завдання вміщується в один вертикальний зріз (S0 — запасний варіант окремого PR, Q6).
