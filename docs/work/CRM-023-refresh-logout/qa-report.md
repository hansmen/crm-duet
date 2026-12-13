# CRM-023 — QA report

Гілка `feature/CRM-023-refresh-logout` @ b206f15 (+ незакомічені зміни рев'ю-документів). Тестове середовище: `crm_test`; evidence — dev-БД `crm`.

## Матриця трасування

Файли: `R` = `apps/api/test/auth-refresh.e2e-spec.ts`, `L` = `auth-logout.e2e-spec.ts`, `S` = `auth-sessions.e2e-spec.ts`, `T` = `auth-rate-limit.e2e-spec.ts`, `I` = `test/integration/session-rotation.int-spec.ts`; unit — `src/auth/*.spec.ts`.

| AC | Тест (файл › назва) | Рівень | Статус |
| --- | --- | --- | --- |
| AC-R1 | R › AC-R1 rotates (204, атрибути cookie, Max-Age ≤ залишку, T1 used, T2 у тій самій сесії, me 200); I › AC-R1/R2; session.service.spec › AC-R1; auth-cookies.spec | e2e + int + unit | ✅ |
| AC-R2 | R › AC-R2 chain keeps expires_at (3 used + 1 unused); I › AC-R1/R2 | e2e + int | ✅ |
| AC-R3 | R › AC-R3 reuse (401, cookie очищено, revoked, T2 і access мертві, warn без секретів); auth.service.spec/session.service.spec › AC-R3 | e2e + unit | ✅ |
| AC-R4 | R › AC-R4 (рівно {204,401}, сесія відкликана, токен переможця → 401); I › AC-R4 N=10 (1 успіх, 9 reuse, used_at один раз) | e2e + int (PostgreSQL) | ✅ |
| AC-R5 | R › AC-R5 (6 кейсів, однакове тіло, cookie очищено, снапшот БД незмінний); session.service.spec › AC-R5 (без жодного виклику БД) | e2e + unit | ✅ |
| AC-R6 | R › AC-R6; session.service.spec › AC-R6 | e2e + unit | ✅ |
| AC-R7 | R › AC-R7 (logout і reuse, нових токенів немає); session.service.spec › AC-R7 | e2e + unit | ✅ |
| AC-R8 | R › AC-R8 (refresh без access; refresh-cookie не автентифікує me) | e2e | ✅ |
| AC-R9 | R › AC-R9 (тіла й логи без токенів, хешів, JWT-секретів; успіх, 401, reuse) | e2e | ✅ |
| AC-R10 | R › AC-R10 (403, без Set-Cookie, токен не використано) | e2e | ✅ |
| AC-L1 | L › AC-L1 (204, обидві cookie з атрибутами, revoked, me/refresh → 401); unit auth.service/session.service/auth-cookies | e2e + unit | ✅ |
| AC-L2 | L › AC-L2 (без cookie і повторно, снапшот БД) | e2e + unit | ✅ |
| AC-L3 | L › AC-L3 (лише access відкликає сесію; сміття/прострочений/невідомий — 204 і БД незмінна) | e2e + unit | ✅ |
| AC-L4 | L › AC-L4 (S2 далі me 200 і refresh 204) | e2e | ✅ |
| AC-L5 | L › AC-L5 | e2e + unit | ✅ |
| AC-L6 | L › AC-L6 (403, сесія активна, me 200) | e2e | ✅ |
| AC-S1 | S › AC-S1; access-token.guard.spec › AC-S1; session.service.spec › AC-S1 | e2e + unit | ✅ |
| AC-S2 | S › AC-S2; session.service.spec › AC-S2 | e2e + unit | ✅ |
| AC-S3 | S › AC-S3 (випадковий sid; sub=A + sid=B) ; session.service.spec › AC-S3 | e2e + unit | ✅ |
| AC-S4 | S › AC-S4 | e2e | ✅ |
| AC-S5 | access-token.guard.spec › AC-S5 (verify/isActive не викликаються); S › AC-S5 (/health з відкликаною cookie) | unit + e2e | ✅ (див. G1) |
| AC-C1 | S › AC-C1 ×2 (витіснена лише найстаріша; її access і refresh мертві); I › AC-C1; session.service.spec › AC-C1 | e2e + int + unit | ✅ |
| AC-C2 | S › AC-C2 (відкликані й прострочені не рахуються); session.service.spec › AC-C2 | e2e + unit | ✅ |
| AC-T1 | T › AC-T1 (11-й login 429, формат помилки, Retry-After ≤ 60, без Set-Cookie, `verify` не викликано) + «invalid bodies count» | e2e | ✅ |
| AC-T2 | T › AC-T2 (різні IP, регістр/пробіли, Retry-After-email ≤ 900, інший email не заблоковано); auth-rate-limit.spec (emailTracker) | e2e + unit | ✅ |
| AC-T3 | T › AC-T3 (user не створено) | e2e | ✅ |
| AC-T4 | T › AC-T4 (31-й refresh і logout) | e2e | ✅ |
| AC-T5 | T › AC-T5 ×2 (окремі лічильники; me/health/ready/docs-json без 429 і без заголовків; заголовки на обмежених) | e2e | ✅ |
| AC-T6 | T › AC-T6 (TRUST_PROXY=0, підроблений XFF); + доповнення з TRUST_PROXY=1 | e2e | ✅ |
| AC-T7 | env.schema.spec › AC-T7 (default, 0/1/5, відхилення -1/6/abc/true/1.5/'' без ехо) | unit | ✅ |

### Exit check M5

| Вимога | Покриття | Статус |
| --- | --- | --- |
| valid / invalid authentication | CRM-005 auth-login/me/security e2e + AC-R1, AC-R5, AC-S3 | ✅ |
| expired credentials | CRM-005 AC3.3 (прострочений JWT) + AC-R6, AC-S2 | ✅ |
| reused credentials | AC-R3, AC-R4 (e2e + N=10 int), AC-L5 | ✅ |
| session revocation | AC-L1, AC-L4, AC-S1, AC-C1 | ✅ |
| rate limits | AC-T1…AC-T6 | ✅ |

Перевірка якості асертів: переглянуто тіла e2e-тестів — вони перевіряють і HTTP-відповідь (статус, формат помилки, Set-Cookie, атрибути), і стан БД (снапшоти, `usedAt`/`revokedAt`/`expiresAt`), і наслідки (me/refresh після події), а не лише статус. Порожніх або tautological тестів не знайдено.

## Прогалини

| # | Опис | Оцінка |
| --- | --- | --- |
| G1 | AC-S5 в e2e перевіряє лише `/health`; відсутність lookup-у сесії для register/login/refresh/logout підтверджено тільки unit-тестом guard-а (`@Public()`), а e2e логін/refresh/logout працюють без валідної сесії | minor, прийнято: поведінкову гарантію дають e2e AC-L2/AC-R8 (маршрути працюють без активної сесії) |
| G2 | AC-R4 e2e — один запуск гонки (недетермінована за таймінгом); детермінований варіант — int-тест N=10 на PostgreSQL | прийнято, інваріант (рівно 1 переможець) однаковий для будь-якого переплетення |
| G3 | Ліміти in-memory, per-instance; поведінка після рестарту сервера (лічильники скидаються) не тестується | відомий ризик design R, до майлстоуну 8 (Redis) |

Нових тестів не додавалось: прогалини minor і прийняті, дефектів, що вимагали б тесту, що падає, немає.

## Додані тести

Немає (вся тестова база CRM-023 — від backend-developer; QA лише верифікував і доповнив evidence).

## Знайдені дефекти

Немає. Спостереження (не дефекти): 429 на email-ліміті має заголовок `Retry-After-email` (суфікс throttler-а), на IP-ліміті — `Retry-After`; це відповідає design §3. Дубльований заголовок `Origin` у запиті (артефакт мого скрипта) дає 403 CSRF — це коректна поведінка.

## Перевірки

Запущено з кореня на гілці (`crm_test`, я — єдиний запускач e2e):

| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ (prisma generate + nest build) |
| `pnpm typecheck` | ✅ |
| `pnpm lint` | ✅ 0 попереджень |
| `pnpm test` | ✅ 14 файлів, 246 тестів |
| `pnpm test:e2e` | ✅ 15 файлів, 182 тести (включно з int-spec) |
| `pnpm db:drift` | ✅ No difference detected |

## Evidence

Зібраний API (`node dist/main.js`, порт 3100, dev-БД `crm`, `CORS_ORIGIN=http://localhost:5173`, POST з `Origin`), гілка `feature/CRM-023-refresh-logout@397ccd3`. Токени в cookie замасковані (перші 6 символів + довжина). Тестовий користувач `qa+crm023@example.test` видалений з dev-БД, сервер зупинено.

Посилання: `https://github.com/hansmen/crm-duet/blob/evidence/CRM-023/01-api-calls.png`, `.../02-swagger-ui.png`.

| Файл | Що показує | AC |
| --- | --- | --- |
| `01-api-calls.png` | register 201 → me 200 | AC-S1 (базова лінія) |
| `01-api-calls.png` | refresh лише з refresh-cookie → 204, нові `access_token`+`refresh_token` (Max-Age 900 / 2592000, `Path=/v1/auth`, SameSite=Strict) → me 200 | AC-R1, AC-R8 |
| `01-api-calls.png` | повторний refresh старим T1 → 401 `Invalid refresh token`, cookie очищено; me з access ротації → 401; refresh з T2 → 401; у БД обидва токени/сесія відкликані | AC-R3, AC-S1, AC-R7 |
| `01-api-calls.png` | cross-origin refresh (`Origin: https://evil.test`, `Sec-Fetch-Site: cross-site`) → 403, без Set-Cookie | AC-R10 |
| `01-api-calls.png` | login (друга сесія) → logout 204 з очищенням обох cookie → me 401 → refresh 401; повторний logout без cookie → 204 | AC-L1, AC-L2 |
| `01-api-calls.png` | 11-й login за хвилину → 429 `TOO_MANY_REQUESTS`, `Retry-After: 60`, без Set-Cookie | AC-T1 |
| `01-api-calls.png` | DB: 2 сесії користувача, обидві revoked; кількість токенів/used (2/1 і 1/0) | AC-R3, AC-L1 |
| `01-api-calls.png` | заголовки `X-RateLimit-*` на auth-маршрутах (login ще й `-email`) | AC-T4, AC-T5 |
| `02-swagger-ui.png` | `/docs`: `POST /v1/auth/refresh` і `/logout` у групі auth із замком cookie-auth | контракт §3 |

## Вердикт: pass
