# CRM-024: Відновлення пароля + інфраструктура черг (Redis, BullMQ, SMTP) — Design

- **Автор:** @solution-architect, 2026-12-18 · **Розмір:** M/L, один PR (цей файл = brief + spec + design, ORCHESTRATION §2 «Економний режим»)
- **Вхід:** BACKLOG CRM-024, `docs/work/M8-decisions.md`, roadmap §8, ADR 0003 (+ amendment CRM-023), CRM-027 (без
  interactive-транзакцій), `apps/api/src/auth/**`, `config/env.schema.ts`, `docker-compose.yml`, `.github/workflows/ci.yml`,
  `test/support/app.ts`.
- **Новий ADR:** `docs/adr/0011-background-jobs-bullmq.md` (черги/фонові задачі). ADR 0003 — amendment (§6 нижче).
- **Spike-и (2026-12-18, scratchpad, Redis 127.0.0.1:6379 і Mailpit v1.35.1 127.0.0.1:1025/8025 цього контейнера):**
  - Версії (`pnpm view`, усі безкоштовні): `bullmq` **6.7.16** (MIT; `ioredis`/`redis` — *опційні* peer-и, вбудований
    клієнт працює з `connection: { url }` без `ioredis` — job додано), `nodemailer` **10.6.7** (MIT-0, власні `.d.ts`,
    `@types/nodemailer` не потрібен). `@nestjs/bullmq` 12.0.2 існує (peer Nest 12, bullmq ^6), але **не беремо** (D9).
  - `queue.add(..., { jobId: 'pr-123' })` двічі → один job (той самий id); `jobId` з `:` → помилка `Custom Id cannot contain :`.
  - `attempts: 3, backoff: exponential 100ms`, перша спроба кидає → друга успішна; у Mailpit рівно 1 лист,
    `Message-ID` = заданий нами. Mailpit API `GET /api/v1/messages` → `{ total, messages[{ To, MessageID, ... }] }`.
  - **Redis недоступний (порт 6390): `queue.add` не відхиляється і не завершується щонайменше 3 с** за будь-яких
    `enableOfflineQueue/maxRetriesPerRequest/connectTimeout` → таймаут на enqueue обов'язковий (D6).

## 0. Brief

**Проблема.** Забутий пароль = втрачений акаунт: відновлення немає (відкладено з CRM-005). Для листів потрібна
інфраструктура, якої ще немає: Redis-черга (BullMQ) і SMTP (Mailpit локально/в CI). Roadmap §8 exit check: «a background
job can be retried safely» — потрібен протестований шлях failure/retry.

**Скоуп.**
1. Інфраструктура: `QueueModule` (BullMQ, перша черга `email`), `MailModule` (nodemailer → SMTP), env-змінні, CI `services:` redis + mailpit.
2. `POST /v1/auth/password-reset/request` — non-enumerating, однакова відповідь і однаковий HTTP-шлях для будь-якого email.
3. `POST /v1/auth/password-reset/confirm` — одноразовий токен (лише хеш у БД), зміна пароля + відкликання всіх сесій одним SQL-оператором.
4. Job `password-reset-email`: ідемпотентний, retry/backoff, без сирого токена в Redis.
5. Міграція `password_reset_tokens`; прибирання старих рядків у наявному `SessionCleanupService`.

**Поза скоупом.** Redis-сховище throttler-а (CRM-031), email confirmation (CRM-025), інвайти (CRM-033), окремий
процес-воркер (лише прапорець, D8), Redis у `/ready`, UI сторінки reset (apps/web), «новий пароль ≠ старий», outbox,
сповіщення «ваш пароль змінено» (follow-up, §7), прибирання `minio` з compose (CRM-008).

## 1. Рішення (коротко)

