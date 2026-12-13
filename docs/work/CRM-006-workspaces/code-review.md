# CRM-006 — Code review

- **Рев'юер:** @code-reviewer, 2026-12-13
- **PR:** #8, гілка `feature/CRM-006-workspaces` (head `6e5ba4c`), diff `origin/main...HEAD`: 44 файли, +2967/−42
- **Вхід:** ADR 0004, `spec.md`, `design.md`, `log.md` (5 відхилень), скіли `code-review-checklist`, `tenant-isolation`, `handoff`
- **Перевірки (запускав сам):** `pnpm build` ✅, `pnpm typecheck` ✅, `pnpm lint` ✅ (exit 0), `pnpm test` ✅ 20 файлів / 345 тестів.
  `pnpm test:e2e` — ⏭ не запускав (за інструкцією: QA паралельно використовує `crm_test` і :3100); за log.md у розробника 251/251.

## Вердикт: **APPROVED** (approve)

Blocker-ів і major-ів немає. Реалізація точно відповідає design.md §1–§8 і ADR 0004, шари чисті, raw SQL ліміту
мінімальний і задокументований, гонку закрито детерміновано. Шаблон для CRM-007 (guard + декоратори + фікстура + T1–T10 +
сторож) придатний до копіювання. Мінори нижче бажано закрити **до старту CRM-007** (M1, M3 — вони про шаблон), решту — за
нагоди.

## Що добре

- **Guard** (`workspace-membership.guard.ts`) — рівно псевдокод design §4.1: fail-closed 401 без `req.auth`, перевірка форми
  UUID до БД (P2007 → 500 неможливий), канонізація в нижній регістр, одна вибірка через unique-індекс, порядок 404 → 403
  всередині одного guard-а. `hasRole` через `Object.hasOwn` — `__proto__`/`toString` не проходять, є тест.
- **`@CurrentWorkspace()` без guard-а → 500**, а не тихий `undefined`: друга лінія оборони поруч зі сторожем. Гарне рішення.
- **`@WorkspaceScoped()`** збирає guard + Swagger-опис селектора в одному місці — CRM-007 не зможе «забути половину».
- **Ліміт** (`workspaces.service.ts:45-69`): batch із двох операторів, явний `ReadCommitted` з коментарем «чому», CTE
  workspace+membership атомарний, параметри `${}` (не інтерполяція). Коментар-JSDoc пояснює spike S1 — наступний
  розробник не «спростить» це в один оператор. Реєстр `ADVISORY_LOCK_NS` — правильна дрібниця на майбутнє.
- **Детермінізм гонки:** тести AC2.15 (int 5 і 10 паралельних, e2e 5 × POST) перевіряють точну кількість (2 успіхи,
  решта 409, рівно 20) — це інваріант, а не таймінг, бо advisory lock серіалізує create-и одного користувача. Флейків не бачу.
- **Сторож** перебирає OpenAPI, ходить і як `outsider`→B, і як `ownerB`→A, має перевірку на «порожній» перелік і
  **самоперевірку** на навмисно незахищеному контролері (`-> 200`). Саме те, що треба для deny-by-default.
- **Фікстура** `tenancy.ts`: унікальні email на виклик, `cleanup()` лише своїх рядків, `workspaceRequest` URL-кодує
  селектор, `expectWorkspaceNotFound` повертає тіло без `path/timestamp` для порівнянь «однаковий 404».
- **T1/T10** порівнюють і тіла, і заголовки (без `date/etag/content-length`) для чужого/неіснуючого/колишнього/невалідного —
  сильна перевірка AC3.5.
- **T8** генерує всі класи поганих токенів (tampered, expired, чужий секрет, refresh-секрет) × 4 маршрути + «БД без змін».
- **Перенос `codePoints`** в `common/` чистий: експорт з `auth.schemas.ts` прибрано, усі імпорти (`auth.schemas.ts`,
  `workspaces.schemas.ts`, spec) — з `../common/code-points.js`, інших споживачів немає, typecheck зелений.
- **Env:** `MAX_OWNED_WORKSPACES` у `env.schema.ts` + `.env.example` + spec (дефолт, межі, `' 5'`, `''`, `1.5`); читається
  на кожен виклик — AC2.12 тестується окремим app з `MAX_OWNED_WORKSPACES=3`.
