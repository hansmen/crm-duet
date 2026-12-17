## [CRM-038] [@solution-architect] [DONE] — 2026-12-17

**Зроблено:** `docs/work/CRM-038-tasks/design.md` — brief + spec (26 AC, повтори таблицями) + design (API, Zod, модель, сервіс, ізоляція, гонки, план для одного виконавця, матриця AC↔тести, ризики). Нового ADR немає (ADR 0007 застосовано; FK на членство — той самий складений FK із SET NULL).

**Ключові рішення:** статус похідний від `completedAt` (D1–D2); 3 незалежні nullable FK контакт/компанія/угода (D3); `assigneeId` → `memberships(workspace_id, user_id)` `ON DELETE SET NULL (assignee_id)` — вихід члена знімає призначення, дані не видаляються (D4); пре-чек + P2003 → 404 `Assignee not found` для гонки з виходом члена (D6); member CRU, admin+ delete/restore/корзина; сортування `dueAt asc` NULLS LAST; без пріоритету.

**S0 (борг CRM-040):** `moveDealSql`/`restoreDealSql` → `deal = NULL` при неуспішному UPDATE, сервіс перечитує/404; **знайдено новий баг**: restore ∥ restore → 500 (`withRefs([null])`); `withRefs` угод — fallback на видалені стадії/пайплайни для будь-якого стану; minor 3 закрито як прийняте ADR 0007 п. 2; нітпіки.

**Перевірки:** spike на scratch-БД `crm_spike_038` (видалена): Prisma `onDelete: SetNull` + ручний `SET NULL ("assignee_id")` → `db:drift` «No difference», обнулюється лише `assignee_id`; з `NoAction` у схемі drift червоний; Prisma друкує warning (не помилка). Продуктовий код не змінено.

**Ризики:** форма meta P2003 під adapter-pg (перевірити першим); drift сліпий до колонкового списку SET NULL (ловить `schema.int-spec`); warning Prisma при generate.

**NEEDS-INPUT:** немає. Дефолти, змінні до реалізації: D2, D3, D7, D8.

**Next:** @backend-developer — §7 плану (S0 → міграція → код → тести), повні перевірки один раз перед handoff.

## [CRM-038] [@backend-developer] [DONE] — 2026-12-17