| # | Рішення | Чому |
| --- | --- | --- |
| D1 | **HTTP-шлях `request` не читає БД:** валідація → rate limit → `enqueue({ requestId, email, requestedAt })` → `202`. Пошук користувача, створення токена й лист — **у воркері** | Однаковий код, запити й час для існуючого/неіснуючого email *за побудовою* (а не «вирівнюванням» sleep-ами). Ціна — job на кожен запит, у т.ч. для неіснуючих адрес; межа — rate limit (D7) |
| D2 | **Токен детермінований від `requestId`:** `token = base64url(HMAC-SHA256(K_tok, requestId))` (43 символи, формат як у refresh), у БД — `token_hash = HMAC-SHA256(K_hash, token)` hex. `K_tok`/`K_hash` виводяться з `JWT_REFRESH_SECRET` з мітками `crm/password-reset/token/v1` і `.../hash/v1` (HMAC(secret, label)) | Сирий токен **ніколи** не лежить ні в Redis, ні в БД; у payload — лише `requestId` (UUID), з якого без секрету токен не отримати. Retry того самого job-а надсилає **той самий** лінк (справжня ідемпотентність), рядок токена один на `requestId` (`UNIQUE`). Новий секрет не вводимо: ротація `JWT_REFRESH_SECRET` і так розлогінює всіх — інвалідація reset-лінків прийнятна |
| D3 | **Дійсний лише найновіший токен користувача** (за `(requested_at, id)`), перевіряється в умові claim-у (`NOT EXISTS` новішого). Окремого UPDATE «інвалідувати попередні» немає | Без гонок: два паралельні job-и не можуть ні «вбити» один одного, ні лишити обидва дійсними. `requested_at` — час HTTP-запиту з payload, тож порядок = порядок запитів, а не обробки |
| D4 | **Confirm — один SQL-оператор з data-modifying CTE** (`$queryRaw`): claim токена (`used_at IS NULL`, не прострочений, найновіший) → `UPDATE users SET password_hash` → `UPDATE sessions SET revoked_at` для всіх активних сесій користувача. Argon2-хеш нового пароля рахується **до** оператора | CRM-027: без interactive-транзакцій; один оператор атомарний (усе або нічого) і дає рівно одного переможця при паралельних confirm. Повільний Argon2 не тримає рядки |
| D5 | Користувач із `password_hash = NULL` (сид/до CRM-005) **не отримує** reset — job завершується без листа, як для неіснуючого email | ADR 0003: такі акаунти не можуть увійти, а reset непомітно «активував» би їх |
| D6 | **Redis недоступний → `503` для будь-якого email** (рішення приймається до будь-якого знання про користувача, тож не енумерує). Enqueue має таймаут `QUEUE_ENQUEUE_TIMEOUT_MS` (дефолт 2000); `add`, що «доїхав» після таймауту, — нешкідливий (новий `requestId`, діє найновіший) | Spike: `add` висить безстроково. Мовчазне `202` при недоступній черзі = лист ніколи не прийде, а користувач чекає; чесний 503 + retry кращий. Outbox не потрібен (ADR 0011): у HTTP-шляху немає запису в БД, який треба «надійно опублікувати» |
| D7 | Rate limit: `request` — 5 / 15 хв на IP **і** 3 / год на нормалізований email (`emailTracker`, без `X-RateLimit-*-email`); `confirm` — 10 / 15 хв на IP. In-memory, як решта (CRM-031 — Redis-сховище окремо) | Захист від спаму листами жертві й від флуду черги (D1). 429 однаковий для існуючих/неіснуючих адрес |
| D8 | **Воркер — у тому ж процесі**, `QUEUE_WORKER_ENABLED` (дефолт `true`); закривається в `onModuleDestroy` (чекає активний job). Producer працює завжди | Один деплой-юніт поки достатньо; прапорець дозволяє пізніше винести воркер в окремий процес без зміни коду job-ів |
| D9 | **Чистий `bullmq` + тонка Nest-обгортка** (`QueueService`: `add` з таймаутом; `WorkerHost`: реєстрація процесорів за `job.name`), не `@nestjs/bullmq` | Явний життєвий цикл (прапорець, close, таймаут, `prefix` для тестів), без декораторної магії; ~100 рядків |
| D10 | Retry: `attempts = EMAIL_JOB_ATTEMPTS` (5), `backoff: exponential, EMAIL_JOB_BACKOFF_MS` (5000 → 5,10,20,40 с); `removeOnComplete: true`, `removeOnFail: { age: 86400 }`; `jobId = pwreset-<requestId>` | Перехідні SMTP-збої переживаються; повторний `add` того самого id — no-op; email (PII) не лежить у Redis довше доби |
| D11 | Лінк: `${PASSWORD_RESET_URL}#token=<token>` (токен у **fragment**), TTL `PASSWORD_RESET_TTL` (дефолт 30m, 5m..2h) від `requestedAt` (retry не подовжує) | Fragment не йде на сервер фронта, у Referer і access-логи |
| D12 | Відповіді: `request` → `202 { message }` (фіксований текст); `confirm` → `204` + очищені auth-cookie; усі невдачі токена → `400 Invalid or expired reset token`. Логін після reset — звичайний `POST /login` | Без автологіну: менше поверхні, відкликання всіх сесій лишається безумовним |

