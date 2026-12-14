# CRM-032 — Code review

- **Рев'юер:** @code-reviewer, 2026-12-13
- **PR:** #9, гілка `feature/CRM-032-members`, HEAD `81f59f5`; diff `git diff origin/main...HEAD` (27 файлів, +2168/−15; з них ~1000 рядків — тести, ~500 — docs)
- **Вхід:** `design.md`, `log.md` (відхилення бекенду), ADR 0005, скіли `code-review-checklist`, `tenant-isolation`

## Вердикт: **APPROVED** (approve)

Blocker-ів і major-ів немає. 7 minor і 7 nit нижче не блокують злиття. Minor M1–M3 варто закрити до CRM-007, бо `pagination.ts` і правила членств стануть шаблоном; решту можна взяти в CRM-007/CRM-034 або закрити follow-up-ом.

## Що добре

- **Дизайн реалізовано майже дослівно.** Маршрути, коди, повідомлення помилок, Zod-схеми, порядок `@Param` перед `@Body`, batch `[lock W → (lock owned) → CTE]` на ReadCommitted без interactive-транзакцій збігаються з §2–§4. Скоуп тихо не розширено.
- **`member-rules.ts`** — зразкова ізоляція бізнес-рішення від SQL: чисті функції, у шапці пояснено, чому правила живуть у двох місцях, а гілка `drift → Error` (500, через `AllExceptionsFilter` у лог без деталей клієнту) робить розбіжність гучною, а не тихою.
- **`advisory-locks.ts`**: реєстр просторів, правило порядку lock-ів, канонічний ключ `hashtext(x::uuid::text)` в одному хелпері; `WorkspacesService.create` переведено на нього. Регістр uuid більше не може дати інший ключ. Окремий int-тест перевіряє upper-case.
- **Integration-тест** (`workspace-members.int-spec.ts`) — найсильніша частина PR. Матриця 3×3 × remove/update × self/інший (з `→ newRole`), інваріант, ліміт на межах, AC4.5 зі «застарілим» ctx, гонки. Хелпер `outcome()` перекидає будь-яку невідому помилку (зокрема drift) далі, тож матриця заодно доводить, що drift-гілка недосяжна.
- **Гонкові тести детерміновані.** Перевірки не залежать від порядку виконання: за будь-якого (послідовного чи паралельного) інтерлівінгу результат той самий (1 ok + 409/403/404, `owners = 1`, `owned = LIMIT`). Тож хибних падінь у CI не буде, а `sleep` немає. Pool `pg` має кілька з'єднань, тому операції справді перетинаються. Мутаційна перевірка розробника (без lock-а W падають 4 гонки, без lock-а owned — AC2.12) підтверджує, що тести мають силу.
- **`UuidOrNotFoundPipe`** — маленький, без стану, з точним збігом аліасів і lowercase. Unit-тест покриває `ME`/`Me`/пробіли/NUL/SQL-ін'єкцію/не-рядки, тож пайп готовий для CRM-007 без змін.
- **`@Query({ schema })` уперше** працює як треба: e2e AC1.3 перевіряє 400 на 10 варіантах (включно з `limit=` і `limit=1&limit=2`) і те, що невідомі ключі ігноруються. Swagger 12 сам розгортає Zod-схему query в параметри.
- **e2e**: дві осі 404 з порівнянням тіл без `path`/`timestamp` (T10), снапшоти «рядки без змін» на кожному відмовному сценарії, AC3.1 перевіряє, що сесія й інші воркспейси видаленого члена працюють. Мутаційні сценарії над самими акторами винесено в окремий `describe` зі свіжою фікстурою — спільна фікстура не ламається.
- **Шари чисті**: контролер лише прокидає `ctx`/`auth.userId`/`userId`; Prisma — тільки в сервісі; модуль без циклів. ESM `.js`, `vi.fn()` не потрібен, `.only`/`.skip`/`console.log` немає. Нових залежностей і міграцій немає.
- **Відхилення бекенду** (log.md) обґрунтовані, і я їх приймаю:
  - (1) порядок у AC1.1 (adminA, memberA, multi, ownerA) — наслідок того, що фікстура задає членствам дати в минулому. Вимога «за `joinedAt` ↑» виконана, а тест додатково перевіряє монотонність;
  - (2) прив'язка `addMember`-користувачів до воркспейсу — правильне рішення, бо інакше `probe.cleanup()` у T9 зносив би A основної фікстури;
  - (3) порядок «`@Param` → `@Body`» зафіксовано тестом AC2.10.

## Знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| M1 | minor | `src/workspaces/members.service.ts:71-78`, `:103-106` ↔ `src/workspaces/member-rules.ts:103-134` | **Дублювання правил SQL/TS.** Предикат дозволу (`self OR owner OR admin→member`, `owners > 1`, `owned < limit`) записано двічі, а **порядок причин** (404 → 403 → 409) — лише в TS. Drift-гілка ловить лише випадок «SQL відмовив, а TS не знає чому». Якщо SQL **дозволить** зайве, `changed = 1` і TS не викликається, тож розбіжність тиха й її ловить тільки int-матриця. Зараз матриця повна, тому це не major, але кожне нове правило (CRM-034: передача ownership, можливо Q1 — admin змінює ролі) треба додавати у 3 місця. Ще приклад латентної розбіжності: `self` у SQL — це `targetId::uuid = callerId::uuid`, а в TS — `targetId === callerId` (рядкове порівняння). Зараз вони збігаються лише тому, що pipe робить lowercase. | Варіант A (рекомендую до CRM-034): одна колонка-вердикт у CTE — `verdict AS (SELECT CASE WHEN c.role IS NULL THEN 'no_caller' WHEN t.id IS NULL THEN 'no_target' WHEN NOT (<права>) THEN 'forbidden' WHEN <last owner> THEN 'last_owner' WHEN <ліміт> THEN 'limit' ELSE 'ok' END AS v …)`, далі `DELETE/UPDATE … WHERE v = 'ok'`. TS тоді лише мапить `v → виняток` через вичерпний `switch` з `never`. Правило і пріоритет причин живуть в одному місці; `drift` стає неможливим за типами, а int-матриця лишається. Варіант B (мінімум): у `member-rules.ts` передавати `self`, обчислений SQL-ом (`(${targetId}::uuid = ${callerId}::uuid) AS self` у фактах), замість рядкового порівняння в сервісі. |
| M2 | minor | `test/integration/workspace-members.int-spec.ts:68-116`; `src/workspaces/member-rules.spec.ts` | **Матриця не покриває перетин «недостатньо прав» × «останній owner».** У кожному кейсі матриці є другий owner (`['owner', caller, target]`), а e2e AC3.3 б'є по ownerA, коли в A два owner-и. Тож не перевірено, що admin/member, які видаляють **єдиного** owner-а (і admin/member, які PATCH-ать єдиного owner-а в обхід guard-а, тобто роль понижено після guard-а), отримують **403**, а не 409. У unit-тесті `decideRemove` теж немає `owners: 1` з `callerRole: 'admin'`. Саме тут SQL (обидві умови false) і TS (порядок перевірок) можуть розійтися непомітно. | Додати в int-матрицю варіант workspace `[caller, target='owner']` з єдиним owner-ом для caller ∈ {admin, member} (remove → 403; updateRole зі stale ctx → 403). У `member-rules.spec.ts` — `rm({ callerRole: 'admin', targetRole: 'owner', owners: 1 })` → 403. |
| M3 | minor | `src/common/pagination.ts:13-18`; `src/workspaces/members.schemas.ts:157-162`; ADR 0005 «Consequences» | **Шаблон для CRM-007 неповний.** ADR обіцяє «one shared Zod schema and one envelope helper». Є лише TS-інтерфейс `Page<T>`, а Zod-конверт (`MemberList`) написано вручну, тож CRM-007 скопіює його для contacts і companies (і для Swagger `standardSchema`). Інтерфейс `Page<T>` і схема `MemberList` можуть розійтися. | Додати в `pagination.ts` фабрику `export const pageOf = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number().int(), limit: z.number().int(), offset: z.number().int() })` і виводити `Page<T>` з неї (або залишити інтерфейс, але `MemberList = pageOf(MemberView)`). Опційно — `toPage(items, total, query)`. Варто зробити до CRM-007 або першим кроком у ньому. |
| M4 | minor | `src/workspaces/members.controller.ts:160-161` | **`@ApiQuery` дублює Zod-схему.** Swagger 12 сам розгортає `@Query({ schema })` у параметри `limit`/`offset` (`expandStandardSchemaParam`), а `@ApiQuery` без `type` зливається з ними через `assign`. Описи меж (`1-100`, `0-1000000`) живуть у контролері, а не в схемі, тож у CRM-007 їх доведеться копіювати в кожен контролер. AC5.3 перевіряє лише наявність імен параметрів, а не тип `integer`/`minimum`/`maximum`/`default`. | Перенести описи в `PaginationQuery` (`.describe(...)`/`.meta({ description })` на полях), прибрати `@ApiQuery`. В AC5.3 перевірити, що `limit` має `schema.type = 'integer'`, `maximum = 100`, `default = 20`. |
| M5 | minor | `test/support/tenancy.ts:86-98`, `:105-119`; `test/workspace-members.e2e-spec.ts:383-387`, `:356-363` | **Cleanup фікстури лишає сирітські воркспейси.** `cleanup()` видаляє воркспейси, де є **актор**. Воркспейси, створені тестом прямо в БД для `addMember`-користувачів (`own()` в AC2.6), і персональний воркспейс memberA, з якого тест «leave all» прибрав членство напряму, після видалення користувача лишаються без членів. Це нешкідливо, бо наступний файл робить `resetDatabase`, але з урахуванням спільної `crm_test` і паралельних агентів «фікстура прибирає за собою» виконується не повністю. Крім того, `extraUsers` — глобальна `Map` модуля: користувачі, додані до воркспейсу поза фікстурою, не прибираються ніколи. | У `cleanup()` додатково видаляти воркспейси без членств, створені після старту фікстури (`where: { memberships: { none: {} }, createdAt: { gte: startedAt } }`), або в `addMember`/`own` реєструвати створені воркспейси. Задокументувати в JSDoc `addMember`, що прибирання відбувається лише для воркспейсів фікстури. |
| M6 | minor | `.claude/skills/tenant-isolation/SKILL.md:23` (перелік хелперів) | **Скіл неточний щодо фактів.** У переліку хелперів `tenancy.ts` немає нових `addMember` і `snapshotMemberships`, хоча вони — рекомендований спосіб мутаційних тестів (design §6) і знадобляться в CRM-007 (`snapshotMemberships` — аналог `snapshotWorkspace`). | Дописати обидва хелпери з одним реченням: «цілі мутацій — `addMember`, а не спільні актори». |
| M7 | minor | `test/workspace-members.e2e-spec.ts:134-139` | **AC2.7 у спільній фікстурі мутує рядок актора.** `PATCH ownerA → me {role:'owner'}` оновлює `updated_at` членства ownerA. Тести нижче знімають снапшот заново, тож зараз нічого не ламається. Але тест, що зніме снапшот у `beforeAll`, отримає несподіваний diff, бо порядок виконання впливає на результат. | Перенести no-op `me → owner` в int-тест (він там уже є, рядок 151) або у блок зі свіжою фікстурою. |
| N1 | nit | `test/workspace-members-isolation.e2e-spec.ts:133-137` | T5 як `expect(true).toBe(true)` — порожній тест, який завжди зелений. | Замінити коментарем у шапці файлу (там уже написано «T5 does not apply») або `it.todo('T5 … CRM-033')` (`todo` — не `skip`, чекліст він не порушує). |
| N2 | nit | `src/workspaces/members.controller.ts:182`, `:200` | `new UuidOrNotFoundPipe('Member not found', ['me'])` створюється двічі. | `const MEMBER_ID = new UuidOrNotFoundPipe('Member not found', ['me']);` поруч з `USER_ID_DOC` — пайп без стану. |
| N3 | nit | `src/workspaces/members.service.ts:87` | `(results.at(-1) as UpdateFacts[])[0]!` — каст через змінну довжину batch-а. | Тримати CTE окремою змінною (`const decide = this.prisma.$queryRaw<UpdateFacts[]>…`) і брати `results[results.length - 1]` з коментарем, або два явні виклики `$transaction` для двох форм. Це косметика. |
| N4 | nit | `src/workspaces/member-rules.ts:119-125` | Non-null `!` на чотирьох полях `changed === 1`. Інваріант правильний, але TS його не бачить. | Дискримінований union `UpdateFacts = Changed \| Unchanged` або одна перевірка `if (facts.userId === null) throw drift`. |
| N5 | nit | `design.md` AC1.1 | Текст AC перелічує «ownerA, adminA, memberA, multi» і читається як порядок, хоча фактичний порядок інший (див. прийняте відхилення 1). | @tech-writer/архітектору при закритті уточнити: «множина; порядок — за `joinedAt` ↑, далі id». |
| N6 | nit | `PROJECT_STATUS.md` §Verification | Розділ досі описує коміт `4ff1955` (CRM-005). | Оновити при злитті (оркестратор/tech-writer), коли буде sha і CI. |
| N7 | nit | `src/workspaces/members.service.ts:61`, `:94` | `target === ME ? callerId : target` повторюється. | Приватний `resolveTarget(target, callerId)` — на розсуд, бо це дрібниця. |