**Зроблено (весь план §7, 26 AC):**
- **S0 (борг CRM-040):** `moveDealSql` повертає `deal` лише з `upd` або знімок `d` **тільки для no-op** (угода вже в цільовій стадії), інакше `NULL`; `DealsService.move` при `deal = NULL` перечитує угоду (`findFirst` scoped): немає → 404 `Deal not found`, є → 200 з фактичним рядком. `restoreDealSql`/`restore`: `deal = NULL` при всіх фактах → 404 `Deal not found` (restore ∥ restore більше не 500). `withRefs` угод довантажує видалені стадії/пайплайни для будь-якого стану (параметр `state` прибрано). Нітпіки: JSDoc `DealsService.update` (minor 3 → прийнято ADR 0007 п. 2), `NewDeal.amountMinor`, перенос JSDoc `stages.service.ts`; тест «exclusive waits shared» тепер полить `pg_locks` до `granted = false` замість `sleep(300)`.
- **P2003 під adapter-pg** (перевірено першим, на реальній БД): `meta.driverAdapterError.cause.{originalCode:'23503', constraint.index:'tasks_assignee_fkey'}` — та сама форма, що й P2002 → запасний варіант §9 не потрібен.
- **Міграція** `prisma/migrations/20261217120000_add_tasks/migration.sql` (з `migrate diff … --script`, ручне `ON DELETE SET NULL ("assignee_id")` із коментарем), `Deal @@unique([workspaceId, id])`, модель `Task` + зворотні поля; застосовано до dev і test, клієнт перегенеровано; `db:drift` — «No difference detected».
- **Код:** `src/common/prisma-errors.ts` (`isForeignKeyViolation`: P2003/P2010+23503, ім'я з `constraint.index`), `ContactRef` винесено в `contacts.schemas.ts`, `src/tasks/{constants,schemas,service,controller,module}.ts`, `app.module`. Без raw SQL і транзакцій.
- **Тести:** unit `tasks.schemas.spec` (60), `tasks.service.spec` (31), `prisma-errors.spec` (+3), `deal-statements.spec`/`deals.service.spec` (+5); e2e `tasks.e2e-spec` (44), `tasks-isolation.e2e-spec` (18, T1–T10 + T5 для 4 цілей, у т.ч. multi-актор); int `tasks-concurrency.int-spec` (4: R1, R2, змішаний, контроль), `deals-concurrency` (+3: R3 move∥DELETE, move∥move, restore∥restore), `schema.int-spec` (+7: AC8.1, I2), `migrations.int-spec` оновлено. Helper `test/support/tasks.ts` (`createTask`, `snapshotTasks`, `invariantIT`); `tasks` у TRUNCATE (`db.ts`).
- **Документація:** README «Tasks»; Swagger — 6 маршрутів із Zod-схемами/кодами/описами фільтрів (AC8.2 у `tasks.e2e`).

**Перевірки (один раз наприкінці):** build 0; typecheck 0; lint 0 (без warning); `test` 46 файлів / 1312 тестів зелені; `test:e2e` 43 файли / 972 passed + 1 todo зелені; `db:drift` «No difference detected».

**AC → тест:** за матрицею design §8 (0.1/0.2/0.4 → `deals-concurrency`+`deal-statements.spec`; 0.3 → `deals.service.spec`; 1.x/3.x/2.x/4.x/5.x/8.2 → `tasks.e2e` + schemas/service spec; 4.4/6.x → `tasks-isolation.e2e`; 7.1 → `tasks-concurrency.int`+`prisma-errors.spec`; 8.1 → `schema.int`).

**Відхилення від design (дрібні):**
1. `prisma-fake.spec.ts` («allowRelations lifts _count») оновлено: `Company`/`Deal` отримали to-many `tasks`; «модель лише з to-one» тепер `task`, а не `deal`.
2. `tasks.service.spec`: guard `expectScopedCalls` вимагає `deletedAt` у кожному виклику, а `Membership` не soft-delete → виклики `membership.*` перевіряються окремо (`where.workspaceId`), решта — `expectScopedCalls`.
3. `UpdateTaskBody`/`CreateTaskBody` із `null`-тілом дають «Invalid input: expected object» (як у deals; `prefault` лише для `undefined`) — у unit-тестах не покрито `null`-тіло.
4. Індекс `deals_workspace_id_id_key` додано в очікуваний список індексів `schema.int-spec` (CRM-040).
5. `isForeignKeyViolation` для P2010 додатково вимагає `originalCode === '23503'` (design казав лише про ім'я обмеження).
6. Гонки R1/R2 не доводять, що обидва результати реально трапляються (недетермінізм), лише що жодного іншого немає; ROUNDS = 20.

**Ризики/нотатки:** Prisma друкує warning SetNull при `generate` (очікувано, задокументовано в схемі); ручний `("assignee_id")` drift не бачить — ловить `schema.int-spec`; майбутня міграція, що перегенерує `tasks_assignee_fkey`, мусить його зберегти. `overdue` порівнює з `now()` застосунку (тести з запасом ≥ 1 год). Не комітив/не пушив.

**Next:** @qa-engineer ∥ @code-reviewer.

## [CRM-038] [@qa-engineer] [APPROVED] — 2026-12-17

**Зроблено:** матриця 26 AC → тест із перевіркою реальних асерт-ів ризикових місць (assignee→null, 404 Assignee, me/none, overdue/межі, status↔completedAt, видалена ціль→null, T5, корзина admin+, S0 гонки) — усе покрито. Прогалини закрито `apps/api/test/tasks-qa.e2e-spec.ts` (+6 тестів).
**Перевірки:** 3 файли (свій + `tasks-concurrency` + `deals-concurrency`), 20 passed; oxlint/tsc чисто. Evidence не знімався (економний режим).
**Артефакти:** `qa-report.md`, `tasks-qa.e2e-spec.ts` (не закомічено).
**Ризики:** R1/R2 недетерміновані щодо реалізації обох гілок (прийнято). **Дефектів немає.**
**Next:** @security-reviewer ∥ @code-reviewer; новий файл треба закомітити виконавцю/оркестратору.

## [CRM-038] [@code-reviewer] [APPROVED] — 2026-12-17

**Зроблено:** рев'ю `git diff origin/main...HEAD` @437e582 (код + чекліст security, економний режим) → `docs/work/CRM-038-tasks/code-review.md`; PR #15 review COMMENT (`[APPROVED]`).
**Перевірено:** S0 (`moveDealSql`/`restoreDealSql` під EvalPlanQual — немає застарілих 200 і 500; `withRefs` угод), міграція vs schema (складені FK, ручне `SET NULL ("assignee_id")`, індекси, PG 17), `isForeignKeyViolation` (лише `tasks_assignee_fkey`), ізоляція T1–T10/T5 (усі виклики scoped, membership — за `workspaceId`), фільтри `me`/`none`/`overdue`/вікно, ролі, mass assignment, проекція без N+1 і витоків. `[security]` — знахідок немає.
**Знахідки:** blocker 0, major 0, minor 0, nit 3 — `stages.service.ts:47` JSDoc 202 символи (нітпік CRM-040 не закрито), голий блок `{}` у `DealsService.withRefs`, зайве `f."stageFound"` у `moveDealSql`. Не блокують.
**Перевірки:** тести/сервер не запускав (арбітр — CI). Коміт QA `55ba852` (після рев'юйованого 437e582: лише `tasks-qa.e2e-spec.ts` + документи) не рев'юїв.
**Ризики:** ручний column list у FK має пережити майбутні регенерації міграцій (захищено `schema.int-spec`).
**Next:** оркестратор — коміт/пуш артефактів рев'ю, CI, мердж; нітпіки — за бажанням у тому ж PR або в «Відкладено».

## [CRM-038] [@orchestrator] [APPROVED] — 2026-12-17
QA pass, code+security review APPROVED (0 blocker/major/minor). Nit 1 (довгий JSDoc у `stages.service.ts`) виправлено оркестратором. Nit 2 (голий блок `{}` у `DealsService.withRefs`) і nit 3 (зайве `f."stageFound"` у гілці знімка `moveDealSql`) — відкладено першим кроком CRM-039.