## 2. API-контракт

Обидва маршрути `@Public()`, під CSRF-перевіркою Origin (як інші), у `AuthController`.

`POST /v1/auth/password-reset/request` — body `{ email: Email }` (той самий `Email` з `common/email.ts`, unknown keys відкидаються).
- `202 { "message": "If an account exists for this email, a password reset link has been sent" }`
- `400` — невалідний email (формат як у register/login); `403` CSRF; `429` ліміт; `503 { message: "Password reset is temporarily unavailable, try again later" }`.

`POST /v1/auth/password-reset/confirm` — body `{ token: string /^[A-Za-z0-9_-]{43}$/, password: NewPassword }`
(`NewPassword` з `auth.schemas.ts`: 10..128 code points, не тримиться).
- `204`, `Set-Cookie` очищає `access_token` і `refresh_token` (`clearAuthCookies`).
- `400` — невалідне тіло (Zod, з назвами полів) **або** `Invalid or expired reset token` (невідомий / прострочений /
  використаний / не найновіший); `403` CSRF; `429` ліміт.

Лист (`text` + простий `html`, без даних користувача, окрім адреси в `To`): `From: MAIL_FROM`, `Subject: Reset your CRM password`,
лінк із D11, «діє N хвилин», «якщо ви не просили — проігноруйте». `Message-ID: <pwreset-<requestId>@crm.local>`
(домен — з адреси `MAIL_FROM`).

## 3. Модель даних і міграція

```prisma
// Password reset (CRM-024, design D2/D3). The token itself is never stored, only HMAC(K_hash, token).
model PasswordResetToken {
  id          String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId      String    @map("user_id") @db.Uuid
  user        User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  requestId   String    @unique @map("request_id") @db.Uuid      // = job payload; one row per request (idempotent retry)
  tokenHash   String    @unique @map("token_hash") @db.VarChar(64)
  requestedAt DateTime  @map("requested_at") @db.Timestamptz(3)  // HTTP request time; "newest wins" ordering
  expiresAt   DateTime  @map("expires_at") @db.Timestamptz(3)    // requestedAt + PASSWORD_RESET_TTL
  usedAt      DateTime? @map("used_at") @db.Timestamptz(3)
  createdAt   DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)

  @@index([userId, requestedAt(sort: Desc), id(sort: Desc)])
  @@index([expiresAt])
  @@map("password_reset_tokens")
}
```

`User` отримує `passwordResetTokens PasswordResetToken[]`. Міграція `<ts>_add_password_reset_tokens` — звичайна
(без backfill, без ручного SQL) → @database-engineer не потрібен, робить виконавець; `db:drift` зелений.

**Прибирання:** `SessionCleanupService.cleanup()` додатково видаляє батчами (той самий патерн `DELETE … WHERE id IN
(SELECT … LIMIT n)`) рядки `password_reset_tokens` з `expires_at < cutoff` (cutoff = now − `SESSION_RETENTION_DAYS`).

