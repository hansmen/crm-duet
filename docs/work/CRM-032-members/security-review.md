# CRM-032 — Security review (PR #9, members)

- Рев'юер: [@security-reviewer], 2026-12-13
- Обсяг: `git diff origin/main...HEAD` гілки `feature/CRM-032-members` — `members.{controller,service,schemas}.ts`, `member-rules.ts`, `common/{advisory-locks,pagination,uuid-or-not-found.pipe}.ts`, `workspaces.service.ts` (хелпер lock-а), тести (unit/int/e2e), ADR 0005, design.md.
- Вхід: design.md (§4.1–4.6, спайки S1–S5), log.md, ADR 0004/0005, security review CRM-006 (#5).

## Перевірки

| Команда | Результат |
| --- | --- |
| `pnpm test` (unit) | ✅ 448/448, 24 файли |
| `pnpm audit --prod` | ✅ No known vulnerabilities found |
| `pnpm test:e2e` / int-spec | ⏭ не запускав (за інструкцією: QA паралельно використовує `crm_test` і :3100); у log.md backend-developer — ✅ 389 |
| Ручний аналіз SQL/TS-матриці, lock-ів, pipe, guard | ✅ (див. нижче) |

## Що перевірено (без знахідок)

**Ескалація привілеїв.**
- `PATCH` — подвійний бар'єр: `@MinRole('owner')` у guard-і (роль із БД на кожен запит) і `c.role = 'owner'` в CTE під lock-ом (`members.service.ts:75`). admin → owner, member → admin, self-promotion неможливі: guard дає 403 до pipe/body.
- `PATCH .../members/me` — аліас резолвиться в `callerId` з `@CurrentAuth()` (JWT `sub`), лише для owner; єдиний ефект — самопониження, яке під lock-ом блокується, якщо owner останній (409). Підвищити себе owner не може (вже owner → no-op 200).
- `DELETE` (member+): правило `self OR caller=owner OR (caller=admin AND target=member)` (`members.service.ts:105`). Admin не може видалити/понизити owner-а чи іншого admin-а (403), member — нікого, крім себе. Регістр `me`/`ME`: аліас case-sensitive, `ME` → 404 `Member not found` (тест AC2.10).
- Owner-и рівні між собою (можуть понижувати/видаляти один одного) — свідоме рішення design §4.2/Q3; захист від «0 owner-ів» — інваріант, не ієрархія. Прийнятно, доки немає передачі ownership (CRM-034).

**Матриця SQL vs TS.** Звірив умови CTE з `member-rules.ts` (`canRemove`, `decideRemove`, `decideUpdate`): збігаються для всіх гілок (caller null → 404 Workspace; target null → 404 Member; не-owner на PATCH → 403; останній owner → 409; ліміт owned → 409). Розбіжність безпечна за побудовою: рішення «змінювати чи ні» приймає лише SQL, TS тільки пояснює `changed = 0`, а непояснений випадок → `Error` → generic 500 (`AllExceptionsFilter` не віддає message). Тобто drift може дати лише неправильний код відповіді, але не несанкціоновану зміну. Матриця покрита int-тестом.

**TOCTOU.** Guard читає роль до lock-а, але CTE повторно читає caller-а і ціль **після** `pg_advisory_xact_lock` (окремий statement батчу, ReadCommitted → новий снапшот). Пониження/видалення викликача між guard-ом і операцією → 403/404 (int AC4.5). 

**Гонки інваріанту ≥ 1 owner.** Усі мутації членств W серіалізуються `workspaceMembersLock(W)`; `owners` рахується під lock-ом. Спайк S1 показав, що без lock-а умовний DELETE дає 0 owner-ів — lock обов'язковий і присутній в обох мутаціях. Int-тести AC2.11/AC4.4 (x REPEAT).

**Ліміт owned при підвищенні.** Закрито CRM-006 security review #5: при `role = 'owner'` береться `ownedWorkspacesLock(target)` (`members.service.ts:65`) — той самий ключ, що в `create`; `u.n < limit` під обома lock-ами. Порядок lock-ів єдиний (members → owned, ≤ 1 ключ кожного простору) → deadlock неможливий; `create` бере лише owned. Інших шляхів видачі `owner` у коді немає. Ключ `hashtext(id::uuid::text)` — регістр uuid не дає іншого ключа.

**IDOR / ізоляція.** `workspaceId` лише з `@CurrentWorkspace()`; `callerId` — з JWT; `targetId` зі шляху, але кожен CTE за ним обмежений `workspace_id = ws` (виняток `owned` — рівень користувача, як у `create`, і його значення не потрапляє у відповідь для не-члена: `targetRole === null` → 404 раніше). userId з іншого воркспейсу → 404 `Member not found`. Body/query `workspaceId`/`userId`/`role` у query відкидаються `z.object` (T6).

**Enumeration.** Невалідний / неіснуючий / чужий `:userId` → однаковий 404 `Member not found` (pipe і сервіс, один текст). Для не-члена W guard відповідає 404 до pipe. Різниця 403 vs 404 для admin/member на DELETE існує лише щодо співчленів, яких вони й так бачать у списку — нового знання не дає. Таймінг: для невідомого uuid виконується той самий CTE (lock + індексні lookup-и) — відмінність мізерна, а uuid v4 не перебирається.

**PII (email у списку).** Рішення design §4.5 (email бачать усі члени W) приймаю: видимість обмежена співчленами того ж W, відповідь мінімальна (`userId`, `email`, `role`, `joinedAt` — без `passwordHash`, id членства, сесій; AC1.4), не-член → 404. Оракула існування акаунтів немає, бо додавання за email відсутнє (CRM-033). Див. nit #4 щодо CRM-033.

**Raw SQL.** Лише tagged-template `$queryRaw`/`$executeRaw` з параметрами (`${ws}::uuid`, `${role}::membership_role`, `${limit}::int`); `*Unsafe` у `src/` немає. `role` додатково з Zod enum.

**Пагінація / DoS.** `limit` 1..100, `offset` 0..1 000 000, `z.coerce.number().int()` (порожнє, масив, `1e9`, дроби → 400). `count` і `OFFSET` обмежені одним W через індекс `(workspace_id, user_id)`; розмір W зараз мізерний. Глибокий offset при великих W — у ADR 0005 Consequences.

**Видалений член.** Кешу ролей/членств немає: guard робить `findUnique` на кожен запит → наступний запит видаленого — 404 `Workspace not found` (AC3.1). Сесії рівня користувача не відкликаються — свідомо (design §4.4), доступу до W вони не дають.

**Swagger / помилки.** Описи відповідей без внутрішніх деталей; 500 → `Internal server error`; повідомлення 409 ліміту містить лише значення конфігу.

## Знахідки

| # | Серйозність | Файл:рядок | Проблема | Сценарій атаки | Рекомендація |
| --- | --- | --- | --- | --- | --- |
| 1 | nit | `apps/api/src/workspaces/members.service.ts:65` | `ownedWorkspacesLock(target)` береться до перевірки, що `target` — член W | Owner будь-якого (власного) W шле `PATCH .../members/<uuid жертви> {role:'owner'}` у циклі → короткочасно серіалізує `create` жертви. Потрібен uuid жертви (видно лише співчленам), lock транзакційний (мс) — практичного ефекту немає | Нічого не міняти зараз; врахувати в rate limit на запис (CRM-035) |
| 2 | nit | `apps/api/src/workspaces/members.service.ts:33-45` | `list` не перевіряє викликача під lock-ом | Запит списку, що стартував до видалення члена, може повернути дані через мілісекунди після видалення | Прийнятно (read, без зміни стану); фіксувати не треба |
| 3 | nit (на майбутнє) | `prisma/schema.prisma` Membership `onDelete: Cascade` | Видалення користувача-єдиного owner-а каскадно лишить W без owner-а (design §8) | Зараз неможливо — API видалення акаунта немає | Коли з'явиться видалення акаунта — перевірка «єдиний owner» під тим самим `workspaceMembersLock` |
| 4 | nit (на майбутнє) | design §4.5–4.6 | Email співчленів + 409 ліміту («ціль уже володіє N») — допустимо лише поки членство виникає за згодою | У CRM-033, якщо запрошення додає членство без підтвердження, запрошувач отримає email і факт «володіє N воркспейсами» стороннього акаунта | У CRM-033: членство лише після прийняття запрошення; відповіді на запрошення не розкривають існування акаунта (ADR 0003) |
| 5 | nit | — (CRM-006 #4) | Немає throttling на мутаціях members | Автентифікований owner/admin генерує навантаження транзакціями з lock-ами | CRM-035 (вже в backlog) |

Blocker / major / minor — немає.

## Вердикт: APPROVED

Ескалація привілеїв (admin → owner, member → admin, self-promotion через `me`, видалення/пониження owner-а admin-ом) закрита подвійно — guard + умова CTE під lock-ом; SQL і TS-матриця узгоджені, drift fail-safe (500, без зміни). Інваріант ≥ 1 owner і ліміт owned серіалізовані advisory lock-ами в єдиному порядку; minor #5 з CRM-006 закрито. Ізоляція, enumeration, параметризація SQL і межі пагінації — коректні. `pnpm audit --prod` чистий.
