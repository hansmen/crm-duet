# CRM-024 — log

## 2026-12-18 · @solution-architect · DONE

- Артефакти: `docs/work/CRM-024-password-reset/design.md` (33 AC), `docs/adr/0011-background-jobs-bullmq.md` (proposed).
- Spike: bullmq 6.7.16 + nodemailer 10.6.7 проти локальних Redis/Mailpit — jobId-дедуп, retry з backoff, 1 лист у Mailpit;
  `Queue.add` висить при недоступному Redis → таймаут enqueue (D6).
- Ключові рішення: D1 (HTTP-шлях request без БД, job на кожен email), D2 (токен = HMAC від requestId, сирий токен ніде не
  зберігається), D3 (діє лише найновіший токен), D4 (confirm одним CTE-оператором), D6 (Redis down → 503 для всіх), D8 (воркер
  у процесі API з прапорцем), D9 (чистий bullmq, не @nestjs/bullmq).
- Для виконавця: перевірити пункти (а)–(в) §4 щодо API з'єднання bullmq 6; хелпер `createTestApp` застосовує env після
  компіляції — потрібна опція overrideProvider.
- next: @backend-developer

## 2026-12-18 · [CRM-024] [@backend-developer] [DONE]

- **Зроблено** (за `design.md`, 33 AC): `QueueModule` (BullMQ `email`, `QueueService.add` з таймаутом, `WorkerHost` за прапорцем),
  `MailModule` (nodemailer SMTP за токеном `MAIL_TRANSPORT`), env (`REDIS_URL`, `QUEUE_*`, `EMAIL_JOB_*`, `SMTP_*`, `MAIL_FROM`,
  `PASSWORD_RESET_URL/TTL`), міграція `20261218120000_add_password_reset_tokens` (згенерована `migrate diff`, без ручних правок),
  `POST /v1/auth/password-reset/request` (202) і `/confirm` (204), job `password-reset-email`, прибирання протухлих токенів у
  `SessionCleanupService`, CI `services:` redis + mailpit, тег mailpit у compose, `.env.example`.
- **Документи:** ADR 0011 → `accepted` (+ секція «Implementation notes»), amendment у ADR 0003.
- **Перевірки bullmq 6 (§4 design):** (а) `Worker` сам ставить `maxRetriesPerRequest: null`, Queue лишається з дефолтом; **але в native ESM
  bullmq не вміє будувати клієнт із `connection.url` без `ioredis`** (`require` недоступний) → `ioredis@6.2.0` — пряма залежність (design
  дозволяв, «якщо змусить»); (б) дешевого статусу з'єднання для fail-fast немає (`Queue.client` не ioredis-інстанс) — лише таймаут;
  (в) `Queue.close()` при мертвому Redis повертається миттєво, `Worker.close()` — **висне**; тому `close(force)`, якщо воркер не був `ready`
  / втратив з'єднання (AC-J7 покрито e2e з недоступним Redis, закриття < 8 с).
- **Тестова інфраструктура:** `createTestApp({ queue, mailTransport, overrides })` — токен `QUEUE_OPTIONS`; кожен app отримує випадковий
  `QUEUE_PREFIX` (`crm-test-<hex>`), ключі видаляються після `app.close()`; `test/support/{mailpit,queue}.ts` (пошук за унікальним
  адресатом, полінг з дедлайном, flaky/broken транспорт); `resetDatabase` чистить і `password_reset_tokens`.
- **Тести:** unit (env 28 нових кейсів, tokens, email, processor, service, queue.service/options) + `test/password-reset.e2e-spec.ts`
  (22 тести на реальних Redis і Mailpit: Q1–Q6, C1–C10, J1–J4, J6, J7, S1, S2, S6, CSRF) + `test/integration/password-reset-cleanup.int-spec.ts`
  (S3, унікальність). AC-J5 і J8 — unit.
- **Перевірки (один повний прогін):** build 0 · typecheck 0 · lint 0 warnings · `test` 58 файлів / 1517 тестів · `test:e2e` 52 файли /
  1098 passed + 1 todo · `db:drift` «No difference». Перший повний прогін e2e мав 1 падіння у
  `activities-concurrency.int-spec.ts` R1 (race-тест, до цього тікета не торкається; 3/3 зелені окремо і зелений повторний повний прогін) —
  схоже на флакі, див. handoff.
- **Відхилення від design:** (1) `ioredis` (див. вище); (2) `PASSWORD_RESET_URL` з дефолтом `http://localhost…` у `production` не стартує
  (https-перевірка) — у production змінну треба задати явно; (3) fail-fast (б) не реалізовано; (4) `QueueService.add(name, data, jobId)` —
  `jobId` окремим аргументом.
- **Ризики:** CI-образи `axllent/mailpit:v1.35` і `/mailpit readyz` не перевірені (немає Docker) — лише бінарник `mailpit readyz` локально;
  порядок закриття Worker/Prisma при shutdown не гарантований Nest (job повторюється, ідемпотентний).
- next: @qa-engineer ∥ @code-reviewer ∥ @security-reviewer

## QA

## [CRM-024] [@qa-engineer] [DONE] — 2026-12-18

- **Матриця:** 33 AC уже покриті виконавцем (unit + `test/password-reset.e2e-spec.ts` + `test/integration/password-reset-cleanup.int-spec.ts`). Прогалини — лише в e2e на реальному стеку (Redis/Postgres/Mailpit); їх закрито.
- **Додано:** `apps/api/test/password-reset-qa.e2e-spec.ts` — 17 тестів:
  - конкурентність/порядок (4): 6 паралельних confirm одним токеном → рівно один 204 і один `used_at`; старий токен мертвий після використання нового; паралельно старий+новий → переможе лише новий; токен видаленого користувача → 400;
  - TTL (3): межа ±1 с; запит старший за TTL у воркері → без листа/рядка, job completed; зіпсований payload → completed без retry;
  - failure/retry (3): retry після того, як токен уже використано → без листа; вичерпаний job → новий запит працює, старий токен 400; retry не подовжує TTL;
  - сесії (3): сесія, створена між запитом і confirm, відкликається, раніше відкликані зберігають `revoked_at`; відмовлений confirm нічого не відкликає; confirm без активних сесій;
  - Redis недоступний (1): 503 без рядка токена/листа, валідація (400) раніше за 503, confirm працює без Redis;
  - ізоляція (3): лист A іде лише A (один одержувач, без Cc/Bcc), B не зачеплений, токен A не чіпає B; header-injection у email → 400 без листів; два користувачі — кожен лінк лише для свого акаунта.
- **Перевірки:** новий файл 17/17 (3 прогони поспіль, стабільно); `test/unit/source-hygiene.spec.ts` 15/15; `pnpm lint` (oxlint) і `tsc --noEmit` чисті. Повний набір не запускався (економний режим).
- **Дефекти:** не знайдено; продакшн-код не змінювався.
- **Спостереження (не дефект, за дизайном D3):** «newest wins» враховує й запит, лист якого не вдалося відправити (вичерпані спроби): попередній лінк теж мертвий, доки користувач не зробить новий запит.
- **Вердикт:** PASS. next: @code-reviewer (після security-reviewer APPROVED).
