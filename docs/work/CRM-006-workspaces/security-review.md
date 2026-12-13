# CRM-006 — Security review

Рев'юер: `@security-reviewer`, 2026-12-13. PR #8, гілка `feature/CRM-006-workspaces`, diff `origin/main...HEAD`.
Вхід: ADR 0004, `spec.md`, `design.md`, `log.md`, код `apps/api/src/workspaces/**`, `common/{advisory-locks,uuid,code-points}.ts`, `setup-app.ts`, `env.schema.ts`, тести `test/support/{tenancy,workspace-routes}.ts`, `test/workspace*.e2e-spec.ts`, `test/integration/workspace-limit.int-spec.ts`.

## Що перевірено і результат

| Зона | Результат |
| --- | --- |
| Tenant isolation у сервісі | ✅ `get`/`rename` — лише `id = ctx.workspaceId` (рядок самого тенанта, перевірений guard-ом); `list` і підрахунок ліміту — за `userId` з `@CurrentAuth()` (пояснені винятки зі скіла). `workspaceId` ніде не береться з body/query/header |
| IDOR | ✅ Селектор у шляху — лише селектор: guard шукає `memberships` за `(workspaceId, auth.userId)` (унікальний ключ). Чужий/неіснуючий/невалідний/колишній → однаковий 404 `Workspace not found` |
| Обхід guard-а | ✅ Глобальний `AccessTokenGuard` (APP_GUARD) гарантовано йде перед controller-level guard. `@Public()` на воркспейс-маршруті → `request.auth` порожній → guard кидає 401 (fail closed). Параметр з іншим ім'ям (`:wsId`) → `params.workspaceId` undefined → 404 на все (fail closed). `@CurrentWorkspace()` без guard-а → 500 без витоку. Невідома роль/мінімум у `hasRole` → відмова |
| Тест-сторож | ✅ Самоперевірка з навмисно незахищеним `probe`-контролером справді дає `-> 200` у звіті; перевіряються два актори (outsider і owner іншого воркспейсу), не-GET із тілом `{}` (guard іде до pipe, тож 400 не маскує). Обмеження — див. #2 |
| Порядок 401 → 404 → 403 → 400 | ✅ Guard-и Nest до pipes; не-член з невалідним тілом отримує 404, не 400; член з роллю `member` — 403 до валідації |
| Enumeration / таймінг | ✅ Неіснуючий і чужий воркспейс — один і той самий індексний пошук по `(workspace_id, user_id)`, однакова відповідь і заголовки. Невалідний UUID відповідає без запиту в БД — це розрізняє лише синтаксис, який і так публічний. 403 бачить лише член воркспейсу |
| Роль | ✅ Роль лише з БД (`membership.role`), не з JWT і не з body; відповідь `role` — з `ctx.role` |
| Mass assignment | ✅ `z.object` відкидає `id/workspaceId/role/userId/ownerId/createdAt`; e2e AC2.8, AC4.9/4.10, T6 це покривають; owner-членство в CTE захардкоджено (`'owner'`, `userId` з auth) |
| Raw SQL | ✅ Лише tagged-template `$executeRaw`/`$queryRaw` — усі значення (`userId`, `name`, `limit`, namespace) йдуть bind-параметрами; `$queryRawUnsafe`/конкатенації немає. `SELECT ${name}` — параметр, `'; DROP TABLE ...` зберігається як текст (AC2.6) |
| Advisory lock | ✅ `pg_advisory_xact_lock(int4 6006, hashtext(userId))`. Колізія `hashtext` між різними користувачами лише серіалізує їхні create (продуктивність, не безпека); користувач не обирає свій UUID. Двоключова форма не перетинається з однобайтовою bigint-формою; інших advisory lock-ів у коді немає. xact-lock знімається на commit/rollback, `idle_in_transaction_session_timeout` страхує від «завислого» лока |
| Гонка ліміту | ✅ Два оператори в batch-транзакції, явний READ COMMITTED: снапшот CTE береться після отримання лока, тобто після commit попередника. CTE атомарний (workspace + membership разом або нічого). Є інтеграційний тест AC2.10/2.15. Register створює owner-воркспейс без лока, але це новий користувач (0 воркспейсів) — гонки немає |
| DoS | ✅ Ліміт 20 owned (env 1..1000), назва ≤100 code points, тіло ≤100 KB, `statement_timeout`. Rate limiting на `POST /workspaces`/`PATCH` немає — див. #4 |
| Назва (unicode/керуючі) | ✅ Cc (включно з `\u0000`, що впав би в PG як 500) → 400. Cf/bidi дозволені — див. #3. XSS — див. #1 |
| Кешування | ✅ `Cache-Control: no-store` глобальним middleware одразу після helmet — на 200/4xx/5xx однаково |
| Логування / відповіді | ✅ Нових логів немає; `AllExceptionsFilter` віддає generic 500; Prisma `errorFormat: 'minimal'`. Повідомлення 409 розкриває лише значення ліміту (не секрет) |
| CSRF | ✅ `enableCsrfProtection` покриває POST/PATCH (задокументовано 403 у Swagger) |
| `pnpm audit --prod` | ✅ No known vulnerabilities found |
| `pnpm test` (unit) | ✅ 20 файлів, 345 тестів |

