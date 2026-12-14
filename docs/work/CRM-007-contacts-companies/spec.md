# CRM-007: Компанії (перший CRM-зріз M7) — Specification

- **Автор:** @business-analyst, 2026-12-14
- **Вхід:** `brief.md` (з дефолтами PM), ADR 0004, ADR 0005, `docs/work/CRM-006-workspaces/spec.md` (BR1 назви), `docs/work/CRM-032-members/design.md` (порядок помилок, 404-правила), скіл `tenant-isolation` (T1–T10), `src/common/{pagination,code-points,uuid-or-not-found.pipe}.ts`
- **Наступний етап:** @solution-architect (`design.md`)
- **Скоуп:** лише **компанії**. Контакти і зв'язок контакт→компанія — CRM-036 (окремий PR); у цій спеці контактів немає, лише BR19 як інтерфейс для CRM-036.

> **Прийняті дефолти PM (brief):** member створює/редагує, видаляє й відновлює admin+; без hard delete/purge; назва компанії не унікальна; soft delete не каскадується. У цій спеці вони не переглядаються.
>
> **Позначення маршрутів.** `W` — воркспейс, де викликач член; база `/v1/workspaces/:workspaceId/companies` (ADR 0004). Помилки — формат `AllExceptionsFilter` (`{ statusCode, error, message, path, timestamp }`; `message` для 400 — масив рядків, кожен починається з назви поля). Порядок перевірок (як у CRM-032): 401 → 404 (воркспейс, guard) → 403 (`@MinRole`, guard) → 404 (невалідний `:companyId`, pipe) → 400 (тіло/query) → 403 за значенням query (`deleted=only`, сервіс) → 404/інше (сервіс).

## Глосарій

| Термін | Значення |
| --- | --- |
| **Workspace / Member / Роль** | Як у CRM-006: тенант; членство з роллю `owner` > `admin` > `member`; роль лише з БД на кожному запиті. |
| **Company (компанія)** | Організація-клієнт/партнер у спільній базі воркспейсу. Належить рівно одному воркспейсу. Назва неунікальна. |
| **Активна компанія** | `deletedAt = null`. Видима у списку, `GET`, `PATCH`. |
| **Видалена компанія (корзина)** | `deletedAt ≠ null` (soft delete). Невидима на всіх звичайних read-шляхах; доступна лише в `GET ...?deleted=only` і через restore. |
| **Корзина** | Список видалених компаній воркспейсу: `GET .../companies?deleted=only` (admin+). |
| **Restore** | Повернення видаленої компанії в активні з усіма полями як були. |
| **Not found (компанії)** | Єдина 404-відповідь `Company not found` для: невалідного id, неіснуючого, чужого воркспейсу, видаленого (там, де запис має бути активним), активного (там, де потрібен видалений: restore). Відповіді нерозрізнювані. |
| **Contact, Deal, Pipeline, Stage, Activity** | Поза скоупом CRM-007 (CRM-036..039). |

## Ролі

`owner`, `admin`, `member` у W; **не-член** (немає membership у W); **анонім** (немає валідної сесії).

| Дія | member | admin | owner | не-член / невідомий W | анонім |
| --- | --- | --- | --- | --- | --- |
| list (активні), get | ✓ | ✓ | ✓ | 404 `Workspace not found` | 401 |
| create, update | ✓ | ✓ | ✓ | 404 `Workspace not found` | 401 |
| delete (soft) | 403 | ✓ | ✓ | 404 `Workspace not found` | 401 |
| restore | 403 | ✓ | ✓ | 404 `Workspace not found` | 401 |
| list `deleted=only` (корзина) | 403 | ✓ | ✓ | 404 `Workspace not found` | 401 |

admin і owner рівні в усіх діях цього тікета.

## Відповідь компанії (`CompanyView`)

Рівно ключі: `id` (uuid), `name` (string), `website` (string | null), `industry` (string | null), `phone` (string | null), `notes` (string | null), `createdAt`, `updatedAt` (ISO-8601), `deletedAt` (ISO-8601 | null). Без `workspaceId` (воркспейс уже в шляху; не віддаємо зайвого), без службових полів БД. `deletedAt` є завжди: `null` для активних, дата для записів корзини. Однакова форма для create/get/update/restore і для елементів списку (BR13).

---

## Stories

### S1. Створення компанії
Як member/admin/owner воркспейсу, я хочу додати компанію з назвою та необов'язковими реквізитами, щоб вести спільну базу клієнтів.

