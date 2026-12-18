# CRM-008: Вкладення (майлстоун 8, зріз 2) — Brief + Spec + Design (роль BA)

- **Автор:** [@solution-architect] (також BA), 2026-12-18. Режим — економний (ORCHESTRATION «Економний режим»).
- **Вхід:** `docs/work/M8-decisions.md` п. 3, roadmap §8 (exit check: файлові операції не перетинають межі воркспейсу),
  ADR 0004–0007, 0010, 0011, код `src/activities`, `src/deals`, `src/common/{target-refs,workspace-quota.service}.ts`,
  `src/auth/write-rate-limit.guard.ts`, `setup-app.ts`, `test/integration/activities-concurrency.int-spec.ts`.
- **Розмір:** L, один PR; один виконавець (`backend-developer`): S0 (CRM-041) → міграція → драйвери → API → тести.
  Рев'ю: `code-reviewer` + **окремий `security-reviewer`** (завантаження файлів, ORCHESTRATION §2 п. 3).
- **Новий ADR:** `docs/adr/0012-attachment-storage.md` (інтерфейс `StorageDriver`, ключ, стрімінг через API, без presigned URL).
- **Факти з коду (перевірено):** платформа — **Express** (`@nestjs/platform-express` 12.6.3 тягне `multer` 2.5.0 і
  `busboy`); `@nestjs/common` тягне `file-type` 22.3.0 (ESM, як і застосунок); helmet уже ставить
  `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`; `Cache-Control: no-store` — глобально
  (ADR 0004 п. 5); Fetch-Metadata CSRF (`enableCsrfProtection`) відхиляє cross-site POST, у т. ч. multipart-форму.
  Multer за замовчуванням декодує `filename` як **latin1** (`defParamCharset`) — кирилиця ламається, треба `'utf8'`.

## 0. Brief

**Проблема:** менеджер хоче прикріпити до контакту, компанії чи угоди файл (договір PDF, скан, таблицю) і потім
завантажити його; файл не має стати вектором атаки (HTML/SVG під виглядом картинки, path traversal) і не може бути
видимим з іншого воркспейсу.
**Скоуп:** upload (multipart), список вкладень цілі, метадані, download (стрімінг через API), soft delete + restore +
корзина, квоти (кількість і байти на воркспейс), `StorageDriver` з `LocalDriver` (dev/тести) і `S3Driver` (прод,
лише unit з моком), S0 = CRM-041.
**Поза скоупом:** фізичне видалення байтів з корзини і прибирання сиріт (→ **CRM-042**, чекає рішення користувача,
див. §8 Q1), presigned URL, антивірус, превʼю/мініатюри, Range-запити, перейменування, події вкладень у стрічці
активностей, вкладення до задач/нотаток, видалення воркспейсу (CRM-034 має прибрати префікс `ws/<id>/`), UI.

## 1. Рішення