## Відповіді на фокусні питання оркестратора

1. **Відповідність design.md і AC.** ✅ Повна: AC1.1–AC5.3, T1–T10 (T5 n/a за дизайном), матриця §4.1, повідомлення помилок, Swagger-коди (200/204/400/401/403/404/409, 413 на PATCH). Відхилення бекенду прийнятні (див. «Що добре»).
2. **CTE + decide*: читабельність і ризик розбіжності.** CTE читаються добре: однакова структура `caller/target/owners(/owned) → мутація → факти`, явні касти, `count(*)::int`, коментар у шапці сервісу. Ризик розбіжності реальний, але зараз контрольований: drift-гілка плюс повна int-матриця. Як знизити — M1, варіант A: колонка-вердикт у SQL, вичерпний `switch` у TS. Тести на розбіжність достатні для поточних правил, крім перетину «права × останній owner» (M2).
3. **`common/pagination.ts`, `uuid-or-not-found.pipe.ts` як шаблон для CRM-007.** Пайп готовий як є. `PaginationQuery` готовий (`.extend()` для фільтрів CRM-007), але бракує Zod-фабрики конверта й описів у схемі (M3, M4).
4. **`@Query({ schema })`.** Працює; 400 і дефолти перевірено e2e і unit; Swagger розгортає схему сам, тому `@ApiQuery` зайві (M4).
5. **Детермінізм гонок ×10 без sleep.** Стабільні: assertions не залежать від інтерлівінгу, а тайм-аутів і `sleep` немає. Час виконання прийнятний (5 сценаріїв × 10 повторів, кожен — кілька мілісекунд під lock-ом). Сила детекції регресії ймовірнісна, і це нормально для гонок; ×10 і мутаційна перевірка розробника це підтверджують.
6. **Фікстура `tenancy.ts`.** `addMember`/`snapshotMemberships` корисні; прив'язка extra-користувачів до воркспейсу вирішує колізію з T9. Неповне прибирання — M5.
7. **Шари / ESM / Zod / Vitest / Swagger.** ✅ (див. «Що добре»; Swagger — M4).
8. **README / PROJECT_STATUS / скіли — факти.** README і `api-contract` точні. У `tenant-isolation` бракує нових хелперів (M6), розділ про lock-и правильний. Розділ Verification у PROJECT_STATUS застарів (N6).

