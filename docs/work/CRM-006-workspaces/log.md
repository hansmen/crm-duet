# CRM-006 — log

2026-12-13 19:58 | [CRM-006] [@orchestrator] [IN-PROGRESS] Старт після merge PR #7 (exit check M5 закрито).

## [CRM-006] [@product-manager] [DONE] — 2026-12-13 20:12

**Що зроблено:**
- Написано brief зрізу 1; роль у схемі перевірено: `MembershipRole` = owner/admin/member (збігається з roadmap §6).
- L розбито: CRM-006 (воркспейси: список/створення/перегляд/перейменування; guard членства і ролей; шаблон тестів ізоляції для CRM-007) і CRM-032 (список членів, зміна ролі, видалення, вихід; інваріант >=1 owner).
- Додано в BACKLOG: CRM-032 (P1), CRM-033 інвайти по email (P2, після M8, потрібна пошта), CRM-034 ownership/видалення воркспейсу (P2, потребує рішення користувача). CRM-007 залежить лише від CRM-006. Наступний вільний ID: CRM-035.
- Вибір активного воркспейсу (шлях чи заголовок) зафіксовано як вимога (завжди явно з клієнта, завжди перевіряється проти memberships у БД, не-член = 404, роль без прав = 403); рішення за architect. Відмічено розбіжність: скіл tenant-isolation показує `/v1/<res>/:id` без workspaceId, ADR 0003 каже «шлях або заголовок».

**Артефакти:**
- `docs/work/CRM-006-workspaces/brief.md`
- `docs/team/BACKLOG.md` (рядки CRM-006, CRM-007, CRM-032–034)

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run (лише документація) |

**Відкриті питання / ризики:**
- Некритичні, із значеннями за замовчуванням: ліміт воркспейсів на користувача (20); додавання існуючого користувача за email без інвайту (за замовчуванням ні, лише CRM-033); відкладення видалення воркспейсу і передачі ownership (CRM-034).
- Ризики: забутий guard на майбутніх маршрутах, змішування 403/404, атомарність створення воркспейсу з owner-membership (CRM-027).

**Наступний крок:** @business-analyst — AC і BR для зрізу 1 (межі довжини назви, ліміт воркспейсів, формат відповідей), далі @solution-architect (шлях/заголовок, форма guard-ів, хелпер фікстур).

## [CRM-006] [@business-analyst] [DONE] — 2026-12-13 20:03

**Що зроблено:**
- Написано spec.md зрізу 1: 7 stories (список, створення, перегляд, перейменування, guard членства, guard ролей, шаблон ізоляції), AC з ID (AC1.x–AC7.x), BR1–BR16, матриця ролей x дій, доменна модель.
- Рішення BA: назва trim + 1..100 code points, без керуючих символів, дублікати дозволені; відповідь воркспейсу {id, name, role, createdAt}; сортування як у me (membership.createdAt, id); без пагінації (ліміт 20 власних, BR12); ліміт рахує лише воркспейси з роллю owner (персональний входить), перевищення 409, стійкість до гонки; перейменування owner/admin, member 403.
- 404/403/400: не-член = неіснуючий = колишній член = невалідний uuid -> однакове 404; 403 лише члену з низькою роллю; порядок 401 -> 404 -> 403 -> 400 -> 409; workspaceId/role/id з body ігноруються.
- Механізм селектора (шлях чи заголовок) не вирішувався: AC нейтральні («запит до воркспейсу W»).
- Відкликана сесія -> 401 на всіх ендпойнтах (AC1.8); шаблон T1-T10 для CRM-007 з відповідністю AC.

