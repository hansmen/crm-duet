# CRM-023 — Security review

- **Рев'юер:** @security-reviewer, 2026-12-13
- **PR:** #7, гілка `feature/CRM-023-refresh-logout`, `git diff origin/main...HEAD` (коміт `b206f15`)
- **Вхід:** ADR 0003 (Amendment CRM-023), `design.md`, `log.md`, `docs/work/CRM-005-auth/security-review.md` (#1, #4)

## Знахідки

| # | Серйозність | Файл:рядок | Проблема | Сценарій атаки | Рекомендація |
| --- | --- | --- | --- | --- | --- |
| 1 | **major** | `apps/api/src/auth/auth-rate-limit.ts:34-35`; `apps/api/src/auth/auth.schemas.ts:8` | Email-трекер перевіряє довжину **сирого** рядка (`email.length <= 320`) **до** нормалізації і при перевищенні переходить на ключ `ip:…`. Zod-схема `Email` сирої довжини не обмежує: спершу `trim()`, потім `max(254)`. Рядок із 400 пробілами + `victim@example.com` трекер рахує за IP, а схема приймає як `victim@example.com`. | Per-email ліміт (10/15 хв, «across all IPs») обходиться повністю. Розподілений перебір пароля / credential stuffing проти одного акаунта з N IP дає 10·N спроб/хв без обмеження на акаунт. Саме цей сценарій закривала знахідка #1 CRM-005 (major). PoC (`tsx`, реальні `emailTracker` і `LoginBody`): `tracker(' '×400 + 'Victim@Example.com') = ip:203.0.113.7`, `LoginBody.safeParse(...) = { success: true, email: 'victim@example.com' }`. | (а) У трекері спершу нормалізувати, потім перевіряти довжину: `const n = normalizeEmail(email); if (n.length <= 254) return 'email:' + n`. (б) Обмежити сиру довжину і в схемі: `z.string().max(320).transform(normalizeEmail)…`, щоб padded-ввід давав 400. Краще зробити обидва. Додати unit-кейс (padded email → `email:victim@…`) і e2e: 11-й login з padded email з іншого IP → 429. |
| 2 | minor (прийнятий ризик R3, але формулювання неточне) | `apps/api/src/auth/auth-rate-limit.ts:17-19`; design §9 R3; README:197-198 | Email-лічильник рахує кожен запит, і успішні теж, незалежно від існування акаунта. Блок триває 15 хв і не подовжується. | Атакувальник з одного IP робить 11 запитів на 15 хв і **безстроково** тримає логін жертви заблокованим. Справжній пароль теж отримує 429. Одна IP-адреса (10/хв) так утримує заблокованими ~15 акаунтів, кілька IP — усі відомі email компанії. Чинні сесії працюють до 30 днів через refresh, тому шкода обмежена новими пристроями і повторним входом після logout. У R3 сказано «≤15 хв», а насправді блокування безстрокове. | Не блокує merge. Виправити формулювання в design R3 і ADR (блокування можна тримати безстроково, ~1 запит/хв на акаунт). Завести follow-up тікет (M8/Redis): ключ (email, IP) з жорстким лімітом + м'якший per-email, або device cookie / CAPTCHA після N невдач (OWASP «device cookies»). |
| 3 | minor | `apps/api/src/auth/auth.module.ts:23`; `@nestjs/throttler` `handleRequest` (`setHeaders` default `true`) | Login віддає `X-RateLimit-Remaining-email` / `-Reset-email`. Будь-хто бачить, скільки спроб входу на конкретний email було за останні 15 хв, і успішні входи власника теж. | Оракул активності: атакувальник раз на кілька хвилин робить один невдалий login на email жертви. Якщо `Remaining-email` зменшився більше, ніж на його власні запити, хтось (зазвичай сам власник) входив чи пробував увійти. Існування акаунта це не розкриває, бо лічильник рахує однаково, але розкриває поведінку користувача і показує, коли спрацює блокування з #2. | `setHeaders: false` на throttler-і `email` (на рівні named throttler в `forRoot`). Якщо клієнту потрібен `Retry-After`, віддавати загальний IP-заголовок або виставляти `Retry-After` без суфікса в кастомному `errorMessage`/фільтрі. |
| 4 | nit | `apps/api/src/auth/session.service.ts:46-51` | Витіснення понад 10 сесій іде за `createdAt` (час login), а не за останнім використанням. Дві паралельні логін-операції можуть на мить дати 11 активних сесій. | Без зловмисного сценарію: витіснити сесії може лише той, хто знає пароль. Пристрій, на якому давно залогінились і яким активно користуються, вилетить першим. | За бажання сортувати за часом останньої ротації (`max(refresh_tokens.created_at)`) або задокументувати поведінку. |
| 5 | nit | `apps/api/src/auth/auth-rate-limit.ts:35` | IP-fallback email-трекера бере сирий `req.ip`, без IPv6 `/64`-нормалізації, яку робить стандартний `getTracker` 6.8.0 (`normalizeIp`). | Після виправлення #1 fallback спрацьовує лише для вводу, який Zod однаково відхиляє (400), тож сценарію немає. IP-throttler `default` нормалізує `/64` коректно. | Можна повертати `ip:${normalizeIp(...)}` або просто фіксований ключ `invalid`. |

Знахідок рівня **blocker** немає.

## Закриття знахідок CRM-005

- **#1 (major, rate limit)** — закрито **частково**. IP-ліміти на login/register/refresh/logout працюють коректно. Per-email ліміт обходиться (знахідка #1 вище). Після виправлення #1 вважаю закритим.
- **#4 (minor, ріст сесій)** — кап у 10 активних сесій реалізовано, login обмежено throttler-ом. Очищення прострочених і відкликаних рядків перенесено в CRM-028 (BACKLOG). Для цього тікета закрито.
- **#3 (exp у payload)** — закрито ще в re-review CRM-005 (`exp`/`iat` обов'язкові).
- **#2 (NODE_ENV/плейсхолдери)** — лишається в CRM-029. Наслідки зменшено: guard тепер звіряє `sid` із `sessions` і `userId`, тож токен, підписаний злитим секретом, мусить назвати справжній активний `sid` жертви. Довільний UUID більше не проходить.

## Що перевірено (без знахідок)

**Ротація і гонки** (`session.service.ts:58-96`). Claim виконується як `UPDATE … WHERE id = $1 AND used_at IS NULL`. У Postgres READ COMMITTED друга паралельна транзакція чекає на row lock, після COMMIT першої перечитує `WHERE` і отримує 0 рядків. Тож два успішні refresh одним токеном неможливі (int-spec: 10 паралельних → 1 успіх, 9 reuse). Будь-яке друге використання, зокрема паралельне, відкликає сесію (`revoke` → `sessions.revoked_at`). Гонку «переможець створює наступника вже після того, як програвший відкликав сесію» розібрано: наступник лежить у відкликаній сесії, і guard та rotate однаково дають 401. Дійсність визначає лише `sessions.revoked_at/expires_at`, тому відкликання/закінчення сесії миттєво вбиває і refresh, і access. Падіння між claim і create (R8) — fail-closed. Ротація не подовжує сесію (абсолютний TTL, `refreshTtlSeconds` — залишок). Формат токена перевіряється до запиту до БД. У лог потрапляє лише `sessionId`, без токена й хеша.

**Відкликана чи прострочена сесія.** `rotate` відхиляє її до перевірки `usedAt` (без зайвого revoke). Guard `isActive` перевіряє існування, `userId === sub`, `revokedAt === null` і `expiresAt > now`.

**Logout.** Відкликає сесію з refresh-cookie (зокрема вже використаного токена) та/або з **верифікованого** access-JWT. Чужу сесію без її токена відкликати не можна. Ідемпотентний, 204 без розкриття стану. Старий викрадений refresh-токен дає змогу розлогінити жертву, але те саме вже дає reuse detection, тож новий вектор не з'являється.

**CSRF / cookie.** `enableCsrfProtection` — глобальний middleware, він стоїть до guard-ів, тож refresh/logout із чужого сайту отримують 403 ще до throttler-а і не витрачають ліміт. `refresh_token`: `HttpOnly`, `SameSite=Strict`, `Path=/v1/auth` (path-match RFC 6265 не зачіпає `/v1/authX`), host-only. `access_token`: `Lax`, `/`. `clearAuthCookies` повторює `path/sameSite/secure/httpOnly`, тому браузер справді видаляє обидві cookie. Cookie очищаються лише на 401 refresh (на 5xx не очищаються, що коректно). Logout-CSRF додатково закриває `SameSite`.

**Guard** (`access-token.guard.ts`). `@Public()` повертає `true` до будь-якого доступу до БД. Запит до БД відбувається лише після валідного підпису JWT, тож неавтентифікований трафік не породжує DB-lookup (немає підсилення DoS). Кешу немає (миттєве відкликання). Відповідь `Authentication required` однакова для всіх причин. Обходу через `@Public()` у diff немає. Нових публічних маршрутів лише два (refresh, logout), обидва навмисні.

**Rate limit.** Порядок такий: CSRF middleware → глобальний `AccessTokenGuard` (для Public одразу `true`) → method-level `ThrottlerGuard` → Zod pipe. Throttler рахує всі запити, що дійшли до маршруту, включно з 400/401 і з успішними (e2e AC-T1). Ключ `sha256(Class-handler-throttler-tracker)` — окремий лічильник на маршрут. Throttler-и сортуються за ttl: IP (1 хв) перевіряється першим, і при його блоці email-лічильник не зростає. Блок не подовжується запитами під час блоку (`ThrottlerStorageService.increment`). IPv6 нормалізується до `/64` (6.8.0 `normalizeIp`), тож ротація адрес у межах /64 ліміт не обходить. Email-нормалізація трекера (`normalizeEmail`) збігається зі схемою, якщо не враховувати довжину (#1). Тестове відключення throttler-а (`overrideProvider(ThrottlerStorage)`) є лише в `test/support/app.ts` і в прод не потрапляє.

**TRUST_PROXY.** Регулярний вираз `^[0-5]$`, default `0`, `true`/списки не приймаються. Express отримує число: `compileTrust(n)` довіряє лише `n` хопам, при `0` `X-Forwarded-For` ігнорується (e2e AC-T6: підроблений XFF не дає нового лічильника). Ризик неправильного значення за проксі задокументовано (R5).

**Інформаційні витоки.** Refresh завжди відповідає 401 `Invalid refresh token` (missing/garbage/unknown/used/revoked/expired не розрізняються). Login 429 повертається до хешування, текст `Too many requests, try again later`. Помилки йдуть через `AllExceptionsFilter`, без стеків. 429 на email-ліміт не розкриває існування акаунта, бо лічильник однаковий для будь-якого email (з окремим каналом активності — див. #3).

**Залежності.** `@nestjs/throttler` 6.8.0 (exact pin) — перший-партійний пакет; `pnpm audit --prod` — 0 вразливостей.

## Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm test` | ✅ 14 файлів, 246 тестів |
| `pnpm audit --prod` | ✅ No known vulnerabilities found |
| PoC `tsx` (scratch): `emailTracker` + `LoginBody` на padded email | ❌ відтворює #1 |
| Читання `@nestjs/throttler` 6.8.0 (`throttler.guard.js`, `throttler.service.js`, `ip.js`) | ✅ поведінка описана вище |
| `pnpm test:e2e`, запуск сервера | ⏭ not run — за інструкцією (QA паралельно використовує `crm_test` і порт 3100) |

## Вердикт: CHANGES-REQUESTED

Блокерів немає. Причина вердикту — **#1 (major)**: обхід per-email ліміту одним рядком вводу знову відкриває знахідку #1
CRM-005, яку цей тікет мав закрити. Виправлення невелике (нормалізувати до перевірки довжини та/або `.max()` на сирий
email у схемі) + тест. #2 і #3 — бажано в цьому PR (#3 — одна опція; #2 — формулювання R3/ADR + follow-up тікет), #4–#5 — за бажанням.
Після виправлення #1 достатньо точкового re-review `auth-rate-limit.ts`/`auth.schemas.ts` і нових тестів.