## Перевірки (рев'юер, HEAD `81f59f5`)

| Команда | Результат |
| --- | --- |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass (oxlint type-aware, 0 зауважень) |
| `pnpm test` | ✅ 448 тестів, 24 файли |
| `nest build` (`pnpm --filter @crm/api exec nest build`) | ✅ pass (`prisma generate` не запускав, щоб не переписувати generated-клієнт під час паралельного прогону QA) |
| `pnpm test:e2e` | ⏭ not run — за вказівкою оркестратора (QA паралельно використовує `crm_test`); за log.md у розробника 389 тестів зелені |
| grep `.only`/`.skip`/`console.log` у нових файлах | ✅ немає |

---

## Re-review — 2026-12-14 (diff `63bb9c1..ecd6581`)

### Вердикт: **APPROVED**

Усі M1–M7 закрито, з nit-ів закрито N1–N4 і N7; N5–N6 — документація, лишаються на злиття (tech-writer/оркестратор). Нових blocker/major/minor немає, є 3 нові nit.

| # | Статус | Як закрито |
| --- | --- | --- |
| M1 | ✅ | Колонка `verdict` (CASE) у кожному CTE є і WHERE мутації (`d.v = 'ok'`), і відповіддю. Пріоритет причин (404 caller → 404 target → 403 → 409 last owner → 409 limit) задано лише в SQL. `member-rules.ts` тепер тільки мапить вердикт на виняток через вичерпний `switch` + `satisfies never`. `self` рахується в SQL (`::uuid = ::uuid`); рядкове порівняння в TS прибрано. Перевірив SQL: `(SELECT 1) LEFT JOIN caller LEFT JOIN target, owners[, owned]` завжди дає рівно один рядок, бо явні JOIN-и зв'язуються сильніше за кому. `del`, на який фінальний SELECT не посилається, PostgreSQL однаково виконує повністю. CTE `verdict` обчислюється один раз для `upd`/`del` і для SELECT. Вийшло чистіше за початковий варіант. |
| M2 | ✅ | Новий int-блок: admin/member видаляє або (зі stale ctx) понижує єдиного owner-а → 403, рядки без змін. |
| M3 | ✅ | `pageOf(item)` у `common/pagination.ts`, `MemberList = pageOf(MemberView)`. |
| M4 | ✅ | `@ApiQuery` прибрано, описи перенесено в `.meta()` схеми. AC5.3 перевіряє `integer`/`minimum`/`maximum`/`default` і відсутність дубля `limit`. |
| M5 | ✅ | `cleanup()` видаляє воркспейси без членств, створені від старту фікстури; JSDoc `addMember` уточнено. |
| M6 | ✅ | У скілі `tenant-isolation` є `addMember` і `snapshotMemberships` з правилом «мутуй extra-користувача». |
| M7 | ✅ | No-op `me → owner` прибрано зі спільної фікстури (у int-тесті він лишився). |
| N1 | ✅ | `it.todo('T5 … CRM-033')` + коментар. |
| N2 | ✅ | Константа `MEMBER_ID`. |
| N3/N4 | ✅ | `results[results.length - 1]` з коментарем; замість `!` — явна перевірка рядка в `decideUpdate` (500 «ok without row»). |
| N7 | ✅ | `resolveTarget()`. |