- **Конвенції:** ESM `.js` всюди, `vi.fn()`, без `.only/.skip/console.log/TODO/__dirname`, нових залежностей немає.
- **Swagger:** обидва шляхи, `workspaceId` `format: uuid`, cookie-схема, 403 для PATCH описано і як роль, і як CSRF.

## Оцінка 5 відхилень із log.md

| # | Відхилення | Оцінка |
| --- | --- | --- |
| 1 | `/v1/workspaces` прибрано з AC1.24 у `app.e2e-spec.ts` | ✅ Правильно: маршрут тепер існує, тест інакше був би хибним. |
| 2 | Не-JSON тіло → 400 без слова `name` (повідомлення body-parser) | ✅ Прийнятно: так само, як register (CRM-005 AC1.13), формат помилки єдиний. QA читає AC2.4 як «400 у єдиному форматі». |
| 3 | Оновлено скіл `nestjs-module` поза §7.3 | ✅ Доречно (інакше скіл суперечив би ADR 0004), але сам шаблон має розбіжність — див. **M3**. |
| 4 | Явний `createdAt` членств у фікстурі (now + 60 с, крок 1 с) | ✅ Прибирає залежність від роздільності годинника, порядок детермінований. Побічний ефект для майбутніх тестів — див. **M2**. |
| 5 | `pnpm build` перебудовує `dist`, `prisma generate` | ✅ Штатна поведінка, у diff нічого згенерованого не потрапило. |

## Знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| M1 | minor | `apps/api/test/support/workspace-routes.ts:22-30`, `:33-37` | Сторож і перевірка конвенції бачать лише шляхи, що містять `{workspaceId}`. Контролер `@Controller('workspaces/:id/contacts')` або `':wsId'` **без** `@WorkspaceScoped()` повз нього проходить: `listWorkspaceRoutes` його пропустить, `findOffConventionRoutes` теж (там немає `{workspaceId}`). Поки розробник бере воркспейс з `@CurrentWorkspace()` (500 без guard-а), витоку немає — але сторож задуманий саме як страховка від помилок, і найімовірніша помилка (інша назва параметра) — поза його полем зору. | Перевіряти конвенцію по **всіх** шляхах під `/v1/workspaces/`: будь-який шлях, що починається з `/v1/workspaces/`, мусить починатися з `/v1/workspaces/{workspaceId}` (і, опційно, жоден інший шлях не містить `{workspaceId}`). Додати приклад `'/v1/workspaces/{id}/contacts'` у self-check. Один рядок у скілі `tenant-isolation` («параметр називається саме `:workspaceId`»). Бажано до CRM-007. |
| M2 | minor | `apps/api/test/support/tenancy.ts:58-69` | `createdAt` грантів = `Date.now() + 60 s` — у майбутньому. Будь-яке членство, створене після фікстури через API (наприклад, `POST /v1/workspaces` від `multi` у CRM-032-тестах), матиме `createdAt` **раніше** за A/B і стане в списку перед ними, хоча створене пізніше. Детермінізм зараз є, але пастка для тих, хто копіює фікстуру. | Або зафіксувати це в JSDoc фікстури («гранти мають createdAt у майбутньому; нові членства в тестах сортуються перед ними»), або анкерити від `createdAt` персонального членства (`personal.createdAt + 1 s + i`) і перевіряти порядок явно. |
| M3 | minor | `.claude/skills/nestjs-module/SKILL.md:21-27`, `:44` | Шаблон контролера суперечить сусідньому правилу: `IdParam = z.string().uuid()` через `@Param('id', { schema })` дає **400** на невалідний id, а скіл `tenant-isolation` п. 5 і ADR 0004 вимагають **404**. Також в імпортах шаблону немає `WorkspaceScoped`, `MinRole`, `CurrentWorkspace`, `WorkspaceContext` — CRM-007 скопіює некомпільований приклад. | Замінити `IdParam` на коментар/плейсхолдер «param-pipe UUID-або-404 (CRM-007)», або прямо позначити `// TODO(CRM-007): 404-on-malformed pipe`; додати 4 імпорти з `../workspaces/*.js`. |
| M4 | minor | `apps/api/test/workspaces-isolation.e2e-spec.ts:52-59`, `:136` | Файл-еталон («CRM-007+ copies this file's structure») сам будує URL воркспейсу вручну (`` `/v1/workspaces/${workspaceId}` ``), хоча `tenancy.ts:8-10` і скіл кажуть, що форму селектора знає лише `workspaceRequest`. Копіювальник перенесе ручні URL у тести ресурсу. | Для воркспейс-маршрутів у `routes()` використати `workspaceRequest(server, null, …)` + `.set('Cookie', cookie)`; рядок 136 — так само (`workspaceRequest(server, null, 'patch', id).set('Cookie', …)`). |
| N1 | nit | `apps/api/test/workspaces-isolation.e2e-spec.ts:63` | Коментар «ownerA's membership… is deleted», а код створює і видаляє членство `outsider`. | Виправити коментар. |
| N2 | nit | `apps/api/test/workspaces-isolation.e2e-spec.ts:78` | `former` видаляється лише при успіху; при падінні тесту рядок лишається (не критично — `resetDatabase` на старті набору). | `try/finally`, як у T7/T9. |
| N3 | nit | `apps/api/test/workspaces-isolation.e2e-spec.ts:219` | T9 будує цілу другу фікстуру (6 × argon2) заради одного актора. | `register()` одного користувача + його персональний воркспейс; або коментар, що це навмисно (свіжа сесія). |
| N4 | nit | `apps/api/test/support/tenancy.ts:116-119` | `snapshotWorkspace` специфічний для таблиці `workspaces`; скіл перелічує його як загальний хелпер, а T2/T3/T7 ресурсу потребують знімка свого рядка. | У CRM-007 додати узагальнений `snapshotRow(delegate, id)` або рядок у скілі «для ресурсу — свій знімок за тим самим принципом». |
| N5 | nit | `apps/api/src/workspaces/workspace-context.ts:3`, `workspaces.schemas.ts:24` | `WorkspaceRole` і `z.enum([...])` дублюють Prisma-enum `MembershipRole`; при додаванні ролі легко розсинхронізувати (компілятор зловить лише частину). | `export type WorkspaceRole = MembershipRole` (або `satisfies`-перевірка), `z.enum` будувати з `ROLE_RANK`-ключів. |
| N6 | nit | `apps/api/src/workspaces/workspaces.service.ts:51` | `$queryRaw<{ id; name; createdAt: Date }[]>` — неперевірений каст; читабельність SQL добра, але тип тримається лише на int-тесті. | Прийнятно як є (R4 покрито `limit.int`); за бажання — винести тип рядка в `type InsertedWorkspaceRow` поруч із SQL. |
| N7 | nit | `apps/api/src/workspaces/workspace-membership.guard.spec.ts:74` | `setup()` викликано двічі в одному виразі (guard з одного, ctx з іншого) — працює випадково. | `const s = setup({ role: 'member' }); await expect(s.guard.canActivate(s.ctx))…`. |
| N8 | nit | `apps/api/src/auth/auth.schemas.ts:3-4` | Після переносу `codePoints` лишився подвійний порожній рядок. | Прибрати. |

## Відповідність дизайну й AC (коротко)

- Контракт (§2.1–2.3): шляхи, статуси, тексти помилок, конверт `{ items }`, 4 ключі відповіді, Zod BR1 — збігаються.
- Файлова структура (§1) — збігається 1:1; `WorkspaceMembershipGuard` у providers модуля з поясненням, чому експорт не потрібен.
- AC → тест: мапінг design §6 покрито (`workspaces.e2e`, `workspaces-isolation.e2e`, `workspace-routes.e2e`,
  `workspace-limit.int`, unit). T3/T5 для воркспейсу не застосовні — це прямо сказано в шапці файлу-еталона.
- AC5.6 (grep-аудит): у `workspaces.service.ts` лише пояснені винятки (`memberships` за `userId`; `workspaces` за
  `id = ctx.workspaceId`), скіл їх фіксує.
- Скоуп не розширено «тихо»; оновлення скілів `tenant-isolation`, `api-contract`, `prisma-migration` узгоджені з кодом і
  ADR 0004 (крім M1-уточнення і M3 у `nestjs-module`).

## Для CRM-007 (не блокує цей PR)

1. Param-pipe «UUID або 404» для id ресурсу (ADR 0004, Consequences) — тепер відсутній, і M3 це підсвічує.
2. Друга вісь 404 (`<Resource> not found` при власному `workspaceId`) у шаблоні показана лише текстом — у першому
   ресурсі варто зробити хелпер `expectResourceNotFound(res, 'Contact')` у `tenancy.ts`.
3. Узагальнений снапшот рядка (N4).

---

## Re-review — 2026-12-13 (diff `d4537e9..697f18d`)

**Перевірки (запускав сам):** `pnpm build` ✅, `pnpm typecheck` ✅, `pnpm lint` ✅, `pnpm test` ✅ 20 файлів / 364 тести.
`pnpm test:e2e` — ⏭ не запускав (його ганяє security-reviewer); за log.md у розробника 256/256.

### Статус попередніх знахідок

| # | Статус | Коментар |
| --- | --- | --- |
| M1 | ✅ закрито, з запасом | Сторож тепер читає маршрути з роутера Express, а не з OpenAPI. Тому бачить і `:wsId`/`:id`, і `@ApiExclude*`. Конвенція перевіряє всі шляхи під `/v1/workspaces/`, `findRoutesHiddenFromOpenApi` — перехресна перевірка. Self-check на трьох навмисно зламаних контролерах і unit-таблиця для `findOffConventionRoutes`. Якщо `router.stack` не знайдено, кидається явна помилка, тож мовчки «порожнім» сторож не стане. Добре. |
| M2 | ✅ закрито | Гранти в минулому (now − 1 год). Персональне членство `multi` поставлено на перший слот, тож порядок personal, A, B детермінований, а нові членства в тестах сортуються після A і B. |
| M3 | ✅ закрито | Імпорти додано, `z.uuid()`-параметр замінено на `UuidOr404Pipe` з позначкою «CRM-007». |
| M4 | ✅ закрито | Еталон будує URL лише через `workspaceRequest`. |
| N1, N2, N7, N8 | ✅ закрито | |
| N3–N6 | ⏭ лишено | Прийнятно, усі nit. N4 (узагальнений снапшот) — природно зробити в CRM-007. |

Security-зміни теж добрі. `strictestMinRole` (метод не знижує вимогу класу; невідоме значення виграє → fail closed) має unit-тести для функції й guard-а. `.max(400)` до `trim` закриває роботу на мегабайтних рядках. Контракт «plain text» записано в `api-contract` і README.

### Нові знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| R1 | minor | `apps/api/src/workspaces/workspaces.schemas.ts:18-20` | Діапазон `​-‍` відкидає **ZWJ (U+200D)** і **ZWNJ (U+200C)**. Через це 400 отримують легітимні назви. Перевірено: `'👩‍💻'` і перське `'می‌خواهم'` (ZWNJ обов'язковий в орфографії) → `true`. Сюди ж потрапляють усі ZWJ-емодзі (👨‍👩‍👧, 🏳️‍🌈). Це суперечить BR1 spec («емодзі дозволені», «решта Unicode дозволена»), а spec не оновлено. Водночас список bidi неповний: `U+200E/U+200F` (LRM/RLM) і `U+061C` (ALM) проходять. | Не блокує. Варіанти: (а) прибрати `‌‍` з заборони і додати `‎‏؜`; (б) лишити як є, але оновити BR1 у spec і README. Рішення — за BA/security; найдешевше зробити (а) окремим S-тікетом. |
| R2 | nit | `apps/api/src/workspaces/workspaces.schemas.ts:7` | Коментар «100 code points are at most 400 UTF-16 units»: насправді ≤ 200 (кожен code point ≤ 2 одиниці). Межа 400 залишає запас на пробіли по краях, і це нормально; неточна лише арифметика в коментарі. | «≤ 200 units, plus room for edge whitespace». |
| R3 | nit | `apps/api/test/support/tenancy.ts:62-65` | Персональне членство `multi` шукається за літералом назви `'Personal workspace'`. Якщо зміниться дефолтна назва в register, `updateMany` тихо оновить 0 рядків, і впаде лише тест порядку. | Брати id персонального воркспейсу через `findFirstOrThrow` до грантів (як у `personal()`), або перевіряти `count === 1`. |
| R4 | nit | `.claude/skills/nestjs-module/SKILL.md:29` | `UuidOr404Pipe` імпортується з `./uuid-or-404.pipe.js` (папка фічі). Pipe спільний для всіх ресурсів, тож його місце — у `common/`. | `../common/uuid-or-404.pipe.js`. |

### Вердикт re-review: **APPROVED**

Усі minor M1–M4 закрито якісно. Сторож став суттєво сильнішим, ніж я просив. Blocker-ів і major-ів немає. R1 — продуктове правило, яке розійшлося зі spec, і злиття воно не блокує. Рекомендую завести його окремим тікетом.