### 3.1 Запити (кожен — один оператор, без interactive-транзакцій)

Воркер (job `password-reset-email`, payload `{ requestId, email, requestedAt }`):
1. `findUnique users WHERE email` → `{ id, passwordHash }`. Немає або `passwordHash = null` → **return** (job completed, лист не шлеться).
2. Якщо `now ≥ requestedAt + TTL` → return (лист із мертвим лінком не шлемо).
3. `INSERT INTO password_reset_tokens (…) VALUES (…) ON CONFLICT (request_id) DO NOTHING` (`$executeRaw` або
   `createMany({ skipDuplicates: true })`).
4. `SELECT used_at, NOT EXISTS(новіший токен того ж user) AS newest FROM … WHERE request_id = $1`; якщо `used_at` не null
   або не `newest` → return (retry після використання / вже є новіший запит — лист зайвий).
5. `mail.send(...)`. Помилка транспорту → кинути далі (BullMQ retry). Логи: лише `jobId`, `attemptsMade`, `userId`,
   `err.name`/`err.code` — **ніколи** email, токен, лінк, `err.message` SMTP (може містити адресу).

Confirm (D4), ескіз:

```sql
WITH claimed AS (
  UPDATE password_reset_tokens t SET used_at = now()
  WHERE t.token_hash = $hash AND t.used_at IS NULL AND t.expires_at > now()
    AND NOT EXISTS (SELECT 1 FROM password_reset_tokens n WHERE n.user_id = t.user_id
                    AND (n.requested_at, n.id) > (t.requested_at, t.id))
  RETURNING t.user_id
), changed AS (
  UPDATE users u SET password_hash = $argon2, updated_at = now() FROM claimed c WHERE u.id = c.user_id RETURNING u.id
), revoked AS (
  UPDATE sessions s SET revoked_at = now() FROM changed ch
  WHERE s.user_id = ch.id AND s.revoked_at IS NULL RETURNING s.id
)
SELECT id FROM changed;   -- 0 рядків → 400 Invalid or expired reset token
```

Перед ним — дешевий `findUnique` за `token_hash` (`used_at`, `expires_at`): явно невалідний токен → 400 **без** Argon2
(економія CPU); остаточну перевірку робить лише CTE. Колонки/таблиці — `@map`-імена з `schema.prisma` (виконавець звіряє).

## 4. Модулі й конфігурація

```text
src/queue/queue.module.ts      @Global: QueueService (Queue 'email', add з таймаутом, close), WorkerHost (Worker 'email' за прапорцем)
src/queue/queue.constants.ts   EMAIL_QUEUE = 'email', JOB_PASSWORD_RESET = 'password-reset-email'
src/mail/mail.module.ts        @Global: provider MAIL_TRANSPORT (інтерфейс MailTransport { send(msg): Promise<void> })
src/mail/smtp-mail.transport.ts  nodemailer createTransport({ host, port, secure, auth? }); close в onModuleDestroy
src/auth/password-reset/{password-reset.service.ts, password-reset.processor.ts, password-reset.tokens.ts,
                         password-reset.email.ts, password-reset.schemas.ts}  + *.spec.ts
```

- `QueueService.add()` при `QueueUnavailableError` (таймаут/помилка Redis) → `PasswordResetService` кидає `ServiceUnavailableException`.
  Підписка `queue.on('error')`/`worker.on('error')` — лог `err.name` (без цього Node падає на unhandled 'error').
- Виконавець перевіряє в bullmq 6: (а) чи потрібен `maxRetriesPerRequest: null` для Worker-а вбудованим клієнтом;
  (б) чи є дешевий статус з'єднання для fail-fast до таймауту (бажано, не обов'язково); (в) поведінку `close()` при недоступному Redis
  (не має вішати shutdown тестів — `Promise.race` з таймаутом, якщо треба).
- Залежності `apps/api`: `bullmq@6.7.16`, `nodemailer@10.6.7` (точні версії; `ioredis` — лише якщо (а) змусить).