**Acceptance criteria** (`POST /v1/workspaces/W/companies`, body `{ name, website?, industry?, phone?, notes? }`)
- AC1.1 (happy, мінімум) Given member W When `POST` `{ "name": "Acme" }` Then 201; тіло — `CompanyView`: `name: "Acme"`, `website/industry/phone/notes: null`, `deletedAt: null`, `id` — uuid, `createdAt` = `updatedAt` ≈ now; у БД рівно 1 новий рядок із `workspace_id = W`.
- AC1.2 (happy, усі поля) Given admin W When `POST` `{ "name": "Acme", "website": "https://acme.test/about", "industry": "Software", "phone": "+380 (44) 123-45-67 ext. 2", "notes": "Рядок 1\nРядок 2" }` Then 201; усі поля повернуто й збережено дослівно (після trim, BR1–BR5): `phone` без нормалізації, `notes` зберігає `\n`.
- AC1.3 (ролі) Given member, admin, owner When кожен створює компанію Then 201 для всіх трьох.
- AC1.4 (trim) Given `name: "  Acme Sales \t"` When create Then 201, `name = "Acme Sales"`; внутрішні пробіли не змінюються (`"A  B"` лишається `"A  B"`). Те саме trim для `website`, `industry`, `phone`, `notes` (зовнішні пробіли/переводи рядків обрізаються; внутрішні — ні).
- AC1.5 (межі name, 400/201) Given name після trim: 0 символів (`""`, `"   "`, `"\t\n"`, `"　"`) → 400; 1 символ → 201; 200 code points → 201; 201 → 400; `"😀".repeat(200)` → 201, `"😀".repeat(201)` → 400 (довжина в Unicode code points). 400: `message` містить `name`; нових рядків немає.
- AC1.6 (тип/відсутність name, 400) Given тіло `{}`, порожнє, не-JSON, `{ "name": null }`, `{ "name": 123 }`, `{ "name": ["a"] }`, `{ "name": {} }` Then 400, `message` містить `name`; нових рядків немає.
- AC1.7 (керуючі та невидимі символи в name, 400) Given name містить усередині `\u0000`, `\n`, `\r`, `\t` (Cc) або символ категорії Cf, крім ZWJ/ZWNJ (`​`, `⁠`, `﻿` усередині, `‮`, `⁦`, LRM/RLM, soft hyphen `­`) Then 400, `message` містить `name`; не 500, нових рядків немає. Крайні пробільні символи (в т.ч. ` `, `﻿`, `\n`) обрізає trim (AC1.4), а не помилка.
- AC1.8 (ZWJ/ZWNJ дозволені) Given name `"👩‍💻 Studio"` (з ZWJ) і `"می‌خواهم"` (з ZWNJ) When create Then 201, назва збережена дослівно.
- AC1.9 (unicode і спецсимволи дослівно) Given name `"Ательє «Київ» — 北京 🚀"`, `"<script>alert(1)</script>"`, `"'; DROP TABLE companies;--"` When create Then 201, повернуто й збережено дослівно (без екранування/санітизації/нормалізації/зміни регістру); таблиця ціла.
- AC1.10 (дублікати назв дозволені) Given у W є «Acme» When create «Acme» ще раз і `"acme"` Then 201 кожного разу, різні `id`; в іншому воркспейсі «Acme» теж 201 (BR2).
- AC1.11 (website, валідні) Given `website` ∈ {`"https://acme.test"`, `"http://acme.test/path?q=1#h"`, `"HTTPS://Acme.test"`, `"http://localhost:3000"`, `"https://xn--80ak6aa92e.com"`, `"https://acme.test/" + 'a' × до довжини 2048`} When create Then 201; значення повертається дослівно після trim (без нормалізації регістру, без дописування `/`, BR3).
- AC1.12 (website, невалідні, 400) Given `website` ∈ {`""`, `"   "`, `"acme.test"` (без схеми), `"www.acme.test"`, `"ftp://acme.test"`, `"javascript:alert(1)"`, `"data:text/html,x"`, `"mailto:a@acme.test"`, `"//acme.test"`, `"http:acme.test"` (без `//`), `"https://"`, `"https://user:pass@acme.test"` (облікові дані в URL), `"https://acme .test"` (пробіл усередині), `"https://acme.test/\u0000"`, рядок із 2049 code points, `123`, `["x"]`, `{}`} Then 400, `message` містить `website`; нових рядків немає.
- AC1.13 (industry) Given `industry` `"Software"` → 201; 100 code points → 201; 101 → 400; `""`/`"   "` → 400; містить Cc або Cf (крім ZWJ/ZWNJ) → 400; `123`/`[]` → 400. `message` містить `industry`.
- AC1.14 (phone) Given `phone` `"+380441234567"`, `"(044) 123-45-67"`, `"ext. 5 / ddi 12"`, `"abc"` → 201 (формат не перевіряється, BR4); 50 code points → 201; 51 → 400; `""`/`"   "` → 400; Cc/Cf (крім ZWJ/ZWNJ) → 400; не-рядок → 400. `message` містить `phone`.
- AC1.15 (notes) Given `notes` 5000 code points → 201; 5001 → 400; `""`/`"   "` → 400; текст із `\n`, `\r\n`, `\t` усередині → 201 (збережено дослівно); `\u0000` або інший Cc, окрім `\n`, `\r`, `\t`, або Cf (крім ZWJ/ZWNJ) → 400; не-рядок → 400. `message` містить `notes`. `<b>x</b>` зберігається дослівно (plain text, BR5).
- AC1.16 (null у create) Given `{ "name": "A", "website": null, "industry": null, "phone": null, "notes": null }` When create Then 201, ці поля `null` (еквівалентно відсутнім). `{ "name": null }` — 400 (AC1.6).
- AC1.17 (кілька помилок) Given `{ "name": "", "website": "x" }` When create Then 400, `message` містить і `name`, і `website`; нічого не створено.
- AC1.18 (mass assignment, T6) Given тіло `{ "name": "X", "id": "<uuid>", "workspaceId": "<uuid WB>", "deletedAt": "2000-01-01T00:00:00Z", "createdAt": "2000-01-01T00:00:00Z", "updatedAt": "2000-01-01T00:00:00Z", "role": "owner", "foo": 1 }` When create у W Then 201; `id` згенеровано сервером (≠ з тіла), `createdAt`/`updatedAt` ≈ now, `deletedAt: null` (компанія активна й видима у списку), запис у W (не в WB; WB не змінено); `foo` ігнорується; відповідь не містить `foo`/`workspaceId`.
- AC1.19 (workspaceId лише з шляху) Given `?workspaceId=<uuid WB>` у query і/або заголовок `X-Workspace-Id: <uuid WB>` When create у W Then запис створено у W; WB не змінено.
- AC1.20 (auth) Given немає cookie / сміттєва / прострочена / відкликана (після logout) сесія When `POST` Then 401 (єдиний формат, без створення).
- AC1.21 (не-член) Given користувач не член W (або W неіснуючий/невалідний) When `POST` з валідним і з невалідним тілом Then 404 `Workspace not found` (однаково); нічого не створено.
- AC1.22 (розмір тіла) Given body > 100 KB When create Then 413 (глобальне обмеження, CRM-005 BR8); нічого не створено.

### S2. Перегляд компанії
Як член воркспейсу, я хочу відкрити компанію за id, щоб побачити її реквізити.

**Acceptance criteria** (`GET /v1/workspaces/W/companies/:companyId`)
- AC2.1 (happy) Given активна компанія C у W, будь-яка роль When `GET` Then 200, тіло — `CompanyView` зі значеннями з БД (рівно ключі BR13), `deletedAt: null`.
- AC2.2 (id у різному регістрі) Given uuid C у верхньому регістрі When `GET` Then 200 (uuid нечутливий до регістру), `id` у відповіді — канонічний нижній регістр.
- AC2.3 (not found) Given `:companyId` — uuid, якого немає в БД Then 404 `Company not found`.
- AC2.4 (невалідний id → 404, не 400/500) Given `:companyId` ∈ `MALFORMED_IDS` (`abc`, `123`, `'; DROP TABLE…`, uuid із зайвим символом тощо) Then 404 `Company not found`, відповідь (без `path`/`timestamp`) така сама, як у AC2.3; запит не доходить до PostgreSQL.
- AC2.5 (видалена невидима) Given C видалена (S5) When `GET` будь-якою роллю, включно з owner Then 404 `Company not found` — така сама відповідь, як для неіснуючої (BR8).
- AC2.6 (лише читання) Given AC2.1 Then виклик не змінює рядок (`updatedAt` та решта незмінні).
- AC2.7 (auth) Given без валідної сесії / відкликана Then 401 (не 404).
- AC2.8 (не-член) Given не член W When `GET` Then 404 `Workspace not found` (T1).

### S3. Часткове оновлення компанії
Як член воркспейсу, я хочу змінити окремі поля компанії або очистити необов'язкові, щоб дані лишались актуальними.