Нові nit (не блокують):

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| N8 | nit | `src/workspaces/member-rules.ts:15` | JSDoc `RemoveFacts` згадує «the number of deleted rows», хоча SQL повертає лише `verdict`. | Виправити коментар. |
| N9 | nit | `src/workspaces/members.service.ts:176-181` ↔ `:142-148` | Асиметрія на крайньому випадку: рядок видалили в обхід lock-а (майбутній каскад видалення користувача) між снапшотом і DELETE. Тоді `remove` поверне 204 (`verdict = ok`, `del` = 0 рядків), а `updateRole` — 500 («ok without row»). Сьогодні такого шляху немає. | За бажання повертати з DELETE `(SELECT count(*) FROM del)` і трактувати `ok` + 0 так само, як у `updateRole`, або задокументувати. Варто врахувати в тікеті видалення акаунта / CRM-034. |
| N10 | nit | `design.md` §4.2 | Дизайн досі описує старі `decide*(facts)` з `canRemove` і drift-гілкою. | Tech-writer при закритті: замінити на «verdict у CTE → map» (посилання на M1). |

Ще одне спостереження, не знахідка: прибирання «воркспейсів без членств від `startedAt`» глобальне за часом, тож теоретично зачепить порожні воркспейси іншого паралельного прогону на тій самій БД. Файли e2e йдуть послідовно (`fileParallelism: false`), а два паралельні прогони на одній `crm_test` конфліктують і без цього, тому прийнятно.

### Перевірки (рев'юер, HEAD `ecd6581`)

| Команда | Результат |
| --- | --- |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass (0 зауважень) |
| `pnpm test` | ✅ 436 тестів, 24 файли (менше на 12: unit-матриця `canRemove`/drift видалена разом із дублюванням; правила тепер покриває int-матриця) |
| `nest build` | ✅ pass |
| `pnpm test:e2e` (включно з int-spec) | ⏭ not run — за вказівкою, його запускає @security-reviewer; зміни M1/M2/M4/M5/M7 перевіряються саме там |