**Env (`env.schema.ts`)** — помилки без ехо значень (як `postgresUrl`):

| Змінна | Тип / дефолт | Примітка |
| --- | --- | --- |
| `REDIS_URL` | `redis://` або `rediss://` URL, **обов'язкова** | вже є в `.env.example`/`.env` |
| `QUEUE_PREFIX` | `^[a-z0-9-]{1,32}$`, `crm` | ключі Redis `<prefix>:email:*`; тести — унікальний префікс |
| `QUEUE_WORKER_ENABLED` | `true/false`, `true` | D8 |
| `QUEUE_ENQUEUE_TIMEOUT_MS` | `intEnv(100, 10000, 2000)` | D6 |
| `EMAIL_JOB_ATTEMPTS` | `intEnv(1, 20, 5)` | D10 |
| `EMAIL_JOB_BACKOFF_MS` | `intEnv(10, 600000, 5000)` | тести — 10..50 |
| `SMTP_HOST` / `SMTP_PORT` | рядок `localhost` / `intEnv(1, 65535, 1025)` | вже в `.env.example` |
| `SMTP_SECURE` | `true/false`, `false` | |
| `SMTP_USER` / `SMTP_PASS` | опційні, обидва або жодного (superRefine) | Mailpit не потребує |
| `MAIL_FROM` | непорожній рядок ≤ 200, дефолт `CRM <no-reply@crm.local>` | |
| `PASSWORD_RESET_URL` | `http(s)://` URL без fragment, дефолт `http://localhost:5173/reset-password`; у `production` — лише `https` | D11 |
| `PASSWORD_RESET_TTL` | `duration(300, 7200)`, `30m` | D11 |

`.env.example` — додати нові змінні з коментарями. **CI (`ci.yml`)**: `services.redis` (`redis:7-alpine`, `ports 6379:6379`,
`--health-cmd "redis-cli ping"`), `services.mailpit` (`axllent/mailpit:v1.35`, ports `1025:1025`, `8025:8025`,
`--health-cmd "/mailpit readyz"` — виконавець перевіряє команду в образі); `env`: `REDIS_URL=redis://localhost:6379`,
`SMTP_HOST=localhost`, `SMTP_PORT=1025`, `MAILPIT_API_URL=http://localhost:8025`. `docker-compose.yml` уже має redis і mailpit —
лише запінити тег mailpit (`v1.35`). Локально без Docker (рішення користувача №1): apt `redis-server` + бінарник Mailpit —
інструкцію в README додає tech-writer у кінці майлстоуну.

`RateLimit`: `AUTH_RATE_LIMITS` += `passwordResetRequest`, `passwordResetConfirm`; `SkipThrottle` email-throttler-а —
для всіх маршрутів, крім `login` і `passwordResetRequest`.

## 5. Acceptance criteria

«Mailpit» = `GET {MAILPIT_API_URL}/api/v1/search?query=to:"<addr>"`. «Активна сесія» — як у CRM-023. Помилки — формат `AllExceptionsFilter`.

### Request (non-enumerating)

- **AC-Q1.** Given користувач із паролем, When `request` з його email (у будь-якому регістрі/з пробілами), Then `202` з фіксованим
  `message`; протягом ≤ 10 с у Mailpit рівно 1 лист на цю адресу з лінком `PASSWORD_RESET_URL#token=<43 символи>`; у БД 1 рядок
  `password_reset_tokens` з `token_hash ≠ token` і `expires_at = requested_at + TTL`.
- **AC-Q2.** Для неіснуючого email і для користувача з `password_hash = NULL`: та сама відповідь (статус, тіло, набір заголовків,
  крім `Date`/`ETag`-подібних), листа немає, рядків токенів немає.
- **AC-Q3.** HTTP-обробник `request` не звертається до БД (unit: `PrismaService` не викликається; enqueue викликається з
  однаковою формою payload для обох випадків). Payload містить лише `{ requestId, email, requestedAt }` — без токена/хешу.