## Знахідки

| # | Серйозність | Файл:рядок | Проблема | Сценарій атаки | Рекомендація |
| --- | --- | --- | --- | --- | --- |
| 1 | minor (на майбутнє) | `apps/api/src/workspaces/workspaces.schemas.ts:7-12`, spec AC2.6/BR1 | Назва зберігається й віддається дослівно (`<script>alert(1)</script>`, `=HYPERLINK(...)`). Для JSON API зараз безпечно, але назва потрапляє і в `GET /v1/workspaces`, і в `me.workspaces` (auth) — тобто в кожну майбутню сесію клієнта | Член воркспейсу (admin) перейменовує спільний воркспейс на HTML/JS-пейлоад; майбутній фронтенд (`apps/web`) або експорт CSV рендерить назву без екранування → stored XSS / formula injection у браузері іншого члена | Зафіксувати в ADR/README контракт «усі текстові поля — неекранований plain text, клієнт зобов'язаний екранувати; заборонено `innerHTML`/`v-html`/`dangerouslySetInnerHTML`»; при появі CSV-експорту — екранувати префікси `= + - @`. Санітизацію на сервері не вводити (spec свідомо «дослівно») |
| 2 | minor | `apps/api/test/support/workspace-routes.ts:26`, `findOffConventionRoutes` | Сторож бачить лише шляхи, що містять буквально `{workspaceId}` і присутні в OpenAPI. Не ловить: (а) контролер `workspaces/:wsId/...` чи `workspaces/:id/...` без guard-а; (б) метод з `@ApiExcludeEndpoint()` / контролер з `@ApiExcludeController()` | Розробник CRM-007+ пише `@Controller('workspaces/:wsId/contacts')` без `@WorkspaceScoped()` і бере `wsId` через `@Param` прямо в сервіс → IDOR на всі контакти чужих воркспейсів, сторож зелений | Додати в сторож перевірку: будь-який шлях, що починається з `/v1/workspaces/{`, має мати параметр саме `{workspaceId}`; плюс перелічувати маршрути не лише зі Swagger, а з роутера Nest (`DiscoveryService`/`app.getHttpAdapter().getInstance()._router`), щоб `@ApiExclude*` не ховали маршрут. Мінімум — правило в чеклісті code-review (у design уже згадано) |
| 3 | minor | `apps/api/src/workspaces/workspaces.schemas.ts:12` | Блокуються лише Cc; Cf (U+202E RLO, U+200B/U+200D zero-width, U+2066–2069 isolates) і U+2028/2029 усередині назви дозволені | Spoofing у майбутніх запрошеннях/перемикачі воркспейсів: `"Acme‮gnp.exe"` або `"Acme​"` виглядає як легітимний воркспейс «Acme»; реального обходу авторизації немає, бо назва не ідентифікатор | Розглянути заборону bidi-override/isolate (U+202A–202E, U+2066–2069) і, можливо, `\p{Zl}\p{Zp}`; або нормалізацію NFC. Рішення BA/архітектора, не блокер |
| 4 | minor | `apps/api/src/workspaces/workspaces.controller.ts:38`, `workspace.controller.ts:34` | Немає throttling на `POST /workspaces` і `PATCH /workspaces/:id` (throttler зараз лише на auth) | Автентифікований користувач у циклі перейменовує воркспейс (кожен PATCH — UPDATE + рядок WAL) або б'є 409 на create (кожен — транзакція з локом). Обсяг даних обмежений (20 owned, 100 символів), тож це лише навантаження, не зростання БД; масове створення через нові акаунти впирається в rate limit register | Глобальний `ThrottlerGuard` з помірним лімітом на мутації (окремий тікет, разом із CRM-007+), або хоча б per-user ліміт на `POST /workspaces` |
| 5 | minor (на майбутнє) | `apps/api/src/workspaces/workspaces.service.ts:45-69`, `common/advisory-locks.ts:5` | Ліміт `MAX_OWNED_WORKSPACES` захищений локом лише в `create`. Будь-який інший шлях, що видає роль `owner` (передача власності, запрошення з роллю owner, зміна ролі), обійде і лок, і ліміт | Майбутній `PATCH /members/:id {role:'owner'}` паралельно до create або послідовно → користувач володіє >20 воркспейсами | Зафіксувати в design/скілі: кожна операція, що робить користувача `owner`, бере той самий `pg_advisory_xact_lock(ADVISORY_LOCK_NS.ownedWorkspaces, hashtext(userId))` у тій самій транзакції і перевіряє ліміт |
| 6 | nit | `apps/api/src/workspaces/workspace-membership.guard.ts:40-43` | `getAllAndOverride([handler, class])` дозволяє методу **знизити** роль, задану на класі (`@MinRole('admin')` на класі + `@MinRole('member')` на методі = member) | Розробник ставить `@MinRole('admin')` на контролер і випадково `@MinRole('member')` на мутацію → member отримує доступ до admin-дії | Задокументувати в скілі `tenant-isolation`, що метод перевизначає клас; або брати максимум із handler/class. Зараз `@MinRole` на класі ніде не використовується |
| 7 | nit | `apps/api/src/workspaces/workspaces.schemas.ts:7-9` | Немає дешевої межі довжини до `trim()`/`Array.from` (на відміну від auth-схем із `.max(512)`) | 100 KB тіла → trim + `Array.from` + регекс на 100 KB — лінійно й дешево, практичного DoS немає | Для одноманітності з auth: `z.string().max(400)` перед `.trim()` |