**Артефакти:**
- `docs/work/CRM-006-workspaces/spec.md`

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build/typecheck/lint/test/test:e2e` | not run (лише документація) |

**Відкриті питання / ризики:**
- Користувачу (не блокують): ліміт 20 / статус 409; додавання за email (CRM-033); видалення/ownership (CRM-034).
- Архітектору: селектор; невалідний uuid -> 404 vs 400; конверт списку (масив vs {items}); env-змінна ліміту; PATCH/PUT; атомарність ліміту при гонці; query_timeout (CRM-027).

**Наступний крок:** @solution-architect — design.md (селектор, guard-и, схеми, шаблон хелпера ізоляції).

## [CRM-006] [@solution-architect] [DONE] — 2026-12-13 20:12

**Що зроблено:**
- ADR 0004 (accepted): селектор воркспейсу — сегмент шляху `/v1/workspaces/:workspaceId/...`. Заголовок відхилено не як смак: шлях кращий за кешуванням (URL = ключ кешу), Swagger (обов'язковий path-параметр, сторож перебирає OpenAPI), одним механізмом для воркспейсу і його ресурсів, логами/посиланнями; CSRF-бонус заголовка вже покриває Fetch Metadata.
- design.md: відповіді на 6 питань spec (4–9); контракт GET/POST `/v1/workspaces`, GET/PATCH `/v1/workspaces/:workspaceId`; один `WorkspaceMembershipGuard` (`@WorkspaceScoped()` на контролері) — не-uuid/не-член → 404 `Workspace not found` до БД, роль нижче `@MinRole` → 403 `Insufficient role`, `@CurrentWorkspace()` → `{ workspaceId, role }`; Zod BR1; список — конверт `{ items }`; `MAX_OWNED_WORKSPACES` (дефолт 20, читається на кожен виклик); `Cache-Control: no-store`.
- Ліміт без interactive-транзакції: batch `$transaction([pg_advisory_xact_lock, gated CTE-insert workspace+membership], ReadCommitted)`. Spike: один оператор з lock-ом гонку НЕ закриває (23 замість 20 — снапшот до lock-а); два оператори — рівно 20 (psql і Prisma, 4 прогони 2×created/3×rejected); CTE атомарний при збої.
- Міграції немає (етап @database-engineer — skipped). Фікстура `test/support/tenancy.ts` + `workspaceRequest`, шаблон T1–T10, тест-сторож маршрутів, мапінг AC→тест, план із 12 кроків, зміни скілів tenant-isolation / api-contract / prisma-migration (§7.3).

**Артефакти:**
- `docs/adr/0004-workspace-selector-in-path.md` — ADR (accepted)
- `docs/work/CRM-006-workspaces/design.md` — дизайн

**Перевірки:**
| Команда | Результат |
| --- | --- |
| spike ліміту/атомарності/update (PostgreSQL 16.15, Prisma 7.10.1, scratch-БД `crm_spike_006`, видалена) | ✅ див. design.md «Spike-и» |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run (лише документація, продуктовий код не змінювався) |

**Відкриті питання / ризики:**
- Зміни до spec для QA: список — `body.items` (AC1.1/1.2/1.4/1.6); `GET /v1/workspaces/` = список, `PATCH /v1/workspaces/` → 404 (AC3.6).
- R2: batch-транзакція — той самий клас ризику CRM-027, що register; закривається CRM-027.
- Питання до користувача зі spec (ліміт 20, інвайти, CRM-034) не блокують; діють дефолти.

**Наступний крок:** @backend-developer — реалізувати за design.md §8 (кроки 1–12), включно з оновленням скілів §7.3.

## [CRM-006] [@backend-developer] [DONE] — 2026-12-13 20:21

**Що зроблено** (design.md §8, кроки 1–12; міграції немає, нових залежностей немає):
- Спільне: `common/uuid.ts` (`isUuidShaped`), `common/code-points.ts` (перенесено з `auth.schemas.ts`, спек перенесено), `common/advisory-locks.ts`; `MAX_OWNED_WORKSPACES` (1…1000, дефолт 20) в `env.schema.ts` + `.env.example`; middleware `Cache-Control: no-store` у `setupApp`.
- `src/workspaces/`: `WorkspaceMembershipGuard` (UUID-форма → 404 до БД, membership → 404, роль → 403 `Insufficient role`), `@WorkspaceScoped`, `@MinRole`/`hasRole` (fail closed, `Object.hasOwn`), `@CurrentWorkspace`, схеми, `WorkspacesService` (list/create/get/rename), `WorkspacesController` (GET/POST), `WorkspaceController` (GET/PATCH `/v1/workspaces/:workspaceId`, еталон для CRM-007), `WorkspacesModule` в `AppModule`.
- Create: batch `$transaction([advisory lock, gated CTE], ReadCommitted)` точно за §5.2, без interactive-транзакцій.
- Тести: фікстура `test/support/tenancy.ts`, сторож `test/support/workspace-routes.ts`; int `workspace-limit.int-spec.ts` (AC2.10, AC2.11, AC2.13–AC2.15; 5 і 10 паралельних); e2e `workspaces`, `workspaces-isolation` (T1/T2/T4/T6–T10), `workspace-routes` (сторож + самоперевірка на навмисно незахищеному контролері); unit для uuid, code-points, env, min-role, guard, schemas, service.
- Скіли (§7.3): `tenant-isolation` (правила, T1–T10, сторож, аудит), `api-contract`, `prisma-migration` (рядок про raw SQL).

**Мапінг AC → тест:** за design §6 без змін: AC1.1/1.9/1.10, 1.2/7.5, 1.4/2.16, 1.5, 1.6, 3.6 (list-route, PATCH `/v1/workspaces/` → 404), BR16 (DELETE → 404), AC2.1–2.8, 2.11–2.15, 2.17, AC3.1–3.3, 3.9, 3.10, AC4.1–4.3, 4.5–4.9, 4.12, 4.14, 4.15, CSRF, Swagger, `no-store` — `workspaces.e2e-spec.ts`; AC1.3, 1.7, 1.8, 2.8–2.9, 3.4–3.8, 4.3–4.4, 4.10–4.11, 4.13, 5.3, 5.4, 5.7, 6.2–6.5, 7.x — `workspaces-isolation.e2e-spec.ts`; AC5.2, AC5.5 — `workspace-routes.e2e-spec.ts`; AC2.10, 2.15 — `workspace-limit.int-spec.ts`; AC5.1, AC6.1, AC6.6 — unit guard/min-role; AC5.6 — grep-аудит (див. нижче).

**Відхилення / нюанси (мінімальні):**
1. `test/app.e2e-spec.ts`: з тесту AC1.24 («/v1/workspaces не існує») прибрано `/v1/workspaces` — маршрут тепер існує (401 без cookie); лишилися `/v1/users`, `/v1/memberships`.
2. AC2.4, «не-JSON тіло»: 400 є, але `message` формує body-parser Express, а не Zod, тому слова `name` там немає (так само працює register, AC1.13 CRM-005). Для `{}`, порожнього тіла, `null`-полів і неправильних типів `message` містить `name`. QA: AC2.4 для зламаного JSON читати як «400 у єдиному форматі».
3. Скіл `nestjs-module` теж оновлено (шаблон контролера під ADR 0004, прибрано застарілу примітку «guard-и з'являться в майлстоуні 6») — поза переліком §7.3, але інакше скіл суперечив би ADR.
4. Фікстура: `createdAt` членств `adminA/memberA/multi` виставлено явно (now+60 с, крок 1 с), щоб порядок у AC1.2 не залежав від роздільності годинника; `multi` має 3 воркспейси (персональний, A, B).
5. `pnpm build` має `deleteOutDir` у nest-cli (штатна поведінка скрипта): `dist` перебудовується; `src/generated` перегенеровано `prisma generate`, нічого вручну не видалялось.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass (0 warnings) |
| `pnpm test` | ✅ 20 файлів, 345 тестів |
| `pnpm test:e2e` | ✅ 19 файлів, 251 тест (включно з int) |
| `pnpm db:drift` | ✅ No difference detected |
| grep-аудит AC5.6 (`findUnique\|findFirst\|findMany\|update\|delete` у `*.service.ts` без `workspaceId`) | у `workspaces.service.ts` лише пояснені винятки (§4.3): `memberships` за `userId`, `workspaces` за `id = ctx.workspaceId` |

**Відкриті питання / ризики:**
- R2 (CRM-027): batch-транзакція ліміту — той самий клас ризику, що вкладений create у register; закриває CRM-027.
- Нічого не закомічено і не запушено; гілка `feature/CRM-006-workspaces` не перемикалась.

**Наступний крок:** @qa-engineer — перевірити AC за мапінгом, зокрема нюанс 2 (не-JSON тіло) і те, що сторож падає на новому незахищеному маршруті.

## [CRM-006] [@security-reviewer] [APPROVED] — 2026-12-13 20:24

**Що зроблено:**
- Security-рев'ю diff `origin/main...HEAD` (PR #8): tenant isolation, guard членства/ролей (404/403, fail closed), обхід guard-а (@Public, ім'я параметра, порядок guard-ів), тест-сторож, enumeration/таймінг, роль з БД, mass assignment, raw SQL і advisory lock, гонка ліміту, DoS, назва (unicode/Cc/Cf, XSS), Cache-Control, логування, залежності.
- Blocker/major немає. 5 minor + 2 nit, з них для CRM-007 важливі #2 (сторож не бачить `:wsId` і `@ApiExclude*`) і #5 (будь-яка видача ролі owner має брати той самий advisory lock).
- Рев'ю опубліковано: https://github.com/hansmen/crm-duet/pull/8#pullrequestreview-6321999476

**Артефакти:**
- `docs/work/CRM-006-workspaces/security-review.md` — таблиця перевірок, знахідки зі сценаріями, вердикт.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm test` (apps/api) | ✅ 20 файлів, 345 тестів |
| `pnpm audit --prod` | ✅ No known vulnerabilities found |
| `pnpm test:e2e`, `workspace-limit.int-spec.ts`, сервер | ⏭ not run (за вказівкою: QA паралельно використовує crm_test і :3100) |