| # | Рішення | Чому |
| --- | --- | --- |
| D1 | Вкладення кріпиться до **рівно однієї** цілі: `contactId` \| `companyId` \| `dealId` (3 nullable складені FK `(workspace_id, x_id)` NO ACTION, ADR 0007; `CHECK num_nonnulls(...) = 1`) | Той самий набір цілей, що в активностях (`target-refs`), але одна ціль: список «файли угоди» однозначний, права і видимість — від однієї цілі. Поліморфний `target_type/target_id` без FK — ізоляція лише в коді (ADR 0007 альт. B) |
| D2 | Видимість від цілі: вкладення **видалений** (soft) цілі не видно ніде — список порожній, get/content/delete → 404; після restore цілі все повертається | ADR 0006 «видалений запис зникає з усіх шляхів читання»; файли — частина запису. Як стрічка D9 CRM-039 |
| D3 | **Upload:** `multipart/form-data`, рівно одне поле `file`; ціль — у **query** (`?dealId=`), та сама Zod-схема, що для списку. Multer `memoryStorage` з лімітами `fileSize = ATTACHMENT_MAX_BYTES` (10 MiB), `files: 1`, `fields: 0`, `parts: 1`, `defParamCharset: 'utf8'`; Nest мапить `LIMIT_FILE_SIZE` → 413, інші помилки multer → 400 | Express уже в застосунку, multer — його штатний парсер (без нової залежності). Буфер у пам'яті ≤ 10 MiB простіший за temp-файли й дає magic bytes/sha256 без другого читання; ризик пам'яті — §9 R2. Guard-и (401/429/404/403) спрацьовують **до** інтерцептора, тобто до читання тіла |
| D4 | **Тип — за magic bytes** (`fileTypeFromBuffer`, `file-type`), заголовок `Content-Type` частини і розширення клієнта **ігноруються** для визначення типу. Allowlist (таблиця §4.2); текст (`.txt`/`.csv`) — лише якщо magic не знайдено, буфер — валідний UTF-8 без `\0`. Інакше **415** | Заголовок і ім'я контролює клієнт. SVG/HTML/XML/скрипти не проходять (немає в allowlist) |
| D5 | **Ім'я файлу** — лише для відображення і `Content-Disposition`; санітизація §4.3; якщо розширення не відповідає визначеному типу — **дописується канонічне** (`x.html` з PNG-вмістом → `x.html.png`) | Поліглот, збережений як `.html` і відкритий з диска, виконається. Ім'я ніколи не стає шляхом |
| D6 | **Ключ сховища генерується сервером** і не зберігається окремо: `ws/<workspaceId>/<attachmentId>` (обидва UUID, `id = randomUUID()` в застосунку до запису байтів). Функція `attachmentKey(ws, id)` — єдине місце | Жодних даних користувача в шляху; префікс воркспейсу — для CRM-034/CRM-042; ключ виводиться з рядка, прочитаного зі `scoped(ws)` ⇒ чужий ключ недосяжний |
| D7 | **Download — стрімінг через API** (`GET .../:id/content`), перевірка членства (guard) + `scoped(ws)` + активна ціль; заголовки §4.4 (`attachment`, `nosniff`, `CSP: default-src 'none'; sandbox`, тип = збережений визначений тип). **Presigned URL — ні** (ADR 0012) | Один шлях перевірки доступу для обох драйверів; presigned URL — bearer-посилання, що живе після виключення з воркспейсу, і обходить наші заголовки |
| D8 | **Консистентність без транзакцій:** `put(bytes)` → `INSERT` рядка. Помилка/відмова після `put` → `delete(key)` best-effort у тому ж запиті. Залишкові сироти (лише при падінні процесу між кроками) прибирає sweep у CRM-042 | Рядок без байтів (протилежний порядок) — видима поломка для користувача; байти без рядка — невидимі й дешеві. Interactive-транзакції заборонені (CRM-027) |
| D9 | **Soft delete + restore** (ADR 0006): DELETE — автор (uploader) або admin+ (як нотатки D6 CRM-039); restore і корзина `deleted=only` — admin+. Байти **лишаються** при soft delete | Restore має повертати файл. Фізичне видалення — окреме рішення користувача (ADR 0006 п. 8) → CRM-042 |
| D10 | **Квоти на воркспейс:** `QUOTA_ATTACHMENTS` (кількість, 10 000) і `QUOTA_ATTACHMENT_BYTES` (1 GiB). Рахуються **всі рядки, включно з корзиною** (байти займають місце, доки не очищені). Check-then-insert без lock (як CRM-035); перевищення ≤ запитів у польоті × `ATTACHMENT_MAX_BYTES` | Без цього цикл upload→delete заповнює диск (rate limit 120/хв × 10 MiB). Звільнення місця — з CRM-042 |
| D11 | **Rate limit** — існуючий `WriteRateLimitGuard` (POST/DELETE під `/v1/workspaces` уже рахуються); download не лімітується (як інші GET) | Без нового механізму |
| D12 | **Драйвер — DI-токен `STORAGE_DRIVER`**, вибір за `STORAGE_DRIVER=local\|s3`; налаштування — інжектований `STORAGE_OPTIONS` (як `QUEUE_OPTIONS`), щоб e2e давали кожному файлу свій temp-каталог | `createTestApp({ env })` застосовує env після компіляції модуля (урок CRM-024) |
| D13 | `S3Driver` — `@aws-sdk/client-s3` v3, `PutObject` з `ChecksumSHA256` (S3 сам перевіряє цілісність), `GetObject` (тіло — Node `Readable`), `DeleteObject`; credentials — **лише стандартний ланцюжок AWS SDK** (env/role), не наша env-схема; тести — `aws-sdk-client-mock`, без мережі | Рішення користувача M8-decisions п. 3; реального бакета немає |
| D14 | `sha256` (hex) рахується при upload і зберігається; віддається в метаданих | Цілісність S3 (D13), дедуп/аудит пізніше; на download не перевіряється (дорого) |
| D15 | Логи: id вкладення, воркспейс, розмір, тип, назва помилки. **Ніколи** — ім'я файлу, вміст, ключі/credentials S3 | Ім'я файлу — персональні дані («Паспорт Іваненка.pdf») |

## 2. API-контракт (усе під `/v1/workspaces/:workspaceId/attachments`, `@WorkspaceScoped()`)

