# CRM-005 — QA report

Гілка `feature/CRM-005-auth` @ `81d1dec`, PR #6. Виконавець: @qa-engineer, 2026-12-13.

## Матриця трасування

Скорочення: R = `test/auth-register.e2e-spec.ts`, L = `test/auth-login.e2e-spec.ts`, M = `test/auth-me.e2e-spec.ts`, S = `test/auth-security.e2e-spec.ts`, I = `test/integration/auth-register.int-spec.ts`, U = unit у `src/auth/*.spec.ts`.
Колонка «Перевіряє AC?» — чи тест справді асертить вимогу (а не лише існує).

| AC | Тест (файл › назва) | Рівень | Перевіряє AC? |
| --- | --- | --- | --- |
| AC1.1 | R › AC1.1 creates the account (`AuthResult.parse`, name, role) | e2e | так |
| AC1.2 | R › AC1.2 persists user, workspace, owner membership and session (лічильники, id, createdAt = БД) | e2e | так |
| AC1.3 | R › AC1.3 sets both HttpOnly cookies… (атрибути, agent → me 200); › stores only the HMAC of the refresh token | e2e | так |
| AC1.4 | R › AC1.4 stores an Argon2id hash (regex з параметрами, не містить пароль); U `password-hasher.spec` | e2e+unit | так |
| AC1.5 | R › AC1.5 leaks no secrets (тіло + заголовки без `$argon2`, пароля, `eyJ`) | e2e | так |
| AC1.6 | R › AC1.6 two registrations get separate workspaces | e2e | так |
| AC1.7 | R › AC1.7 normalizes the email; U `auth.schemas.spec` | e2e+unit | так |
| AC1.8 | R › AC1.8 rejects the same email in another case with 409 (лічильники) | e2e | так |
| AC1.9 | R › AC1.9 a duplicate is 409… (формат, message, без cookie, хеш і `updatedAt` без змін) | e2e | так |
| AC1.10 | R › AC1.10 registering over a user without a password… (409, hash null, login 401) | e2e | так |
| AC1.11 | I › AC1.11 two concurrent registrations (один fulfilled, один `ConflictException`, 1/1/1/1/1); › citext race `race@`/`RACE@` | int (service) | так, але не на рівні HTTP (див. прогалини) |
| AC1.12 | R › AC1.12 an empty body names both fields (без тіла, `{}`, `null`) | e2e | так |
| AC1.13 | R › AC1.13 malformed JSON is 400 in the common format | e2e | так |
| AC1.14 | R › AC1.14 rejects an invalid email (9 значень, у т.ч. завдовгий); U 254 приймає / 255 відхиляє | e2e+unit | так |
| AC1.15 | R › AC1.15 rejects an invalid password (6 значень, у т.ч. 9 символів) | e2e | так |
| AC1.16 | R › AC1.16 accepts 10 and 128 (login з довгим), 129 → 400 і `hash` не викликано | e2e | так |
| AC1.17 | R › AC1.17 does not trim the password | e2e | так |
| AC1.18 | R › AC1.18 counts code points… (emoji-пароль 9 cp, ≥10 UTF-16 → 400) | e2e | так |
| AC1.19 | R › AC1.19 NFC at registration, NFD at login | e2e | так |
| AC1.20 | R › AC1.20 10 000 символів → 400 без хешування; 200 KB → 413 у єдиному форматі | e2e | так |
| AC1.21 | R › AC1.21 ignores extra fields (id, role, workspaceId, passwordHash, name) | e2e | так |
| AC1.22 | R › AC1.22 neither the password nor a hash reaches the logs (201, 409, 400, 400-довгий, 500; перевірка, що 500 залоговано); L › AC2.10 | e2e | частково: не кожен сценарій AC1.9–AC1.21 окремо, але всі класи статусів покрито |
| AC1.23 | R › AC1.23 atomicity (тригер на `memberships` і на `workspaces` → 500, без cookie, без деталей, лічильники 0, повтор 201); I › AC1.23 | e2e+int | так |
| AC2.1 | L › AC2.1 signs in | e2e | так |
| AC2.2 | L › AC2.2 normalizes the email | e2e | так |
| AC2.3 | L › AC2.3 changes no account data (users deep-equal, лічильники; sessions +1 — за D4) | e2e | так |
| AC2.4 | L › AC2.4 unknown email, wrong password and a user without a password look identical (тіла без `timestamp`, заголовки, без Set-Cookie) | e2e | так |
| AC2.5 | L › AC2.5 (5 паролів → 401, `""` → 400 за AC2.7) | e2e | так |
| AC2.6 | L › AC2.6 performs exactly one password verification per attempt (4 виклики, `null` для відсутнього/без пароля); U `auth.service.spec`, `password-hasher.spec` | e2e+unit | так |
| AC2.7 | L › AC2.7 rejects %s with 400 (6 кейсів); › a short password is a 401 | e2e | так |
| AC2.8 | L › AC2.8 the same malformed input gives the same 400… | e2e | так |
| AC2.9 | L › AC2.9 signing in twice works… | e2e | так |
| AC2.10 | L › AC2.10 no password or hash in the response or the logs | e2e | так |
| AC3.1 | M › AC3.1 returns the user and workspaces after register and after login, equal to the database | e2e | так |
| AC3.2 | M › AC3.2 without a cookie: 401 | e2e | так |
| AC3.3 | M › AC3.3 every kind of bad cookie (порожня, сміття, підпис, payload, `alg:none`, прострочений, чужий секрет, refresh-секрет) — однакове 401; U guard/token | e2e+unit | так |
| AC3.4 | M › AC3.4 a deleted user gets 401 even with a still-valid token | e2e | так |
| AC3.5 | M › AC3.5 exposes exactly user{id,email,createdAt} and workspaces[{id,name,role}] | e2e | так |
| AC3.6 | M › AC3.6 each user sees only their own workspace (+ підміна `userId` у query) | e2e | так |
| AC3.7 | M › AC3.7 lists all memberships ordered by created_at, then id (однаковий `createdAt` у двох) | e2e | так |
| AC3.8 | M › AC3.8 is read-only (знімок усіх 5 таблиць до/після, без Set-Cookie) | e2e | так |
| AC3.9 | M › AC3.9 POST /v1/auth/me does not exist (404 NOT_FOUND) | e2e | так |
| AC4.1 | S › AC4.1 nobody can sign in with any of five passwords (5 сид-юзерів × 5 паролів, справжній `runSeed`) | e2e | так |
| AC4.2 | S › AC4.2 registering a seeded email is 409 (5 юзерів, hash null, 2 workspaces / 6 memberships, 0 sessions) | e2e | так |
| AC4.3 | S › AC4.3 the seeded memberships are not reachable without authentication | e2e | так |
| AC4.4 | S › AC4.4 the code never updates passwordHash… (статичний regex по `src/auth/*.ts`) + AC1.9/1.10/4.2 | e2e (static) | так, але слабка (див. прогалини) |
| ADR CSRF | S › CSRF protection (403 login/register cross-origin, trusted origin → 200, без Origin → 200) | e2e | так |
| ADR guard | S › global guard (`/health`, `/ready`, `/docs-json` публічні; `/me` захищено) | e2e | так |
| NFR Swagger | S › documents the three auth endpoints in OpenAPI (коди, cookie-схема, security на `me`) | e2e | так |