**Відкриті питання / ризики:**
- Minor #1–#5 рекомендовано винести в backlog / врахувати в design CRM-007; #6–#7 nit.

**Наступний крок:** @orchestrator — врахувати вердикт APPROVED разом із рев'ю code-reviewer і QA; minor — у backlog.

## [CRM-006] [@code-reviewer] [APPROVED] — 2026-12-13 20:25

**Що зроблено:**
- Рев'ю diff `origin/main...HEAD` (44 файли) проти ADR 0004, spec.md, design.md; оцінено 5 відхилень із log.md — усі прийнято.
- Шаблон для CRM-007 (guard, `@WorkspaceScoped`/`@MinRole`/`@CurrentWorkspace`, `tenancy.ts`, T1–T10, сторож OpenAPI) придатний до копіювання.
- Знахідки: 0 blocker, 0 major, 4 minor, 8 nit. Рев'ю опубліковано в PR #8 (review 6322003525).

**Артефакти:**
- `docs/work/CRM-006-workspaces/code-review.md` — звіт і вердикт APPROVED

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass (exit 0) |
| `pnpm test` | ✅ 20 файлів, 345 тестів |
| `pnpm test:e2e` | ⏭ not run (QA паралельно використовує crm_test і :3100; у розробника 251/251) |