| Метод і шлях | Роль | Успіх | Помилки (у порядку перевірки) |
| --- | --- | --- | --- |
| `POST /` `?contactId\|companyId\|dealId=` + multipart `file` | member | 201 `AttachmentView` | 401, 429, 404 ws, 413 (розмір), 400 (multipart: нема `file`, зайве поле/файл; query: не рівно одна ціль), 400 `File is empty`, 415 `Unsupported file type`, 404 `Contact/Company/Deal not found` (не активна в ws), 409 `Workspace limit reached: …` |
| `GET /` `?contactId\|companyId\|dealId=&limit&offset&deleted=exclude\|only` | member; `only` — admin+ | 200 `{ items, total, limit, offset }` (ADR 0005), `createdAt desc, id desc` | 400, 403 (`only`) ; видалена/чужа/невідома ціль → порожня сторінка |
| `GET /:attachmentId` | member | 200 `AttachmentView` | 404 `Attachment not found` (невідомий, чужий, видалений, кривий id, видалена ціль) |
| `GET /:attachmentId/content` | member | 200 потік байтів, заголовки §4.4 | 404 як вище; 500 якщо байтів немає у сховищі (визначається **до** відправки заголовків) |
| `DELETE /:attachmentId` | uploader або admin+ | 204 | 404; 403 `Insufficient role` (member, чужий файл) |
| `POST /:attachmentId/restore` | admin+ | 200 `AttachmentView` | 403; 404 (не в корзині / ціль видалена) |

`AttachmentView = { id, fileName, contentType, sizeBytes, sha256, contactId, companyId, dealId, uploaderId,
uploader: { userId, email } | null, createdAt, deletedAt }` — `uploader` лише якщо він зараз член воркспейсу (як `author`
активностей). **Ключ сховища ніколи не віддається.** Swagger: `@ApiConsumes('multipart/form-data')`, тіло зі
`file: binary`; `@ApiProduces('application/octet-stream')` для content. Малформований `:attachmentId` → 404
(`UuidOrNotFoundPipe`), `@Param` перед іншими параметрами.

## 3. Модель даних і міграція `20261219100000_add_attachments`

```prisma
model Attachment {
  id          String    @id @db.Uuid            // генерує застосунок (D6), без default
  workspaceId String    @map("workspace_id") @db.Uuid   // workspace → onDelete: Cascade
  contactId   String?   @map("contact_id") @db.Uuid     // складені FK (workspaceId, x) → (workspaceId, id), NoAction/NoAction
  companyId   String?   @map("company_id") @db.Uuid
  dealId      String?   @map("deal_id") @db.Uuid
  uploaderId  String?   @map("uploader_id") @db.Uuid    // → users(id) ON DELETE SET NULL, onUpdate NoAction
  fileName    String    @map("file_name")
  contentType String    @map("content_type")
  sizeBytes   Int       @map("size_bytes")
  sha256      String    @db.Char(64)
  createdAt   DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime  @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(3)
  deletedAt   DateTime? @map("deleted_at") @db.Timestamptz(3)
  @@index([workspaceId, contactId, createdAt, id])
  @@index([workspaceId, companyId, createdAt, id])
  @@index([workspaceId, dealId, createdAt, id])
  @@map("attachments")
}
```

Ручні CHECK у міграції (drift їх не бачить — перевіряє `schema.int-spec`, як у deals/activities):
`num_nonnulls(contact_id, company_id, deal_id) = 1`; `char_length(file_name) BETWEEN 1 AND 255`;
`char_length(content_type) BETWEEN 1 AND 100`; `size_bytes > 0`; `sha256 ~ '^[0-9a-f]{64}$'`.
Зворотні relation-поля в `Workspace`, `Contact`, `Company`, `Deal`, `User`. `test/support/db.ts` `resetDatabase`: додати
`attachments` у TRUNCATE. Жодного backfill. `size_bytes int`: максимум 25 MiB (env), сума для квоти — `bigint` у SQL.

### 3.1 Запити (кожен — один оператор, `scoped()` скрізь, без interactive-транзакцій)

- **Квота:** один `$queryRaw`: `SELECT count(*)::int AS n, COALESCE(sum(size_bytes),0)::bigint AS bytes FROM attachments
  WHERE workspace_id = $ws` (без фільтра `deleted_at` — свідомо, D10; коментар у коді). 409, якщо `n + 1 > QUOTA_ATTACHMENTS`
  або `bytes + size > QUOTA_ATTACHMENT_BYTES`. Повідомлення: `Workspace limit reached: at most N attachments` /
  `Workspace limit reached: attachment storage is full (deleted files count until purged)`. Сервіс — у
  `AttachmentsService` (не розширювати `WorkspaceQuotaService`: там «лише активні»).
- **Перевірка цілі** перед `put` — `findFirst({ where: { ...scoped(ws), id }, select: { id } })` (ADR 0007 п. 2). Ціль,
  видалена між перевіркою і INSERT, — нешкідливо (FK тримає, файл стане невидимим за D2).
- **Insert:** `attachment.create({ data, select: SELECT })` — плоский select (без relation select, ADR 0007 п. 3).
- **Список / get / content:** `where: { ...scoped(ws, state), <targetKey>: id, <target>: { is: scoped(ws) } }` (relation
  filter — один оператор з join). Get/content: `{ ...scoped(ws), id, OR: [три relation filter-и активної цілі] }` або
  `findFirst` + перевірка цілі одним батчем — на вибір виконавця, умова — D2.