- **AC-Q4.** Невалідний/відсутній email або зайві поля — `400` як у login (зайві поля відкидаються, не помилка).
- **AC-Q5.** Rate limit (тести з `throttle: true`): 6-й запит з IP за 15 хв → `429` з `Retry-After`; 4-й запит на той самий
  нормалізований email за годину (з різних IP) → `429`; поведінка однакова для існуючого й неіснуючого email; заголовків
  `X-RateLimit-*-email` немає.
- **AC-Q6.** Redis недоступний (QueueService з недосяжним Redis або `add`, що не завершується): `503` з фіксованим текстом за
  ≤ `QUEUE_ENQUEUE_TIMEOUT_MS` + 1 с, однаково для існуючого й неіснуючого email; процес не падає; у логах лише назва помилки.

### Job: ідемпотентність, retry, failure

- **AC-J1.** `jobId = pwreset-<requestId>`; повторний `add` з тим самим `requestId` не створює другий job (int).
- **AC-J2 (retry, exit check §8).** Транспорт падає на 1-й спробі, успішний на 2-й (int, реальні Redis + Mailpit, малий backoff):
  у Mailpit **рівно 1** лист; `attemptsMade = 2`; у БД рівно 1 рядок токена для `requestId`.
- **AC-J3 (ідемпотентний повтор).** Процесор, викликаний двічі з тим самим payload (симуляція «лист пішов, ack втрачено»):
  обидва листи містять **той самий** токен, у БД 1 рядок; лінк з будь-якого листа працює.
- **AC-J4 (вичерпання спроб).** Транспорт завжди падає: після `EMAIL_JOB_ATTEMPTS` спроб job у стані `failed`, листа немає;
  в логах немає email, токена, лінка (перевірка перехопленого логера); рядок токена лишається і просто протухає.
- **AC-J5.** Процесор не шле лист, якщо: користувача немає; `password_hash = NULL`; токен для `requestId` уже використаний;
  є новіший запит того ж користувача; TTL уже минув на момент обробки. Job у цих випадках — `completed`, не `failed`.
- **AC-J6.** `QUEUE_WORKER_ENABLED=false`: job ставиться в чергу, але не обробляється цим процесом (лист не приходить).
- **AC-J7.** `app.close()` закриває Worker/Queue/SMTP-транспорт: тести не лишають відкритих хендлів; закриття при недоступному
  Redis завершується (не висить).
- **AC-J8.** Завершений job видаляється з Redis; failed — зберігається ≤ 24 год (`removeOnFail.age`), перевірка опцій у unit.

### Confirm

- **AC-C1.** Given дійсний токен (з листа), When `confirm` з новим паролем, Then `204`, auth-cookie очищені; login зі **старим**
  паролем → `401`, з **новим** → `200`.
- **AC-C2.** Усі сесії користувача, активні до confirm (≥ 2, з різних логінів), відкликані: `GET /me` з їхнім access-cookie → `401`,
  `refresh` їхнім refresh-cookie → `401`. Сесії **іншого** користувача не зачеплені.
- **AC-C3.** Повторний `confirm` тим самим токеном → `400 Invalid or expired reset token`, пароль не змінився вдруге.
- **AC-C4.** Два паралельні `confirm` тим самим токеном (різні паролі): рівно один `204`, другий `400`; у БД діє пароль переможця.
- **AC-C5.** Прострочений токен (`expires_at` у минулому) → `400`, пароль не змінено.
- **AC-C6.** Два запити reset поспіль → діє лише токен **новішого** запиту (за `requested_at`), старий → `400`, навіть якщо
  job-и оброблено в зворотному порядку.
- **AC-C7.** Невідомий токен правильного формату → `400 Invalid or expired reset token` (той самий текст, що в C3/C5/C6),
  Argon2 не викликається (unit).
- **AC-C8.** Тіло: токен не 43 символи base64url / пароль < 10 або > 128 code points / відсутні поля → `400` з назвами полів;
  пароль не тримиться (пробіли на краях значущі), NFKC — як у register.