**Відкриті питання / ризики:**
- M1: сторож не бачить маршрутів під `/v1/workspaces/` з іншою назвою параметра (`:id`, `:wsId`) — бажано закрити до CRM-007.
- M2: `createdAt` грантів фікстури в майбутньому — пастка для тестів, що створюють членства після фікстури.
- M3: шаблон у скілі `nestjs-module` дає 400 на невалідний id (а правило — 404) і не має імпортів декораторів.
- M4: файл-еталон ізоляції будує URL воркспейсу вручну замість `workspaceRequest`.

**Наступний крок:** @orchestrator — злиття після QA і security-рев'ю; мінори M1–M4 — @backend-developer у цьому PR або окремим S-тікетом до старту CRM-007.

## [CRM-006] [@qa-engineer] [APPROVED] — 2026-12-13 20:25

**Що зроблено:**
- Матриця AC1–AC7 → тест; аудит T1–T10, 404-однаковості, 403, гонки ліміту, атомарності; сторож OpenAPI підтверджено самоперевіркою (навмисно незахищений контролер → сторож його ловить).
- 5 перевірок + db:drift; evidence на :3100 проти dev-БД (2 тест-користувачі, потім видалені разом із воркспейсами/членствами; сервер зупинено).
- Дефектів немає; 3 мінорні прогалини (G1–G3) у qa-report.