- **Delete:** `updateMany({ where: { ...scoped(ws), id, <активна ціль>, ...(admin ? {} : { uploaderId: userId }) } })`;
  0 рядків → `explain` (як `ActivitiesService.explain`): 404 / 403.
- **Restore:** `updateManyAndReturn({ where: { ...scoped(ws, 'deleted'), id, <активна ціль> }, data: { deletedAt: null } })`;
  квоту не перевіряє (байти вже пораховані, D10).

## 4. Модулі й конфігурація

### 4.1 Файли
- `src/storage/storage.driver.ts` — `interface StorageDriver { put(key, body: Buffer, meta: { contentType; sha256 }): Promise<void>;
  get(key): Promise<{ stream: Readable; size?: number }>; delete(key): Promise<void> }`, помилка `StorageObjectNotFoundError`,
  токени `STORAGE_DRIVER`, `STORAGE_OPTIONS`; `attachmentKey(ws, id)` + `assertStorageKey(key)` (regex
  `^ws/[0-9a-f-]{36}/[0-9a-f-]{36}$`).
- `src/storage/local.driver.ts` — §4.5. `src/storage/s3.driver.ts` — D13; `S3Client` створюється лише при
  `STORAGE_DRIVER=s3` (фабрика провайдера), `maxAttempts: 3`, `NodeHttpHandler({ connectionTimeout: 3000, requestTimeout: 30000 })`;
  `NoSuchKey`/404 → `StorageObjectNotFoundError`; `delete` ідемпотентний (S3 сам такий).
- `src/storage/storage.module.ts` (global або імпортується `AttachmentsModule`).
- `src/attachments/{attachments.module,controller,service,schemas,constants}.ts`, `file-type-policy.ts` (детекція +
  allowlist + текстове правило), `file-name.ts` (санітизація + канонічне розширення). Unit-тести поруч.
- `src/config/env.schema.ts` — змінні §4.6. `.gitignore` — `apps/api/storage/`.

### 4.2 Allowlist типів (визначений `mime` → канонічне розширення; інші розширення, що вважаються «відповідними»)