## Не запускалось
- `pnpm test:e2e`, `workspace-limit.int-spec.ts` і сервер — за вказівкою оркестратора (QA паралельно використовує `crm_test` і :3100). Висновки щодо гонки ліміту — з аналізу коду (READ COMMITTED + xact lock + окремий оператор CTE) і наявності інтеграційного тесту; результати backend-developer: e2e 251/251 зелені.

## Вердикт: APPROVED

Blocker/major знахідок немає: ізоляція тенантів, guard (404/403, fail closed), роль з БД, захист від mass assignment, параметризований raw SQL і серіалізація ліміту реалізовані коректно. Знахідки #1–#5 (minor) рекомендовано винести в backlog / врахувати в CRM-007 (особливо #2 і #5 — вони стосуються наступних ресурсів), #6–#7 — nit.

---

## Re-review — 2026-12-13 20:30 (fix-коміт 697f18d, diff `d4537e9..HEAD`)

| # | Статус | Перевірка |
| --- | --- | --- |
| 1 | ✅ закрито | README §Workspaces і скіл `api-contract`: «text fields are plain text», клієнт екранує (без `innerHTML`/`v-html`/`dangerouslySetInnerHTML`), CSV — екранування `= + - @` |
| 2 | ✅ закрито | Сторож перелічує маршрути з роутера Express (не зі Swagger); `findOffConventionRoutes` ловить `:id`/`:wsId`/літеральні сегменти під `/v1/workspaces/` і `:workspaceId` поза префіксом; `findRoutesHiddenFromOpenApi` ловить `@ApiExclude*`. Самоперевірка на трьох зламаних контролерах (без guard-а → `-> 200`, `:wsId`, `@ApiExcludeController`) проходить. Fail closed, якщо роутер не знайдено |
| 3 | ✅ закрито | Відкидаються U+200B–200D, U+2060, U+FEFF (всередині), U+202A–202E, U+2066–2069; unit-тести на кожен клас |
| 4 | ✅ у backlog | CRM-035 (rate limit на запис) |
| 5 | ✅ у backlog | Нотатки в CRM-032 (зміна ролі на owner) і CRM-034 (передача ownership) — той самий advisory lock ліміту |
| 6 | ✅ закрито | `strictestMinRole` через `reflector.getAll([handler, class])`: метод не знижує вимогу класу; невідоме значення перемагає → `hasRole` fail closed; unit-тести |
| 7 | ✅ закрито | `.max(400)` до `trim()` (100 code points ≤ 400 UTF-16), тест на межу |

Залишкові nit (не блокують, на розсуд):
- N1 `workspaces.schemas.ts`: не входять LRM/RLM (U+200E/200F), ALM (U+061C), soft hyphen (U+00AD), tag-символи (U+E0000–E007F). Повністю закрити можна через `/\p{Cf}/u` (з перевіркою, що емодзі з ZWJ-послідовностями, якщо їх треба дозволити, не ламаються — U+200D уже заборонено, тож емодзі-родини `👨‍👩‍👧` зараз дають 400; варто знати, це UX-наслідок #3).
- N2 `test/support/workspace-routes.ts`: правило конвенції прив'язане до `/v1/workspaces`; майбутній `/v2/workspaces/:wsId/...` без guard-а не буде помічений (`:workspaceId` у будь-якій версії — ловиться). Узагальнити префікс до `/v\d+/workspaces/` при появі v2.

Перевірки re-review: `pnpm test` ✅ 20 файлів / 364 тести; `pnpm test:e2e` ✅ 19 файлів / 256 тестів (включно зі сторожем і int-тестом ліміту); `pnpm audit --prod` ✅ No known vulnerabilities found.

### Вердикт re-review: APPROVED