- **AC-C9.** Rate limit `confirm`: 11-й запит з IP за 15 хв → `429`.
- **AC-C10.** Confirm виконується одним SQL-оператором (CTE): `test/unit/no-interactive-transaction.spec.ts` зелений; якщо
  `UPDATE users` неможливий (симуляція падіння оператора) — токен **не** позначено використаним (атомарність, int або unit на SQL).

### Безпека, дані, інфраструктура

- **AC-S1.** У БД, Redis (payload, `job.data`) і логах ніколи немає сирого токена; `token_hash` = HMAC з `K_hash`; `K_tok ≠ K_hash`
  (unit на `password-reset.tokens.ts`: детермінованість, формат 43 символи, різні `requestId` → різні токени).
- **AC-S2.** Лінк містить токен лише у fragment (`#token=`), не в query.
- **AC-S3.** Видалення користувача каскадно видаляє його токени; `SessionCleanupService.cleanup()` видаляє рядки з
  `expires_at < now − SESSION_RETENTION_DAYS` батчами (int).
- **AC-S4.** Env: відсутній/невалідний `REDIS_URL`, `SMTP_USER` без `SMTP_PASS`, `PASSWORD_RESET_URL` з fragment або `http` у
  `production`, TTL поза межами → старт падає з повідомленням без значення змінної (unit `env.schema.spec`).
- **AC-S5.** CI: `services` redis і mailpit з healthcheck; `pnpm test:e2e` у CI проходить разом із новими int-тестами;
  `db:drift` зелений.
- **AC-S6.** Swagger: обидва маршрути з усіма відповідями (202/204/400/403/429/503).

**Разом: 33 AC.**

## 6. Amendment ADR 0003 (додає виконавець, 3–5 рядків)

Password reset (CRM-024): токен лише як HMAC, одноразовий, діє лише найновіший, TTL 30 хв; confirm атомарно змінює пароль і
відкликає всі сесії; `request` не енумерує (відповідь і HTTP-шлях однакові, вся робота — у job-і, ADR 0011); ліміти з D7.

## 7. План задач і тести

1. **Інфра:** залежності, env + `.env.example`, `QueueModule`, `MailModule`, CI services, тег mailpit у compose. Unit: env.
2. **Міграція** + `cleanup()` батч.
3. **Tokens/email/processor** (unit з fake транспортом і prisma-fake: AC-J3, J5, J8, S1, S2).
4. **Service + controller + rate limits** (unit: Q3, C7; e2e).
5. **Int-тести** `test/password-reset.e2e-spec.ts` (+ `test/support/mailpit.ts`: пошук за `to:`, очікування з поллінгом ≤ 10 с,
   `DELETE /api/v1/search?query=to:...` в `afterEach`). Кожен файл — свій `QUEUE_PREFIX` (`crm-test-<random>`) і `obliterate` в
   `afterAll`. **Увага:** `createTestApp({ env })` застосовує env *після* компіляції модуля — для Redis-down (Q6), flaky
   транспорту (J2/J4), малого backoff і `QUEUE_WORKER_ENABLED=false` використовувати `overrideProvider` (`MAIL_TRANSPORT`,
   опції `QueueService`) або `process.env` до `createTestApp`; додати це як опцію хелпера.
6. Решта e2e-файлів тепер піднімає Queue/Worker → Redis потрібен для всього `test:e2e` (локально він є; CI — services).

**Ризики.** (1) bullmq 6 API з'єднання відрізняється від 5.x (спайк лише частковий) — пункти (а)–(в) §4. (2) Флакі int-тестів через
асинхронність — лише поллінг з дедлайном, без фіксованих `sleep`. (3) Job на кожен запит (D1) — флуд черги обмежений D7; per-instance
ліміти (CRM-031). (4) Конфлікт порту 1025/8025 у CI — немає (лише services).

**Follow-up (у BACKLOG, не в цьому тікеті):** лист «ваш пароль змінено»; Redis у `/ready` при другій черзі; окремий процес-воркер;
Bull Board/метрики черги.