Усі 55 AC/правил зіставлено; AC без тесту немає.

## Прогалини та негативні кейси (не блокують)

| # | Серйозність | Опис |
| --- | --- | --- |
| G1 | minor | AC1.11 (гонка) перевірено лише на рівні `AuthService` (int). Немає HTTP-рівня з `Promise.all` двох POST (201 + 409, не 500). Ризик низький: мапінг P2002 → 409 перевіряється в int-тесті й unit `auth.service.spec`. |
| G2 | minor | AC4.4 — статичний regex `user\.(update\|upsert\|updateMany)\(`; не ловить `$executeRaw`, `this.prisma['user'].update` чи псевдонім клієнта. Поведінкові AC1.9/1.10/4.2 це страхують. |
| G3 | minor | AC1.22 перевіряє логи агрегатно (один збірний тест), а не після кожного AC1.9–1.21. Достатньо для класів 2xx/4xx/5xx. |
| G4 | minor | Немає тесту на `/me` лише з `refresh_token`-cookie (без `access_token`) → очікується 401. Поведінка випливає з guard (читає лише `access_token`), AC3.3 покриває refresh-секрет, але не refresh-cookie. |
| G5 | info | Access-JWT не звіряється з `sessions` (звичайне для ADR 0003, R5): токен чинний ≤ 15 хв після відкликання сесії. Тест — у CRM-023. |
| G6 | info | AC2.6 опційний timing-smoke не реалізовано (спец: необов'язковий). |

Додаткові ручні негативні проби на живому API (поза набором тестів): cross-origin POST login лише з `Origin: https://evil.example` → 403; лише з `Sec-Fetch-Site: cross-site` → 403; `Content-Type: text/plain` з evil Origin → 403; 403 повертається до валідації тіла (`{}`) і без Set-Cookie. Нових тестів не додавалось (прогалини minor, код не змінювався).

## Додані тести

Немає (за інструкцією: прогалини G1–G4 лише описано; жодних змін у `apps/api`).

## Знайдені дефекти

Немає. Дефектів рівня blocker/major/minor не знайдено; G1–G4 — пропозиції щодо посилення тестів.

## Перевірки

`pnpm build` ✅ · `typecheck` ✅ · `lint` ✅ · `test` ✅ (12 файлів / 186) · `test:e2e` ✅ (10 файлів / 141, ~25 с) · `db:drift` ✅ (No difference detected)

```
pnpm test        Test Files 12 passed (12)  Tests 186 passed (186)
pnpm test:e2e    Test Files 10 passed (10)  Tests 141 passed (141)
pnpm db:drift    No difference detected.
```

## Evidence

Зібраний API (`node dist/main.js`, порт 3100, dev-БД `crm`, `CORS_ORIGIN=http://localhost:5173,http://localhost:3100`), гілка `evidence`, коміт `fc6b906`. Значення токенів у `Set-Cookie`/`Cookie` замасковані (6 символів + довжина); тестовий акаунт `qa+crm005@example.test` з фейковим паролем після зйомки видалено з dev-БД, сервер зупинено.

| Файл | Які AC показує |
| --- | --- |
| [`CRM-005/01-api-calls.png`](https://github.com/hansmen/crm-duet/blob/evidence/CRM-005/01-api-calls.png) | register 201 + 2 HttpOnly cookie (AC1.1, 1.3, 1.5, нормалізація 1.7); me 200 з cookie (AC3.1); me 401 без cookie (AC3.2); login 401 невірний пароль = неіснуючий email = сид-акаунт без пароля, однакове тіло (AC2.4, 2.5, 4.1); register дубль 409 в іншому регістрі (AC1.9, 1.8); register сид-email 409 (AC4.2); 400 пароль 9 символів (AC1.15); CSRF 403 на cross-origin login/register, довірений origin → 200 (ADR 0003); стан БД: argon2id-префікс, `Personal workspace`, `owner`, 2 сесії (AC1.2, 1.4) |
| [`CRM-005/02-swagger-ui.png`](https://github.com/hansmen/crm-duet/blob/evidence/CRM-005/02-swagger-ui.png) | Swagger UI: тег `auth` з `POST /v1/auth/register`, `POST /v1/auth/login`, `GET /v1/auth/me` (замок = cookie-схема), кнопка Authorize |

Примітка: скрипт `capture.cjs` зі скіла не вміє cookie/заголовки, тому використано його копію з розширенням (cookie-jar, `headers`, маскування токенів) у scratchpad; файл скіла не змінювався.

## Вердикт: pass

Наступний крок: `security-reviewer` ∥ `code-reviewer`.