**Артефакти:**
- `docs/work/CRM-006-workspaces/qa-report.md` — матриця, вердикт pass
- гілка `evidence`, `CRM-006/01-api-calls.png`, `CRM-006/02-swagger-ui.png` (коміт 28d0df8)

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` / `typecheck` / `lint` | ✅ |
| `pnpm test` | ✅ 345 |
| `pnpm test:e2e` | ✅ 251 |
| `pnpm db:drift` | ✅ |

**Відкриті питання / ризики:** G1–G3 (мінор). Нічого не закомічено в гілку тікета.

**Наступний крок:** @security-reviewer ∥ @code-reviewer

## [CRM-006] [@backend-developer] [DONE] — 2026-12-13 20:29 (раунд виправлень після рев'ю PR #8)

**Що зроблено:**
- **code M1 + security #2 (сторож):** маршрути беруться з **роутера Express** (`app.getHttpAdapter().getInstance().router.stack`), а не з OpenAPI. Обґрунтування: роутер — те, що реально обслуговує запити, тому `@ApiExcludeController`/`@ApiExcludeEndpoint` маршрут не ховають, а контролер з `:id`/`:wsId` теж видно; OpenAPI лишено лише як перехресну перевірку (`findRoutesHiddenFromOpenApi` — воркспейс-маршрут без запису в Swagger = помилка). Перевірки: (1) шлях під `/v1/workspaces/` (крім самого списку) мусить починатися з `/v1/workspaces/:workspaceId`, `:workspaceId` деінде заборонено; (2) не-член отримує стандартний 404 на кожному такому маршруті; (3) жоден не прихований від OpenAPI. Self-check на трьох навмисно зламаних контролерах: без guard-а, з `:wsId`, з `@ApiExcludeController` (+ unit-перевірка функції конвенції на `:id`, літеральному сегменті, чужому префіксі).
- **code M2:** гранти фікстури тепер у минулому (now − 1 год, крок 1 с); персональне членство `multi` теж посунуто в минуле (перший слот), тому порядок personal, A, B лишається детермінованим, а членства, створені в тестах пізніше, йдуть після A/B.
- **code M3:** шаблон контролера в `nestjs-module`: додано імпорти `CurrentWorkspace`/`MinRole`/`WorkspaceContext`/`WorkspaceScoped`, замість `z.uuid()`-параметра (400) — `UuidOr404Pipe` з поміткою, що його додає CRM-007 (pipe у цьому тікеті не створювався — поза скоупом).
- **code M4:** `workspaces-isolation.e2e-spec.ts` будує URL лише через `workspaceRequest`. Nit-и: коментар про outsider, `try/finally` для `former`, одиничний `setup()` у guard-спеку, зайвий порожній рядок в `auth.schemas.ts`.
- **security #3:** назва з `U+200B–U+200D`, `U+2060`, `U+FEFF`, `U+202A–U+202E`, `U+2066–U+2069` усередині → 400 (`name`). Нюанс: `U+FEFF` по краях обрізає `trim` (це ECMAScript-пробіл), `U+200B`/bidi по краях — 400. Unit + e2e (create і rename).
- **security #7:** `.max(400)` на сирий рядок до `trim` (100 code points ≤ 400 UTF-16 одиниць), повідомлення «must be at most 100 characters».
- **security #6:** guard бере **найсуворіший** `@MinRole` з методу і класу (`strictestMinRole`; невідоме значення виграє → fail closed). Тести: unit для `strictestMinRole` і guard (клас admin + метод member → 403 для member).
- **security #1:** контракт «plain text, клієнт екранує, CSV-експорт екранує `= + - @`» у README (розділ Workspaces) і в скілі `api-contract`.
- Скіл `tenant-isolation`: опис сторожа оновлено (роутер, ім'я параметра, `@ApiExclude*`, `@MinRole` = найсуворіший).
- НЕ робилось (за вказівкою): throttling POST/PATCH (#4), advisory lock для майбутніх owner-шляхів (#5); з nit-ів лишено N3–N6.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass (0 warnings) |
| `pnpm test` | ✅ 20 файлів, 364 тести |
| `pnpm test:e2e` | ✅ 19 файлів, 256 тестів |
| `pnpm db:drift` | ✅ No difference detected |

**Відкриті питання / ризики:** сторож залежить від внутрішньої структури `app.router.stack` Express 5 (кидає явну помилку, якщо стек не знайдено, тож «порожнім» не стане). Не закомічено.

**Наступний крок:** оркестратор — повторна перевірка/злиття PR #8.

## [CRM-006] [@security-reviewer] [APPROVED] — 2026-12-13 20:30 (re-review)

**Що зроблено:** перевірено фікс-коміт 697f18d (`d4537e9..HEAD`): #1, #2, #3, #6, #7 закрито; #4 → CRM-035, #5 → CRM-032/CRM-034. Нові nit: N1 (LRM/RLM/ALM/soft hyphen/tag chars; заборона U+200D відкидає ZWJ-емодзі), N2 (префікс `/v1` у сторожі).

**Артефакти:** `docs/work/CRM-006-workspaces/security-review.md` — секція Re-review; COMMENT-рев'ю в PR #8.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm test` | ✅ 20 файлів, 364 тести |
| `pnpm test:e2e` | ✅ 19 файлів, 256 тестів |
| `pnpm audit --prod` | ✅ No known vulnerabilities found |

**Відкриті питання / ризики:** лише nit N1/N2.

**Наступний крок:** @orchestrator — security-ворота пройдено, можна зливати за умови рішень code-reviewer/QA.

## [CRM-006] [@backend-developer] [DONE] — 2026-12-13 20:32 (R1/N1: ZWJ/ZWNJ)
- `WorkspaceName`: заборонено всю категорію Unicode `Cf` (LRM/RLM/ALM, bidi, U+200B, U+2060, BOM усередині, soft hyphen, tag-символи), крім U+200C (ZWNJ) і U+200D (ZWJ): емодзі-послідовності та перська знову проходять (BR1). Виправлено коментар про `.max(400)` (100 code points ≤ 200 UTF-16 одиниць, 400 — запас на пробіли для trim). Тести: unit + e2e (👩‍💻, 👨‍👩‍👧, می‌خواهم → 201/200; U+200B/200E/200F/061C/00AD/2060/FEFF/202E/2066 → 400). README і `api-contract` оновлено. build/typecheck/lint ✅, test 372 ✅, test:e2e 257 ✅.