**Acceptance criteria** (`PATCH /v1/workspaces/W/companies/:companyId`, body — підмножина `{ name, website, industry, phone, notes }`)
- AC3.1 (happy, часткове) Given активна C `{ name: "Old", website: "https://a.test", industry: "IT", phone: "1", notes: "n" }` When member `PATCH { "name": "  New  " }` Then 200; `name = "New"`, решта полів **без змін**; `createdAt` без змін; `updatedAt` > попереднього; тіло — повний `CompanyView`; БД збігається з відповіддю.
- AC3.2 (кілька полів) Given AC3.1 When `PATCH { "industry": "Retail", "phone": "+1" }` Then 200; змінені лише ці два поля.
- AC3.3 (null очищує необов'язкові) Given AC3.1 When `PATCH { "website": null, "industry": null, "phone": null, "notes": null }` Then 200; ці поля `null` у відповіді й у БД; `name` без змін.
- AC3.4 (відсутній ключ ≠ null) Given AC3.1 When `PATCH { "notes": "x" }` Then `website`, `industry`, `phone` лишаються (не очищуються).
- AC3.5 (name не можна очистити) Given AC3.1 When `PATCH { "name": null }`, `{ "name": "" }`, `{ "name": "   " }` Then 400, `message` містить `name`; запис і `updatedAt` без змін.
- AC3.6 (порожнє тіло, 400) Given `PATCH` з `{}`, порожнім тілом, не-JSON, або лише невідомі/службові ключі (`{ "workspaceId": "…" }`, `{ "id": "…" }`, `{ "deletedAt": null }`, `{ "foo": 1 }`) Then 400 (`message` — «потрібне хоча б одне поле: name, website, industry, phone, notes»); запис без змін. Для валідного UUID 400 тіла іде раніше за перевірку існування компанії (AC3.10).
- AC3.7 (валідація полів) Given PATCH з полями, що порушують правила BR1–BR5 (name 201 символ; `website: "acme.test"`; `industry` 101; `phone` 51; `notes` 5001; `""` в optional; Cc/Cf; не-рядки) Then 400, `message` містить назву кожного поля-порушника; запис без змін, `updatedAt` без змін. Частково валідний запит (`{ "name": "Ok", "website": "x" }`) — 400 без жодних змін (атомарність).
- AC3.8 (повтор тих самих значень) Given `PATCH` зі значеннями, що вже збережені Then 200, `CompanyView` тієї самої компанії (дані не змінились); значення `updatedAt` не нижче попереднього.
- AC3.9 (mass assignment, T6) Given `PATCH { "name": "N", "id": "<інший uuid>", "workspaceId": "<uuid WB>", "deletedAt": "2000-01-01T00:00:00Z", "createdAt": "2000-01-01T00:00:00Z", "updatedAt": "2000-01-01T00:00:00Z" }` Then 200; змінилось лише `name`; `id`, `createdAt` без змін, `updatedAt` ≈ now (не з тіла), `deletedAt` лишилось `null` (компанія не видалена), компанія лишилась у W; `PATCH { "name": "N", "deletedAt": null }` для активної — теж лише `name`.
- AC3.10 (not found) Given `:companyId` неіснуючий, чужого воркспейсу, невалідний (`MALFORMED_IDS`) або **видалений** Then 404 `Company not found` (однакова відповідь) для валідного тіла PATCH; видалена компанія не змінюється й не відновлюється. Пріоритет помилок: для **валідного UUID** невалідне тіло PATCH дає 400 раніше за перевірку існування (404) — валідація тіла виконується pipe-ом до сервісу (погоджено в design.md).
- AC3.11 (ролі) Given member, admin, owner When `PATCH` Then 200 для всіх.
- AC3.12 (auth/не-член) Given без сесії → 401; не-член W → 404 `Workspace not found` (T2); запис без змін.
- AC3.13 (гонка update vs delete, int) Given активна C When одночасно `PATCH` і `DELETE` (admin), повтор ≥ 10 разів Then `DELETE` 204; `PATCH` 200 (виконався до видалення) або 404 (після); у БД після завершення `deletedAt ≠ null`; жодного стану, де PATCH «воскресив» запис (PATCH не змінює `deletedAt`).

### S4. Список, пошук, фільтр, сортування, пагінація
Як член воркспейсу, я хочу переглядати компанії списком із пошуком за назвою, фільтром за галуззю, сортуванням і сторінками, щоб швидко знаходити потрібну.

**Acceptance criteria** (`GET /v1/workspaces/W/companies?q=&industry=&sort=&order=&limit=&offset=&deleted=`)
- AC4.1 (happy, формат і дефолти, ADR 0005) Given у W 3 активні компанії Then `GET` без параметрів → 200 `{ items, total: 3, limit: 20, offset: 0 }`; кожен елемент — `CompanyView`; усі `deletedAt: null`; порядок за замовчуванням — `createdAt` ↓ (найновіша перша), при рівності — за `id` (BR10).
- AC4.2 (порожній воркспейс) Given у W немає компаній Then 200 `{ items: [], total: 0, limit: 20, offset: 0 }`.
- AC4.3 (пагінація: межі, 400) Given `limit` ∈ {`0`, `-1`, `101`, `abc`, `1.5`, `""`} або `offset` ∈ {`-1`, `1000001`, `abc`, `1.5`} Then 400, `message` містить `limit` / `offset`. `limit=1`, `limit=100`, `offset=0`, `offset=1000000` → 200 (limit/offset у відповіді — застосовані значення).
- AC4.4 (пагінація: вікна) Given 45 активних компаній, `sort=name&order=asc` When сторінки `limit=20&offset=0/20/40` Then 20/20/5 елементів; сторінки не перетинаються, об'єднання = усі 45, без пропусків; `total = 45` на кожній.
- AC4.5 (offset за межами) Given 3 компанії When `offset=100` Then 200, `items: []`, `total: 3`, `offset: 100`.
- AC4.6 (повний порядок, ADR 0005 п. 3) Given 30 компаній із **однаковим** `createdAt` (і окремо — однаковою `name`) When `GET` по сторінках для кожного `sort` Then жодних дублів/пропусків між сторінками; повторний запит дає той самий порядок.
- AC4.7 (sort/order, happy) Given компанії з різними `name`/`createdAt`/`updatedAt` When `sort ∈ {name, createdAt, updatedAt}` × `order ∈ {asc, desc}` Then 200 і порядок відповідає полю й напрямку (для `name` — лише на тестових назвах одного регістру/алфавіту, BR10); `sort` без `order` → завжди `desc` (BR10, і для `name`); `order` без `sort` сортує `createdAt` у заданому напрямку.
- AC4.8 (sort/order, 400) Given `sort` ∈ {`notes`, `deletedAt`, `id`, `CreatedAt`, `created_at`, `""`, `name,asc`}, `order` ∈ {`ASC`, `up`, `""`}, або повторений параметр (`sort=name&sort=createdAt`) Then 400, `message` містить `sort` / `order`; не 500.
- AC4.9 (q: підрядок, регістр) Given назви `"Acme Corp"`, `"ACME Ltd"`, `"Beta Acme"`, `"Gamma"`, `"Компанія Ромашка"` When `q=acme` Then `total: 3` (перші три), у порядку за дефолтом; `q=ACME` — те саме; `q=ромашка` → знаходить `"Компанія Ромашка"` (case-insensitive для кирилиці); `q=zzz` → `items: []`, `total: 0`.
- AC4.10 (q: підрядок будь-де) Given `"Acme Corp"` When `q=cme`, `q=Corp`, `q=e C` (з пробілом) Then знайдено; `q` шукає тільки в `name` (не в `notes`/`website`/`industry`/`phone`).
- AC4.11 (q: екранування % _ \\) Given назви `"100% Pure"`, `"Acme_Corp"`, `"AcmeXCorp"`, `"back\\slash"`, `"Plain"` When `q=%` Then лише `"100% Pure"`; `q=_` → лише `"Acme_Corp"`; `q=e_C` → лише `"Acme_Corp"` (а не `"AcmeXCorp"`); `q=\\` → лише `"back\\slash"`; `q=%%` → `items: []`; `q=%ain` не знаходить `"Plain"` через wildcard-семантику (знаходить лише буквальний `%ain`, його немає → `[]`). Жодних 500.
- AC4.12 (q: trim і порожній) Given `q=%20acme%20` Then 200, поводиться як `q=acme`; `q=` або `q=%20%20` → 200, фільтр не застосовується (як без `q`).
- AC4.13 (q: межі) Given `q` довжиною 100 code points → 200; 101 → 400, `message` містить `q`; `q` із `\u0000` або іншим Cc → 400 (не 500); повторений `q` (`q=a&q=b`) → 400.
- AC4.14 (industry: точний збіг, регістр) Given галузі `"Software"`, `"software"`, `"SOFTWARE"`, `"Software dev"`, `null` When `industry=software` Then знайдено перші три (case-insensitive, точний збіг усього значення, BR7); `"Software dev"` і `null` — ні; `industry=Soft` → `[]`; `industry=%` → `[]` (не wildcard); `industry=` (порожнє/пробіли) → 200, фільтр не застосовується.
- AC4.15 (industry: межі) Given `industry` 100 code points → 200; 101 → 400, `message` містить `industry`; Cc (`\u0000`) → 400.
- AC4.16 (комбінація фільтрів і total) Given `q=acme&industry=software&sort=name&order=asc&limit=1&offset=1` Then фільтри поєднуються через AND; `total` — кількість записів, що відповідають усім фільтрам (не лише на сторінці); `items` — відповідне вікно.
- AC4.17 (видалені не в списку) Given 5 активних і 2 видалені Then `GET` (без `deleted`) і `deleted=exclude` → `total: 5`, жодного елемента з `deletedAt ≠ null`; `q`/`industry`, що збігаються з видаленою, її **не** повертають.
- AC4.18 (корзина, admin+) Given 5 активних і 2 видалені When admin/owner `GET ?deleted=only` Then 200, `total: 2`, лише видалені, кожен з `deletedAt` = ISO-дата; `q`, `industry`, `sort`, `order`, `limit`, `offset` працюють так само, як для активних; активних у відповіді немає.
- AC4.19 (корзина, member → 403) Given member When `?deleted=only` Then 403 (`statusCode: 403`, `message` `Insufficient role`, єдиний формат); для валідного запиту; за невалідного значення іншого параметра (`limit=0`) — 400 пріоритетніше (перевірка значення query йде перед роллю за значенням, порядок у шапці). Явне `deleted=exclude` для member → 200.
- AC4.20 (deleted: значення, 400) Given `deleted` ∈ {`all`, `true`, `ONLY`, `""`, `1`}, або повторений (`deleted=only&deleted=exclude`) Then 400, `message` містить `deleted` (для будь-якої ролі, включно з member: 400, не 403).
- AC4.21 (невідомі query-ключі) Given `?foo=1&workspaceId=<uuid WB>` Then ігноруються (ADR 0005 п. 1; дані лише з W).
- AC4.22 (лише читання, T4) Given будь-який запит списку Then жодного рядка не змінено; список W не містить жодної компанії з B.
- AC4.23 (auth/не-член) Given без сесії → 401; не-член W → 404 `Workspace not found`.
- AC4.24 (видалення/відновлення відображається) Given компанія в списку When admin її видаляє Then наступний `GET` — вона зникла, `total` −1, а в `deleted=only` з'явилась; після restore — навпаки.

### S5. Видалення компанії (soft delete)
Як admin/owner, я хочу прибрати компанію зі списків без втрати даних, щоб при потребі її відновити.

**Acceptance criteria** (`DELETE /v1/workspaces/W/companies/:companyId`)
- AC5.1 (happy) Given активна C, admin/owner When `DELETE` Then 204 без тіла; у БД рядок **лишається**, `deletedAt ≈ now`, решта полів без змін; `updatedAt` оновлено.
- AC5.2 (невидима після видалення, BR8) Given AC5.1 Then `GET /:id` → 404, `PATCH /:id` → 404, список (без `deleted`) не містить C, `?q=<назва C>` не знаходить C, повторний `DELETE` → 404 `Company not found`.
- AC5.3 (повторний delete → 404) Given C уже видалена When admin `DELETE` ще раз Then 404 `Company not found` (не 204); `deletedAt` не змінилось (не «подовжується»).
- AC5.4 (member → 403) Given member When `DELETE` існуючої активної C Then 403 (єдиний формат); C лишилась активною, `deletedAt = null`, `updatedAt` без змін. Те саме для неіснуючого/видаленого/невалідного `:companyId` — 403 (перевірка ролі йде перед перевіркою id, як у CRM-032).
- AC5.5 (admin і owner рівні) Given admin і owner When кожен видаляє свою активну компанію Then 204 для обох.
- AC5.6 (not found) Given `:companyId` неіснуючий, чужого воркспейсу, невалідний (`MALFORMED_IDS`) Then 404 `Company not found` (однаково); нічого не змінено.
- AC5.7 (дублікат назви після видалення) Given C («Acme») видалена When створюється нова «Acme» Then 201 (назва неунікальна); обидві існують (одна в корзині).
- AC5.8 (не hard delete) Given AC5.1 Then жоден ендпойнт не видаляє рядок фізично; кількість рядків `companies` у БД не зменшилась.
- AC5.9 (атомарність при конкуренції, int) Given активна C When 5 паралельних `DELETE` (admin) Then рівно одна відповідь 204, решта 404; `deletedAt` проставлено один раз.
- AC5.10 (auth/не-член) Given без сесії → 401; не-член W → 404 `Workspace not found`; рядок не змінено.
- AC5.11 (роль з БД, а не зі старої сесії) Given admin, якого щойно понижено до member прямо в БД When `DELETE` з тією самою сесією Then 403; компанія не видалена.

### S6. Відновлення компанії і корзина
Як admin/owner, я хочу переглянути корзину й відновити помилково видалену компанію, щоб команда знову її бачила.

**Acceptance criteria** (`POST /v1/workspaces/W/companies/:companyId/restore`; список — S4 AC4.18)
- AC6.1 (happy) Given видалена C When admin/owner `POST .../restore` (без тіла) Then 200, тіло — `CompanyView` із `deletedAt: null` і **усіма полями як до видалення** (`name`, `website`, `industry`, `phone`, `notes`, `createdAt`, `id` без змін); `updatedAt` оновлено (≥ значення до restore).
- AC6.2 (знову видима) Given AC6.1 Then `GET /:id` → 200, список містить C, `deleted=only` — не містить; `PATCH` працює.
- AC6.3 (restore активної → 404) Given активна C When admin `restore` Then 404 `Company not found` (BR9, не 200 і не 409); C не змінилась (`updatedAt` без змін).
- AC6.4 (повторний restore → 404) Given AC6.1 When `restore` ще раз Then 404 `Company not found`.
- AC6.5 (not found) Given `:companyId` неіснуючий, чужого воркспейсу, невалідний (`MALFORMED_IDS`) Then 404 `Company not found` — те саме тіло, що в AC6.3.
- AC6.6 (member → 403) Given member When `restore` видаленої C Then 403; C лишається видаленою (`deletedAt ≠ null` без змін). Для неіснуючого/активного/невалідного id — теж 403 (роль перед id).
- AC6.7 (без конфлікту назв, BR2) Given видалена C «Acme» і нова активна «Acme» When restore C Then 200, обидві активні, різні `id` (409 не виникає — назва неунікальна).
- AC6.8 (атомарність, int) Given видалена C When 5 паралельних `restore` Then рівно одна 200, решта 404.
- AC6.9 (цикл delete→restore→delete) Given активна C When delete → restore → delete → restore Then кожен крок 204/200/204/200, стан відповідає; дані полів без змін.
- AC6.10 (тіло ігнорується) Given `restore` з тілом `{ "name": "Hack", "deletedAt": null, "workspaceId": "<WB>" }` Then тіло ігнорується: `name` лишається старим; C у W.
- AC6.11 (auth/не-член) Given без сесії → 401; не-член W → 404 `Workspace not found`; рядок не змінено.
- AC6.12 (корзина як read-шлях) Given AC4.18, AC4.19: корзина доступна лише admin+; member → 403.

### S7. Ізоляція воркспейсів (T1–T10)
Як член воркспейсу A, я хочу, щоб компанії воркспейсу B були недоступні й невидимі мені, щоб дані клієнтів різних воркспейсів не змішувалися.

Фікстура `createTenantFixture`: A (ownerA, adminA, memberA, multi=owner), B (ownerB, multi=member), outsider. `cB` — компанія в B (створена ownerB через API); `cBdel` — видалена компанія B. Дві осі 404: чужий/невідомий/невалідний `workspaceId` → `Workspace not found` (guard); чужий/невідомий/невалідний `companyId` при власному `workspaceId` → `Company not found` (сервіс/pipe).

**Acceptance criteria**
- AC7.1 (T1, GET) Given outsider (не член A і B) і ownerA When `GET /A/companies/<cA>` outsider-ом → 404 `Workspace not found`; `GET /A/companies/<cB>` ownerA-м → 404 `Company not found`; `GET /B/companies/<cB>` ownerA-м (не член B) → 404 `Workspace not found`; у тілах жодних даних B (назва, поля, id).
- AC7.2 (T2, PATCH) Given `PATCH` на `/A/companies/<cB>` (ownerA), `/B/companies/<cB>` (ownerA, не член B), `/A/companies/<cA>` (outsider) з валідним тілом Then 404 (відповідно `Company`/`Workspace`/`Workspace not found`); знімок рядків B і A (`snapshotCompanies`: усі колонки, включно з `updatedAt`, `deletedAt`) без змін.
- AC7.3 (T3, DELETE і restore) Given `DELETE /A/companies/<cB>`, `DELETE /B/companies/<cB>` (ownerA), `POST /A/companies/<cBdel>/restore`, `POST /B/companies/<cBdel>/restore` (ownerA, не член B) Then 404 (`Company not found` / `Workspace not found`); `cB` лишається активною, `cBdel` — видаленою, жодний рядок не змінено й не видалено.
- AC7.4 (T4, список і корзина) Given у A і B є компанії з однаковими назвами/галуззю й спільним `q` When ownerA `GET /A/companies` (будь-які `q`, `industry`, `sort`, `limit=100`, `deleted=only`) Then `items` і `total` містять лише записи A; жодного `id` з B; `total` не залежить від кількості компаній у B. Те саме для admin/member A. `GET /B/companies` ownerA-м → 404 `Workspace not found`.
- AC7.5 (T5, посилання на чуже — немає в цьому зрізі) Given компанії не мають зв'язків (CRM-036 додасть `contact.companyId`) When у тілі create/PATCH передано `workspaceId`/`id` чужого воркспейсу Then вони ігноруються (AC1.18, AC3.9), створений/змінений запис — у A. Перевірку «зв'язок із чужою компанією → 404, нічого не створено» перенесено в CRM-036 (див. BR19).
- AC7.6 (T6, mass assignment) AC1.18, AC1.19, AC3.9, AC4.21, AC6.10 виконуються в e2e-наборі T6: `workspaceId`, `id`, `deletedAt`, `createdAt`, `updatedAt` у body/query/заголовку не впливають ні на воркспейс, ні на ідентифікатор, ні на стан видалення.
- AC7.7 (T7, ролі) Given memberA When `DELETE /A/companies/<cA>`, `POST /A/companies/<cA>/restore`, `GET /A/companies?deleted=only` Then 403; рядок `cA` без змін (знімок); adminA/ownerA — дозволено. member на `GET/POST/PATCH` — дозволено (AC1.3, AC2.1, AC3.11).
- AC7.8 (T8, анонім) Given немає cookie / сміттєва cookie When кожен з 6 маршрутів (list, create, get, patch, delete, restore) Then 401 у єдиному форматі (навіть для неіснуючих/чужих ідентифікаторів, 401 перед 404).
- AC7.9 (T9, відкликана сесія) Given користувач виконав `POST /v1/auth/logout`, access cookie ще не сплила When кожен з 6 маршрутів Then 401.
- AC7.10 (T10, неіснуючі та невалідні id) Given `workspaceId` ∈ {`randomUUID()`, `MALFORMED_IDS`} Then усі 6 маршрутів дають той самий 404 `Workspace not found`, що й для чужого B (порівняння тіла без `path`/`timestamp`); `companyId` ∈ {`randomUUID()`, `MALFORMED_IDS`, uuid компанії B, uuid видаленої компанії A} при власному `workspaceId` (get/patch/delete для активного статусу) дають той самий 404 `Company not found`.
- AC7.11 (колишній член) Given користувач був членом A і членство видалено When він викликає будь-який з 6 маршрутів A (з ще дійсною сесією) Then 404 `Workspace not found`; його раніше створені компанії лишились у A.
- AC7.12 (multi: роль залежить від воркспейсу) Given `multi` — owner A і member B When `DELETE /B/companies/<cB>` Then 403 (роль у B — member); `DELETE /A/companies/<cA>` → 204.
- AC7.13 (сторож маршрутів) Given `test/workspace-routes.e2e-spec.ts` Then шість нових маршрутів (`GET|POST /v1/workspaces/:workspaceId/companies`, `GET|PATCH|DELETE .../companies/:companyId`, `POST .../companies/:companyId/restore`) автоматично перебираються: не-член отримує 404 на кожному; параметр називається `workspaceId`; жоден маршрут не прихований від OpenAPI (`/docs-json` містить усі шість зі статусами 2xx, 400, 401, 403, 404 за застосовністю).
- AC7.14 (видалення воркспейсу — не в цьому зрізі) Given компанії мають FK на воркспейс з каскадом Then видалення воркспейсу (CRM-034) видаляє його компанії (враховуючи видалені); це не перевіряється в CRM-007 (немає ендпойнта).

---

## Бізнес-правила

**BR1. Назва компанії.** Рядок; перед валідацією `trim()` (усі ECMAScript-пробіли: `\t`, `\n`, NBSP, U+2000–200A, U+3000, U+FEFF…); після trim довжина **1…200 Unicode code points** (`"😀"` = 1; не UTF-16 і не байти). Внутрішні пробіли не схлопуються. Усередині заборонено: керуючі символи Unicode Cc (включно з `\u0000`, `\n`, `\r`, `\t`) і символи категорії `\p{Cf}`, **крім** U+200C (ZWNJ) і U+200D (ZWJ) — як у `WorkspaceName` (CRM-006 BR1 + security #3). Решта Unicode (кирилиця, CJK, емодзі, розділові знаки, `<>`, лапки) дозволена. Збереження дослівно після trim: без зміни регістру, без Unicode-нормалізації, без санітизації/екранування (plain text, XSS-захист — відповідальність клієнта). Не-рядок/`null`/відсутнє при create → 400; `message` містить `name`. Ліміт 200 (а не 100 як у воркспейсу) — вибір BA: юридичні назви компаній довші за назви воркспейсів; міняється лише разом зі спекою. Дешева верхня межа сирого рядка перед trim — рішення архітектора (за аналогією 2×).

**BR2. Назва не унікальна.** Дублікати (у т.ч. що відрізняються лише регістром) дозволені в одному воркспейсі й між воркспейсами, також серед активних і видалених; restore ніколи не дає 409 через назву.

**BR3. `website`** (необов'язкове). Після trim: рядок довжиною 1…2048 code points; має починатися зі схеми `http://` або `https://` (регістр схеми довільний); має розбиратися як URL (WHATWG) з непорожнім хостом; **без облікових даних** (`user:pass@`); без пробілів/керуючих символів (Cc) усередині; без незакодованих символів `` \ " < > ` { } | ^ `` (їх треба кодувати як `%XX`; `\` WHATWG трактує як `/`, тож `https://evil.test\@good.test` вів би на `evil.test` — security-review minor #1, fix round); схеми `javascript:`, `data:`, `ftp:`, `mailto:` та URL без схеми (`acme.test`, `//acme.test`) → 400. Зберігається **дослівно після trim**: без приведення регістру, без дописування схеми чи `/`, без видалення фрагмента (нормалізація не потрібна, бо за `website` немає пошуку/унікальності; менше магії — простіші тести). Вибір BA; лише http(s) гарантує, що клієнт, який рендерить поле як `<a href>`, не отримає `javascript:`-посилання.

**BR4. `phone`** (необов'язкове). Після trim: рядок 1…50 code points, будь-який формат (цифри, `+`, пробіли, дужки, дефіси, `ext.`, літери) — **без валідації E.164 і без нормалізації**; заборонені Cc і Cf (крім ZWJ/ZWNJ) за правилом BR1. Вибір BA: суворий E.164 відсікав би реальні внутрішні номери й міжнародні формати без цінності для цього зрізу; нормалізація/валідація телефону — окремий тікет, якщо знадобиться дедуплікація.

**BR5. `notes`** (необов'язкове). Після trim: 1…5000 code points, plain text; дозволені переводи рядків і табуляція усередині (`\n`, `\r`, `\t`); заборонені інші Cc (включно з `\u0000`) і Cf (крім ZWJ/ZWNJ). HTML/Markdown не інтерпретуються й не санітизуються.

**BR6. `industry`: вільний текст, не enum (рішення BA).** Правила: після trim 1…100 code points, Cc і Cf (крім ZWJ/ZWNJ) заборонені. Обґрунтування вибору: (a) brief (дефолт PM) визначає вільний текст ≤100; (b) закритий enum потребує узгодженого переліку галузей, який продукт не визначав: будь-який перелік (NACE, GICS, власний) — рішення користувача/PM і міграція при зміні, а неповний перелік змушує користувачів обирати «Інше»; (c) фільтр за `industry` залишається **стабільним** і без enum, бо визначений як точний збіг цілого значення без урахування регістру (BR7), тому `"Software"`, `"software"`, `"SOFTWARE"` — одна група. Свідомий компроміс: `"Software"` ≠ `"Software dev"` ≠ `"ПЗ"` — клієнт сам тримає словник значень; довідник/enum/нормалізація галузей — окремий тікет, якщо в CRM з'являться звіти за галуззю (M8/M9), див. Q2.

**BR7. Фільтр `industry`.** Значення query після trim: порожнє → фільтр не застосовується; інакше довжина ≤ 100 code points і без Cc, інакше 400. Порівняння — **точний збіг усього значення без урахування регістру** (Unicode-регістр, включно з кирилицею), без wildcard-семантики (`%`, `_` — буквальні символи). Компанії з `industry = null` фільтром не знаходяться. Фільтр діє на активні або на корзину залежно від `deleted`.

**BR8. Soft delete і видимість.** Видалення проставляє `deletedAt`; рядок не знищується (hard delete/purge у цьому зрізі немає). Видалена компанія **не видима на жодному read-шляху**, крім корзини: `GET /:id` → 404, `PATCH /:id` → 404, `DELETE /:id` → 404, список без `deleted=only` її не містить (і при `q`/`industry`/`sort`/будь-якій пагінації), `total` її не враховує. Єдині шляхи до видаленої: `GET ?deleted=only` (admin+) і `POST /:id/restore` (admin+). Будь-яка нова операція, що читає компанії (зокрема в CRM-036+), мусить виключати видалені, окрім явного винятку. Поля видаленого запису не змінюються (немає PATCH до restore). Видалення/відновлення оновлюють `updatedAt`.

**BR9. Рішення щодо повторних операцій (не ідемпотентні, однаково 404).** Повторний `DELETE` видаленої → 404 `Company not found`; `restore` активної (або вже відновленої) → 404 `Company not found`. Обґрунтування: (a) так зафіксовано в brief; (b) єдине правило «операція шукає запис у стані, з якого вона можлива; немає такого — 404» легко тестується й не потребує розрізнення 404/409 (відповідь не розкриває різниці між «немає» і «в іншому стані»); (c) конфліктів 409 у цьому зрізі немає: назва неунікальна (BR2), каскадів немає. Ідемпотентні 204/200 відхилено, бо маскують помилки клієнта (подвійні кліки не шкодять, але результат «відновлено» для активної вводить в оману). Рішення міняється лише разом зі спекою.

**BR10. Сортування і пагінація (ADR 0005).** `limit` 1..100 (default 20), `offset` 0..1 000 000 (default 0), неціле/поза межами → 400; відповідь `{ items, total, limit, offset }`; `total` — кількість записів, що відповідають усім фільтрам (`q`, `industry`, `deleted`). Білий список: `sort ∈ {name, createdAt, updatedAt}`, `order ∈ {asc, desc}`; значення чутливі до регістру; інакше 400. Дефолт — `sort=createdAt`, `order=desc`; `order` без `sort` застосовується до `createdAt`; `sort` без `order` → `desc` (дефолт `order` один для всіх полів). **Порядок завжди повний**: останній ключ — унікальний `id` (ADR 0005 п. 3; напрям `id` — за архітектором, але фіксований і однаковий між запитами). Порядок за `name` залежить від колації БД (регістр/кирилиця) — архітектор фіксує її в `design.md`; тести спеки покладаються лише на однорідні тестові назви (одного регістру й алфавіту). Невідомі query-ключі ігноруються.

**BR11. Пошук `q`.** Після trim: порожній → без фільтра; інакше довжина ≤ 100 code points, без Cc (включно з `\u0000`) → інакше 400. Підрядковий пошук лише за `name`, **без урахування регістру** (Unicode, включно з кирилицею), будь-яка позиція. Символи `%`, `_` і `\` у `q` трактуються **буквально** (екрануються перед підстановкою в `LIKE`/`ILIKE`; значення параметризується, не конкатенується в SQL). Повнотекстовий пошук — M9. Повторений параметр (`q=a&q=b`) → 400.

**BR12. Параметр `deleted`.** Значення `exclude` (default) | `only`; будь-яке інше (включно з `all`, регістром, порожнім, повтором) → 400 для будь-якої ролі. `only` — лише admin+ (member → 403, але 400 за невалідним значенням будь-якого параметра — раніше). Режиму `all` (активні + видалені разом) немає.

**BR13. Відповідь компанії.** Ключі рівно: `id`, `name`, `website`, `industry`, `phone`, `notes`, `createdAt`, `updatedAt`, `deletedAt`; необов'язкові поля — `null`, якщо не задані (не відсутні ключі); дати — ISO-8601 UTC; без `workspaceId`. Те саме для create (201), get/update/restore (200) і елементів списку. `notes` входить у елементи списку (одна схема на все; ≤ 5000 code points × limit 100 — прийнятний розмір; оптимізація — питання Q3).

**BR14. PATCH-семантика.** `PATCH` — часткове оновлення (не `PUT`): змінюються лише ключі, присутні в тілі; відсутній ключ = «без змін»; `null` для `website`/`industry`/`phone`/`notes` = «очистити»; `null`/`""` для `name` → 400; `""`/пробіли в optional → 400 (очищення лише через `null`, один спосіб). Тіло, що після відкидання невідомих/службових ключів (`id`, `workspaceId`, `createdAt`, `updatedAt`, `deletedAt`, `foo`) порожнє → 400. Запит атомарний: будь-яка помилка валідації → жодних змін. Повтор тих самих значень → 200. Пріоритет помилок: для валідного UUID невалідне тіло (у т.ч. порожнє) дає 400 раніше за перевірку існування компанії (404), бо тіло валідується pipe-ом до сервісу; 404 для видаленої/чужої/неіснуючої компанії повертається лише для валідного тіла (AC3.10).

**BR15. Службові й чужі поля (mass assignment).** `id`, `workspaceId`, `createdAt`, `updatedAt`, `deletedAt` та будь-які невідомі ключі в body (create, PATCH, restore) і `workspaceId` у query/заголовку ігноруються: воркспейс — лише з шляху (перевірене членство), `id`/`createdAt`/`updatedAt`/`deletedAt` призначає сервер. `deletedAt` змінюється лише `DELETE` і `restore`.

**BR16. Ролі.** Матриця вище; admin і owner рівні; member — list/get/create/update. Роль береться з БД на кожному запиті (guard), а не з сесії/токена: зміна ролі діє негайно. Перевірка `@MinRole` (403) йде **перед** перевіркою `:companyId` (404): member при `DELETE`/`restore` отримує 403 і для неіснуючого id (не розкриває нічого, чого він не знає — id і так довільний). `deleted=only` — 403 за значенням query в сервісі (після 400-валідації query).

**BR17. 404-правила.** Для всіх маршрутів з `:companyId` (get/patch/delete/restore): невалідний (не UUID-подібний) `companyId`, неіснуючий, чужого воркспейсу, видалений (для get/patch/delete), активний (для restore) → **один і той самий** 404 з `message: "Company not found"`. Невалідний id відсікається pipe `UuidOrNotFoundPipe('Company not found')` до БД; id у верхньому регістрі приймається (канонізація в нижній). Чужий/невідомий `workspaceId` → 404 `Workspace not found` (guard). Порівняння відповідей — без `path`/`timestamp`.

**BR18. Ізоляція.** Кожен запит сервісу фільтрується за `workspaceId` з `@CurrentWorkspace()` (T1–T10, скіл `tenant-isolation`); `findUnique` без `workspaceId` заборонено; update/delete/restore виконуються як `where { id, workspaceId, deletedAt <стан> }` з перевіркою `count === 1` (атомарно, без TOCTOU між перевіркою стану й записом: AC3.13, AC5.9, AC6.8). Компанії видаляються разом із воркспейсом (FK cascade, як `memberships`).

**BR19. Інтерфейс для CRM-036 (не в цьому зрізі).** Компанія може бути ціллю зв'язку лише коли вона **активна й у тому самому воркспейсі**; інакше 404 `Company not found` без створення (T5). Soft delete компанії не видаляє/не змінює контакти; відповідь контакта показує видалену компанію як `company: null`, після restore зв'язок видно знову. Деталі — спека CRM-036; у CRM-007 жодних полів/ендпойнтів контактів нема.

**BR20. Помилки валідації.** 400: `message` — масив рядків, кожен починається з назви поля (`name`, `website`, `industry`, `phone`, `notes`, `q`, `industry`, `sort`, `order`, `limit`, `offset`, `deleted`); помилки по всіх полях повертаються разом (AC1.17); 500 від некоректного вводу (NUL, дуже довгі/некоректні рядки) неприпустимі.

**BR21. Без побічних ефектів на читанні.** `GET` (list/get) нічого не змінює; не оновлює `updatedAt`.

## Доменна модель

```mermaid
erDiagram
  WORKSPACE ||--o{ COMPANY : owns
  COMPANY |o--o{ CONTACT : "employs (CRM-036, не в цьому зрізі)"
  COMPANY |o--o{ DEAL : "for (CRM-037, не в цьому зрізі)"
  COMPANY {
    uuid id PK
    uuid workspaceId FK "обов'язкове, незмінне"
    string name "1..200 code points, неунікальна"
    string website "null | http(s) URL <=2048"
    string industry "null | <=100, вільний текст"
    string phone "null | <=50, довільний формат"
    string notes "null | <=5000, plain text"
    datetime createdAt
    datetime updatedAt
    datetime deletedAt "null = активна"
  }
```

| Сутність | Атрибут | Обов'язковість | Правило |
| --- | --- | --- | --- |
| Company | `id` | авто | uuid, генерує сервер |
| Company | `workspaceId` | так | з шляху (перевірене членство); незмінний; FK на воркспейс, cascade |
| Company | `name` | так | BR1 (trim, 1…200 code points, без Cc/Cf крім ZWJ/ZWNJ), неунікальна (BR2) |
| Company | `website` | ні (`null`) | BR3 (лише http/https, ≤ 2048, без облікових даних) |
| Company | `industry` | ні (`null`) | BR6 (вільний текст ≤ 100); фільтр BR7 |
| Company | `phone` | ні (`null`) | BR4 (≤ 50, без нормалізації) |
| Company | `notes` | ні (`null`) | BR5 (≤ 5000, plain text) |
| Company | `createdAt` / `updatedAt` | авто | сервер; `updatedAt` оновлюється при PATCH, delete, restore |
| Company | `deletedAt` | ні (`null`) | `null` = активна; дата = у корзині (BR8) |

**Інваріанти:** (1) компанія належить рівно одному воркспейсу, `workspaceId` не змінюється; (2) видалена компанія не видима ніде, крім корзини (admin+) і restore; (3) `deletedAt` змінюється лише delete/restore; (4) будь-яка зміна/читання відбувається лише в межах воркспейсу з шляху; (5) назва не унікальна; (6) поля не втрачаються при delete→restore.

## Нефункціональні вимоги

- Пагінація: ADR 0005 (BR10). Спільні `PaginationQuery` і `pageOf`, `UuidOrNotFoundPipe`, `codePoints` перевикористовуються з `src/common`.
- Кожен AC покривається щонайменше одним тестом; unit — валідація полів (BR1–BR7, межі, Cc/Cf, екранування `q`), мапінг помилок сервісу; e2e — CRUD, список, soft delete/restore, T1–T10, ролі, конкуренція (AC3.13, AC5.9, AC6.8).
- Заголовок `Cache-Control: no-store` (ADR 0004 п. 5) діє на всіх відповідях.
- Swagger: схеми запитів/відповідей і приклади для шести операцій; короткий розділ README.
- Нових залежностей пакетів не потрібно.

## Відкриті питання

**Блокуючих для користувача (NEEDS-INPUT) немає** — усі рішення нижче прийняті BA або є прийнятими дефолтами PM.

Рішення BA (для затвердження архітектором/PM; не блокують розробку):
- **D1.** `industry` — вільний текст, не enum (BR6); фільтр — точний збіг без урахування регістру (BR7).
- **D2.** `website` — лише http(s), без облікових даних, дослівне збереження (BR3); `phone` — довільний формат ≤ 50 (BR4); `name` 1…200 (BR1); `notes` ≤ 5000 (BR5).
- **D3.** Повторний delete і restore активної → 404, 409 немає (BR9).
- **D4.** Optional-поля очищуються лише `null`; `""` → 400 (BR14); порожні `q`/`industry` у query ігноруються (BR7, BR11).

Для @solution-architect (деталі реалізації, не блокують):
- **Q1.** Колація й регістронезалежність для `name` sort, `q`, `industry` (Unicode, кирилиця): ILIKE/`lower()`/citext/колація БД; напрям хвостового `id`; індекси під `(workspace_id, deleted_at, …)` (brief).
- **Q2.** Для галузей без enum: чи потрібен у перспективі довідник/нормалізація (окремий тікет, якщо з'являться звіти за галуззю, M8/M9). Рішення користувача не потрібне зараз.
- **Q3.** `notes` (до 5000 символів) у елементах списку збільшує відповідь до ≈ 0.5 МБ при `limit=100`: залишити в одній схемі (BR13) чи скоротити для списку (без `notes`)? Якщо скоротити — зміниться BR13 і AC4.1.
- **Q4.** Як забезпечити «рядки cc/Cf» для optional-полів — один спільний Zod-хелпер зі `WorkspaceName` (перевикористання правил CRM-006) чи копія; рекомендація BA — спільний хелпер.
- **Q5.** Відповідь на `deleted=only` для member (403) vs 404 — BA фіксує 403 (roль відома, ресурс-колекція існує); якщо архітектор вважає інакше, потрібне узгодження зі спекою.
- **Q6.** Розбиття PR: якщо розмір зашкодить, restore і корзину (S6, AC4.18–4.20) можна винести в окремий PR (brief); BA не заперечує.

## Definition of Ready (ORCHESTRATION §4)

- [x] У `brief.md` є проблема, цінність, скоуп, out-of-scope.
- [x] У `spec.md` кожна story має AC Given/When/Then, включно з негативними кейсами й ізоляцією (S7, T1–T10).
- [x] Відкриті питання розв'язані або винесені: блокуючих для користувача немає; питання архітектору Q1–Q6 не блокують.
- [x] Завдання вміщується в один вертикальний зріз (Q6 — запасний варіант розбиття).