| Тип | Канонічне | Також ок |
| --- | --- | --- |
| `application/pdf` | `.pdf` | — |
| `image/png` | `.png` | — |
| `image/jpeg` | `.jpg` | `.jpeg` |
| `image/gif` | `.gif` | — |
| `image/webp` | `.webp` | — |
| `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | `.docx` | — |
| `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | `.xlsx` | — |
| `application/vnd.openxmlformats-officedocument.presentationml.presentation` | `.pptx` | — |
| текст (magic немає, UTF-8, без `\0`, ім'я `.txt`) | `text/plain; charset=utf-8` | `.txt` |
| текст (те саме, ім'я `.csv`) | `text/csv; charset=utf-8` | `.csv` |

Відхиляються (415) серед іншого: `zip`, `exe`/ELF, `html`/`svg`/`xml` (текст без `.txt`/`.csv`), бінарник без magic,
текст з невалідним UTF-8 або `\0`, `.txt`, що насправді PNG (тоді він PNG — D5 допише `.png`).

### 4.3 Санітизація імені (`file-name.ts`, чиста функція, таблиця unit-кейсів)
1. Взяти частину після останнього `/` або `\`. 2. NFC. 3. Видалити C0/C1/DEL і bidi/невидимі керуючі (U+200B–U+200F,
U+202A–U+202E, U+2066–U+2069, U+FEFF). 4. Зібрати пробіли в один, обрізати пробіли й крапки з обох кінців.
5. Базове ім'я (без розширення) обрізати до 200 кодових точок (`codePoints`). 6. Порожньо → `file`.
7. Розширення не з рядка типу в §4.2 → дописати канонічне. Результат ≤ 255 кодових точок (CHECK). Зарезервовані імена
Windows не обробляємо (браузер сам перейменовує при збереженні) — nit, не AC.

### 4.4 Відповідь `content`
`Content-Type` = збережений `contentType`; `Content-Length` = `sizeBytes`; `Content-Disposition` =
`contentDisposition(fileName, { type: 'attachment' })` з пакета `content-disposition` (ASCII-fallback + `filename*=UTF-8''…`,
RFC 6266) — **не** `res.attachment()` (він перезаписує `Content-Type` за розширенням); `X-Content-Type-Options: nosniff`;
`Content-Security-Policy: default-src 'none'; sandbox`; `Cache-Control: no-store` (глобальний). Віддача —
`StreamableFile(stream)`; помилка потоку посеред передачі → `destroy` відповіді + `warn` з id. `driver.get` відкриває
об'єкт (`fs.open` / `GetObject`) **до** заголовків — відсутній об'єкт → 500 у форматі фільтра + `error` у лог з id.

### 4.5 `LocalDriver` (path traversal і атомарність)
- Корінь: `STORAGE_LOCAL_DIR` → `mkdir -p` (0o700) → `realpath` один раз при старті.
- Кожен метод: `assertStorageKey(key)` (інакше `Error` → 500, це баг програми), потім `path.resolve(root, key)` і перевірка
  `resolved.startsWith(root + path.sep)` — подвійний захист, навіть якщо ключ колись стане довільним.
- `put`: `mkdir` батька (0o700), запис у `<file>.<uuid>.tmp` з `flag: 'wx'`, mode 0o600, `fsync`, `rename` → атомарно
  (читач ніколи не бачить половину файлу). Помилка → видалити tmp.
- `get`: `fs.open(path, O_RDONLY | O_NOFOLLOW)` → `createReadStream({ fd })`; `ENOENT`/`ELOOP` → `StorageObjectNotFoundError`.
- `delete`: `unlink`, `ENOENT` — успіх.

### 4.6 Env (усе через Zod у `env.schema.ts`, повідомлення не повторюють значення)

| Змінна | Тип / межі | Default |
| --- | --- | --- |
| `STORAGE_DRIVER` | `local` \| `s3` | `local` |
| `STORAGE_LOCAL_DIR` | непорожній шлях; у `production` — абсолютний | `./storage/attachments` |
| `S3_BUCKET`, `S3_REGION` | обов'язкові при `s3` (superRefine) | — |
| `S3_ENDPOINT` | опційний URL (S3-сумісні сервіси); у `production` лише `https://` | — |
| `S3_FORCE_PATH_STYLE` | `true`/`false` | `false` |
| `ATTACHMENT_MAX_BYTES` | `intEnv(1, 26_214_400, 10_485_760)` | 10 MiB |
| `QUOTA_ATTACHMENTS` | `intEnv(1, 1_000_000, 10_000)` | 10 000 |
| `QUOTA_ATTACHMENT_BYTES` | `intEnv(1_048_576, 1_099_511_627_776, 1_073_741_824)` | 1 GiB |

AWS credentials — у стандартних змінних SDK (`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/роль), **не** в нашій схемі,
не логуються. `.env.example`: нові змінні з коментарями.

### 4.7 Залежності (усі безкоштовні, MIT/Apache-2.0; версії — точні, як `bullmq`)
`@aws-sdk/client-s3` (dep), `file-type` 22.3.0 (dep — та сама версія, що в `@nestjs/common`; прямий імпорт транзитивної
залежності заборонений), `content-disposition` (dep), `@types/content-disposition`, `@types/multer`,
`aws-sdk-client-mock` (dev). Перевірити, що `pnpm build` (ESM, `file-type` — pure ESM) і `pnpm lint` чисті.

### 4.8 CI
Нових `services:` немає: e2e використовують `LocalDriver` у `mkdtemp` (кожен файл — свій каталог через
`createTestApp({ storage })` → override `STORAGE_OPTIONS`, видаляється в `afterAll`), S3 — лише unit з моком.
Жодних AWS-змінних у CI; тест «S3Driver не робить мережевих запитів» — мок клієнта перехоплює все.

## 5. Acceptance criteria

### Upload (A)
- **AC1** member завантажує PDF до активної угоди → 201, `contentType = application/pdf`, `sizeBytes`, `sha256` вірні,
  `uploaderId` = caller, `dealId` = ціль; байти у сховищі ідентичні (sha256 файла в temp-корені).
- **AC2** Не рівно одна ціль у query (0, 2, 3) або некоректний UUID цілі → 400; файлів у сховищі не додається.
- **AC3** Немає частини `file` / інше ім'я поля / два файли / додаткове текстове поле → 400 у форматі фільтра.
- **AC4** Файл > `ATTACHMENT_MAX_BYTES` → 413 (тест з малим лімітом через `STORAGE_OPTIONS`/override), файл рівно ліміту → 201;
  порожній файл → 400 `File is empty`.
- **AC5** Тип за вмістом (таблиця): PNG-байти з ім'ям `scan.pdf` і `Content-Type: application/pdf` → 201,
  `contentType = image/png`, `fileName = scan.pdf.png`; HTML/SVG з ім'ям `a.png` і `Content-Type: image/png` → 415;
  ZIP, ELF → 415; UTF-8 `.csv` → `text/csv; charset=utf-8`; `.txt` з `\0` або невалідним UTF-8 → 415; текст з ім'ям
  `.html` → 415.
- **AC6** Санітизація (unit-таблиця §4.3): `../../etc/passwd` → `passwd`, `C:\x\y.pdf` → `y.pdf`, керуючі/bidi символи
  видалені (`invoice\u202Efdp.exe` не дає `.exe` в кінці відображення), `" .hidden.pdf. "` → `hidden.pdf`, 300-символьне ім'я
  обрізане, порожнє → `file.<ext>`; e2e: кириличне ім'я `Договір №5.pdf` повертається без змін (перевіряє `defParamCharset`).
- **AC7** Ключ сховища не залежить від імені: файл з'являється рівно за шляхом `ws/<ws>/<id>` у корені; ім'я файлу ніде в
  шляху; ключ відсутній у будь-якій відповіді (перевірка JSON на `storage`/`ws/`).
- **AC8** Ціль видалена / чужа (з іншого воркспейсу, де caller теж член) / невідома → 404 `Deal not found` (та інші), рядок
  не створено **і байтів у сховищі немає**.
- **AC9** Квота кількості: при `n = QUOTA_ATTACHMENTS` → 409 з повідомленням; видалення в корзину місця **не** звільняє
  (D10); інший воркспейс не зачеплений; байтів відхиленого upload у сховищі немає.
- **AC10** Квота байтів: сума + новий файл > ліміту → 409 (`storage is full`); рівно ліміт → 201.
- **AC11** Компенсація (D8): якщо INSERT кидає (fault injection: тригер `test/support/fault-injection.ts` або мок),
  → 500, а об'єкт за ключем видалено; якщо `put` кидає → 500, рядка немає.
- **AC12** Порядок помилок: не-член з великим файлом → 404 ws (тіло не обробляється); 429 рахує upload (write rate limit);
  cross-site multipart POST (`Sec-Fetch-Site: cross-site`) → 403 CSRF.

### Читання і download (R)
- **AC13** Список по цілі: лише активні вкладення цієї цілі цього воркспейсу, `createdAt desc, id desc`, ADR 0005 (`total`,
  межі `limit`/`offset` → 400); вкладення інших цілей/воркспейсів не потрапляють.
- **AC14** `deleted=only` — admin+ (member → 403), показує лише видалені; ціль видалена/чужа → порожня сторінка `total: 0`.
- **AC15** GET метаданих: поля `AttachmentView`; `uploader` = `{ userId, email }` для поточного члена, `null` для
  колишнього (id збережено).
- **AC16** Download: 200, тіло байт-у-байт = завантажене (sha256), заголовки: `Content-Type` = збережений тип,
  `Content-Length`, `Content-Disposition: attachment; filename="…"; filename*=UTF-8''…` (кирилиця коректна),
  `X-Content-Type-Options: nosniff`, `Content-Security-Policy` містить `sandbox`, `Cache-Control: no-store`.
- **AC17** `.txt`-файл з вмістом `<script>` віддається як `text/plain; charset=utf-8` + `attachment` (ніколи `text/html`).
- **AC18** Видалене вкладення, вкладення видаленої цілі (а після restore цілі — знову 200), чуже, невідоме, кривий id →
  404 `Attachment not found` на GET метаданих і на content, однакове тіло.
- **AC19** Рядок є, об'єкта немає (видалено з temp-кореня вручну) → 500 у стандартному форматі, без часткового тіла; лог з id
  вкладення, без імені файлу.

### Delete / restore (D)
- **AC20** Автор (member) видаляє своє → 204, файл зникає зі списку і download → 404; **байти лишаються** у сховищі.
- **AC21** Member видаляє чуже → 403 `Insufficient role`; admin/owner видаляють будь-яке → 204; повторний DELETE → 404.
- **AC22** Restore (admin+) → 200, файл знову в списку, download віддає ті самі байти; restore активного → 404; member → 403.
- **AC23** Гонки (int-spec, 10 раундів, як R3 CRM-039): DELETE ∥ DELETE → рівно один 204 + один 404; DELETE ∥ restore —
  узгоджений фінальний стан; ніколи 500.

### Ізоляція (I) — exit check roadmap §8
- **AC24** Isolation e2e (`attachments-isolation.e2e-spec.ts`, за зразком `activities-isolation`): користувач — член A і B;
  id вкладення з B через шлях A → 404 на GET, content, DELETE, restore; upload у A з `dealId` угоди B → 404 і без байтів;
  не-член → 404 ws на всіх маршрутах (watchdog `workspace-routes` бачить нові шляхи автоматично — перевірити, що
  multipart-POST у ньому проходить).
- **AC25** Unit-сторож (`expectScopedCalls`/`guardedPrisma`): кожен виклик Prisma на `attachment`, `contact`, `company`,
  `deal` у сервісі має `where.workspaceId === ctx.workspaceId` і ключ `deletedAt`; raw SQL квоти містить `workspace_id`.
- **AC26** Ключ, з якого читає download, виводиться лише з рядка, прочитаного з `scoped(ws)` (unit: сервіс викликає
  `driver.get(attachmentKey(ctx.workspaceId, row.id))`, ніколи з параметра запиту).

### Драйвери (S)
- **AC27** `LocalDriver` (unit на temp-каталозі): ключі `../x`, `/etc/passwd`, `ws/../../x`, `ws/a/b`, з `\`, `%2e%2e`, порожній
  → помилка **до** будь-якої операції з ФС; симлінк замість файла → `StorageObjectNotFoundError` (O_NOFOLLOW);
  put → get round trip; delete відсутнього — успіх; файли 0o600; після невдалого put немає `.tmp`.
- **AC28** `S3Driver` (unit, `aws-sdk-client-mock`): `PutObjectCommand` з `Bucket`, `Key`, `ContentType`, `ContentLength`,
  `ChecksumSHA256` = base64 sha256; `GetObject` з `NoSuchKey` → `StorageObjectNotFoundError`; `DeleteObject` викликається з
  правильним ключем; помилка SDK пробивається як помилка (не ковтається); credentials і тіло не логуються.
- **AC29** Env: `STORAGE_DRIVER=s3` без `S3_BUCKET`/`S3_REGION` → старт падає з читабельним повідомленням; production +
  відносний `STORAGE_LOCAL_DIR` або `http://` `S3_ENDPOINT` → помилка; межі `ATTACHMENT_MAX_BYTES`/квот валідуються;
  повідомлення не містять значень.
- **AC30** Міграція: CHECK-и §3 існують (`schema.int-spec`: прямий INSERT з двома цілями / `size_bytes = 0` / кривим sha256 →
  23514); вкладення з `dealId` угоди іншого воркспейсу → 23503; `db:drift` чистий.

### S0 (CRM-041)
- **AC31** R1 стабільний: гіпотеза §6 підтверджена або спростована артефактом (вивід зонда в `log.md`); тест не
  залежить від порядку подій з однаковим `created_at`; 300 раундів зонда — 0 падінь.

## 6. S0 — CRM-041: flaky R1 (`activities-concurrency.int-spec.ts`, «two moves into DIFFERENT stages»)

**Гіпотеза H1 (основна): нічия `created_at` на 1 мс, а не гонка в `moveDealSql`.**
- `ev` пише `created_at = clock_timestamp()` (мікросекунди), колонка — `timestamptz(3)` ⇒ PostgreSQL **округлює** до мс.
  Moves однієї угоди серіалізовані `FOR UPDATE` у `d`: B прокидається після COMMIT A і вставляє подію через десятки–сотні
  мікросекунд. Дві події потрапляють в одну мілісекунду (або округлюються в одну: `.4996` і `.5004` → `.500`).
- Тест сортує `orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]`; при нічиїй порядок вирішує **випадковий UUID** ⇒ ~50 %, що
  ланка ланцюжка «перевернута» ⇒ `to[i] !== from[i+1]`. 10 раундів × 2 ланки ⇒ падіння в частині прогонів, що й видно
  (2/5 повних прогонів; «зелений окремо» — мала вибірка, не доказ залежності від навантаження).
- Округлення монотонне ⇒ інверсій (B раніше A) немає, лише рівність. CRM-039 D10 («порядок подій = порядок змін») вірний
  лише з точністю до 1 мс — це і продакшн-нюанс: у стрічці (ADR 0010, `id DESC` як tie-break) два переміщення в одну мс
  можуть показатися в зворотному порядку.

**H2 (менш імовірна): справжня гонка** — `fst`/`d` бачать застарілу стадію. Проти: `d` — `FOR UPDATE` ⇒ EvalPlanQual дає
свіжу версію рядка (spike 1 CRM-039), `fst` бере `stageId` з `d`, `upd` повторно перевіряє `stage_id <> st.id`. Якби H2 була
правдою, ланцюжок ламався б і **без** нічиїх.

**Як підтвердити (виконавець, ~30 хв, тимчасовий зонд, не комітити):**
1. Копія сценарію R1 з `ROUNDS = 300`; на кожному раунді зберегти події `(createdAt ISO з мс, id, from, to)`.
2. Порахувати: (a) раунди з рівними `createdAt` між сусідніми `deal_stage_changed`; (b) раунди з розірваним ланцюжком при
   сортуванні за часом; (c) раунди, де ланцюжок **не відновлюється** навіть з'єднанням ланок (`from[0]` = старт, далі
   кожна `to` = наступна `from`, всі 3 ребра використані, кінець = фінальна стадія угоди).
3. H1 підтверджена, якщо (b) ⊆ (a) і (c) = 0. Якщо (c) > 0 або (b) без (a) — це H2: зупинитись, дамп рядків у `log.md`,
   ескалація архітектору (не латати тест).
4. Записати числа в `docs/work/CRM-008-attachments/log.md`.

**Виправлення при H1 (лише тест + документація, код `moveDealSql` не змінюється):**
- У R1 будувати ланцюжок **за ланками**, а не за часом: старт = стадія створення; повторно шукати подію з
  `fromStage.id = поточна`; вимагати, що використано всі 3 події, і кінець = фінальна `stageId`. Додатково перевірити
  неспадання `createdAt` уздовж відновленого ланцюжка (`<=`, не `<`) — це ловить справжню інверсію (H2).
- Повідомлення assert-ів — з дампом рядків (наступний flaky буде діагностований з першого падіння).
- Однорядкова поправка в `docs/work/CRM-039-activity/design.md` D10 і в «Consequences» ADR 0010: «події однієї угоди
  впорядковані з точністю до 1 мс; при рівному `created_at` порядок визначає `id`». Строгий порядок у продакшні
  (лічильник подій на угоді в тому ж операторі) — не зараз; при потребі — окремий тікет.
- Чому не «`GREATEST(clock_timestamp(), max(created_at)+1ms)`» у SQL: у READ COMMITTED підзапит `max(...)` читає знімок
  **початку** оператора (до COMMIT попереднього move) і не побачить щойно вставлену подію — фікс був би ілюзорним.

## 7. План задач (один виконавець, послідовно) і тести

1. **S0 CRM-041** (§6) — окремий коміт.
2. Залежності (§4.7), env (§4.6) + unit env, `.gitignore`, `.env.example`.
3. Міграція + Prisma-схема + `resetDatabase` + `schema.int-spec` (AC30); `db:drift`.
4. `src/storage`: інтерфейс, `LocalDriver`, `S3Driver`, модуль + unit (AC27–AC28).
5. `file-type-policy.ts`, `file-name.ts` + unit-таблиці (AC5–AC6).
6. `src/attachments`: сервіс, контролер (multer-опції з `STORAGE_OPTIONS`/config через фабрику інтерцептора або
   `MulterModule.registerAsync`), Swagger; unit-сторож (AC25–AC26).
7. Тест-підтримка: `createTestApp({ storage })`, `test/support/attachments.ts` (фікстури: мінімальні PNG/PDF/HTML/ELF/ZIP
   буфери; хелпер `filesIn(root)`), e2e `attachments.e2e-spec.ts` (A, R, D), `attachments-isolation.e2e-spec.ts` (I),
   int `attachments-concurrency.int-spec.ts` (AC23); `expectDeletedInvisible` для шляхів get/content/list.
8. Повний набір перевірок один раз (Економний режим п. 1), handoff.

## 8. Відкриті питання до користувача

- **Q1 (блокує CRM-042, не CRM-008):** чи дозволяєте **фізичне видалення** файлів із корзини через N днів (за
  замовчуванням 30), після чого restore неможливий? ADR 0006 п. 8 залишив hard delete/retention за вами. Від цього
  залежить, чи можна звільнити квоту (D10). Рекомендація архітектора: так, 30 днів, фонова job BullMQ (job scheduler,
  черга `maintenance`) + sweep сиріт; restore дозволений лише в межах утримання (тоді purge і restore не перетинаються:
  обидва порівнюють `deleted_at` з `now()` БД). Альтернатива — лишити корзину назавжди; тоді заповнена квота звільняється
  лише через підвищення ліміту.

## 9. Ризики

- **R1 Пам'ять:** `memoryStorage` тримає до `ATTACHMENT_MAX_BYTES` на запит; N одночасних upload × 10 MiB. Обмежено write
  rate limit; ліміт 25 MiB у схемі. Якщо стане проблемою — `diskStorage` у temp або стрімінг у драйвер (окремий тікет).
- **R2 Квота неатомарна** (D10) — свідомо, як CRM-035.
- **R3 Сироти** (D8) і **видалення воркспейсу** (CRM-034 мусить видалити префікс `ws/<id>/`; доти байти лишаються) —
  записати в BACKLOG рядки CRM-034/CRM-042.
- **R4 S3 не перевірений наживо** — лише мок (рішення користувача); перед продакшном — smoke на реальному/сумісному
  бакеті (окремий пункт M10).
- **R5 Без антивірусу** — файли віддаються лише як `attachment` з `nosniff` і sandbox-CSP; документувати в Swagger.
- **R6 `file-type` пропускає валідний PDF/DOCX зі шкідливим вмістом** (макроси, JS у PDF) — поза скоупом (R5).

## 10. BACKLOG (оркестратору)

- Наступний вільний ID у BACKLOG застарілий («CRM-041» уже зайнятий) → виправити на CRM-043 після додавання:
  **CRM-042** — «Очищення сховища вкладень: purge корзини після утримання (BullMQ job scheduler) + sweep сиріт (ключі без
  рядка, `.tmp`) + restore лише в межах утримання; залежить від Q1».
- CRM-034: додати «видалити об'єкти сховища з префіксом `ws/<id>/`».
- CRM-008 рядок: «spike» → feature, size L, ADR 0012.
