# CRM-039 — журнал

## [CRM-039] [@solution-architect] [DONE] — 2026-12-17

**Зроблено:** brief + spec (30 AC) + design в одному документі; ADR 0010 (курсорна пагінація). Spike на PG 17
(scratch-БД `crm_spike_039`, видалена): `FOR UPDATE` у CTE `d` дає свіжу «стадію до» при move ∥ move і 404 при move ∥ delete;
CHECK розміру payload працює.
**Ключові рішення:** активність = нотатка або подія угоди (`deal_created`, `deal_stage_changed`), подія пишеться тим самим
SQL-оператором (CTE `INSERT … FROM ins/upd`), без транзакцій і outbox; таблиця `activities` з `workspace_id`, 3 складені
nullable FK + CHECK ≥ 1 цілі, `type` enum, `body` (нотатки) / `payload jsonb ≤ 2048 Б` (події), `author_id → users SET NULL`;
нотатки: створює member, редагує лише автор, видаляє автор або admin+, soft delete + корзина/restore admin+; системні
події незмінні (409); стрічка `GET /activities?<рівно одна ціль>` з курсором `(createdAt,id)` без підпису.
Події задач/полів, delete/restore угод, backfill — поза скоупом (аудит M9).
**Артефакти:** `docs/work/CRM-039-activity/design.md`, `docs/adr/0010-cursor-pagination.md`.
**Перевірки:** лише spike SQL; продуктовий код не змінювався, не комітив.
**Ризики:** Prisma `lt` на uuid у keyset (fallback `$queryRaw`); FK події в одному CTE з INSERT угоди — перевірити першим;
CHECK-и сліпі для drift (`schema.int-spec`); скоуп M/L — S3 відокремлюваний.
**NEEDS-INPUT:** немає; змінювані дефолти D1, D6, D11, D12.
**Next:** @backend-developer — план §7 (S0 → міграція → код → тести).

## [CRM-039] [@backend-developer] [DONE] — 2026-12-17

**Зроблено (план §7, 30 AC):**
- **S0:** голий блок у `DealsService.withRefs` → приватний `addDeletedStagesAndPipelines`; з `moveDealSql` прибрано зайве `f."stageFound"` у гілці знімка (AC0.1–0.2).
- **Міграція** `20261217140000_add_activities` (SQL з `migrate diff --from-config-datasource --to-schema --script`, без DROP): enum `activity_type`, таблиця `activities`, 3 індекси стрічки `(workspace_id, <target>_id, created_at, id)`, 3 складені FK NO ACTION + FK автора SET NULL; **ручні CHECK**: `activities_target_check`, `activities_kind_check`, `activities_payload_check`. Застосовано до dev і test, клієнт перегенеровано, `db:drift` — No difference. `activities` додано до TRUNCATE (`test/support/db.ts`).
- **Код:** `src/common/cursor.ts` (CursorQuery, encode/decode, sliceCursorPage, cursorPageOf), `src/common/target-refs.ts` (спільне завантаження contact/company/deal-рефів; використано й у tasks без зміни поведінки), `DealRef` винесено в `deals.schemas.ts`; `src/activities/*` (schemas, constants, statements, service, controller, module; підключено в `app.module`); `createDealSql`/`moveDealSql` пишуть подію CTE `ev`, `move` читає угоду `FOR UPDATE`, `DealsService.create/move` і контролер приймають актора.
- **Тести:** unit — `cursor.spec` 37, `activities.schemas.spec` 39, `activities.service.spec` 31, `activity-statements.spec` 6, `deal-statements.spec` (+події, AC0.2), `deals.service.spec` оновлено; e2e — `activities.e2e-spec` 40, `activities-isolation.e2e-spec` 18 (T1–T10, T5 з multi-актором, курсор з B у A); int — `activities-concurrency.int-spec` 9 (R1–R3, I-A «рівно одна `deal_created` на угоду», FK події в одному CTE з INSERT угоди), `schema.int-spec` блок `activities` (AC6.2, 9 кейсів з it.each), `migrations.int-spec` оновлено. Наявні e2e/int угод/задач: перед `deal.deleteMany` додано `activity.deleteMany` (FK подій).
- README розділ «Activity», Swagger (5 маршрутів, опис курсора і правила «рівно одна ціль»; перевіряє `activities.e2e`).

**Перевірки (один раз, наприкінці):** build ✔, typecheck ✔, lint ✔ (exit 0), `pnpm test` 1428/1428 (50 файлів), `test:e2e` 1059 passed + 1 todo (47 файлів; після цього змінено лише `prisma-fake.spec`, юніт-набір перезапущено зеленим), `db:drift` ✔.

**Відхилення від design (окремо):**
1. **Стрічка — `$queryRaw`, а не Prisma `findMany`** (design §9 передбачав fallback). EXPLAIN на 10 000 рядків: `OR`-форма keyset — лише `Filter` (backward-скан читає й відкидає 4 999 рядків до курсору, O(offset)); row-comparison `(created_at, id) < (t, i)` — `Index Cond`. Тому `feedSql` у `src/activities/activity-statements.ts` (всі значення параметрами, `workspace_id` + стан `deleted_at` у обох таблицях, ціль активна). Звідси: `keysetWhere` з ADR/design не існує (видалено як мертвий код), а **ADR 0010 п. 5 і «Consequences» поправлено** (з вимірюванням). Ризик «Prisma `lt` на `@db.Uuid`» сам по собі ок (Prisma шле `id < $5`), проблема лише в плані.
2. Пошук подій стадії «до» в `moveDealSql`: окремий CTE `fst` (UNION ALL активних і видалених стадій, щоб кожне читання називало стан `deleted_at`, як вимагає `deal-statements.spec`), а не підзапит у `ev`.
3. `upd` у move: `UPDATE … FROM st, facts f, d WHERE deals.id = d.id` (id береться з заблокованого `d`); `RETURNING` не змінено (без `fromStageId` у JSON угоди); подія читає «стадію до» з `d`/`fst`.
4. `explain` (помилковий шлях) бачить також `authorId`: якщо нотатка є й викликач мав право її змінити (гонка delete→restore між оператором і explain), відповідь **404**, а не 403 — знайдено int-тестом R3.
5. `activities.service` читає стрічку raw, тому в `guardedPrisma`-тесті стрічки перевіряється текст SQL (`feedSqlOf`), а `expectScopedCalls` — для решти викликів. `test/support/prisma-fake.spec.ts` оновлено (у `Company` з'явилась to-many `activities`).
6. У `activities.e2e` AC2.5: «порядок 404→409→403» перевірено на 404-vs-400 (malformed id раніше за тіло) і 409-vs-403 для події; валідне UUID з порожнім тілом дає 400 до сервісу (це поведінка pipe, як у задач).

**Ризики / нотатки для QA і ревʼю:** CHECK-и невидимі для drift (захищені `schema.int-spec`); пізній коміт зі старішим `created_at` не видно на вже прочитаній сторінці (ADR 0010 п. 8, прийнято); `FOR UPDATE` у move подовжує очікування при паралельних PATCH тієї ж угоди, дедлоків немає (R1/R2 ×10 зелені). Вкладений `activities`-describe у `schema.int-spec` стоїть усередині describe угод (як і блок tasks) — косметика.
**Не комітив, не пушив.** **Next:** @qa-engineer ∥ @code-reviewer.

## [CRM-039] [@code-reviewer] [APPROVED] — 2026-12-17

**Зроблено:** рев'ю диффу `origin/main...HEAD` (head `b097cc8`) + security-чекліст (економний режим): `feedSql`, події в
`createDealSql`/`moveDealSql` (`FOR UPDATE`, рівно одна подія, «стадія до», deadlock), курсор, міграція vs schema, права
нотаток/`explain` (відхилення №4), payload ≤ 2048, T1–T10/T5, mass assignment, `target-refs.ts`. Поправку ADR 0010 п. 5
(відхилення №1) визнано коректною й обґрунтованою.
**Артефакти:** `docs/work/CRM-039-activity/code-review.md`; PR #16 review COMMENT.
**Перевірки:** лише читання коду; тести/сервер не запускав (арбітр — CI).
**Знахідки:** blocker/major — немає; minor 1 (кошик `deleted=only` без `deleted_at` в індексі), nit 2 (JSDoc «No raw SQL»,
TOCTOU createNote — прийнятно). `[security]` знахідок немає.
**Ризики:** ті самі, що в log бекенду (CHECK-и сліпі для drift; пізній коміт за ADR 0010 п. 8).
**Next:** @orchestrator — злиття після зеленого CI і QA; minor/nit — на розсуд (можна follow-up).

## [CRM-039] [@qa-engineer] [APPROVED] — 2026-12-17

**Зроблено:** матриця 30 AC (всі покриті), перевірка ризикових місць; нові `apps/api/test/activities-qa.e2e-spec.ts` (5 тестів); запущено лише його + `activities-concurrency.int-spec` → 14/14. Evidence M7 (9 скріншотів + Swagger) у гілці `evidence`, `CRM-039-M7/` (коміт 45763e2); дані `qa+…crm039@…` з dev-БД видалено, сервер :3100 зупинено.
**Артефакти:** `docs/work/CRM-039-activity/qa-report.md`, `activities-qa.e2e-spec.ts` (не закомічено).
**Дефекти:** немає. **Ризики:** без змін (див. log backend-developer). Курсор приймає лише роки 1900–2999 (за задумом).
**Next:** @code-reviewer ∥ @security-reviewer.

## [CRM-039] [@tech-writer] [DONE] — 2026-12-17

**Зроблено:** оновлено `PROJECT_STATUS.md` (англійською) для кінця M7: Last updated, Current milestone (M7 complete з CRM-039, next M8), Completed (CRM-023, CRM-006, CRM-032, CRM-007, CRM-036, CRM-037, CRM-040, CRM-038, CRM-039 з посиланнями на ADR 0003–0010), Verification (лише цифри з log/qa-report), Current limitations (актуалізовано: CRM-035, CRM-027, CRM-031, ADR 0010 п. 8, minor кошика), Next steps (синхронно з BACKLOG). README не змінювався: команди/ENV не змінились, розділ Activity уже є. BACKLOG не змінювався (статус веде оркестратор). Swagger перевірено в тестах `activities.e2e`.
**Артефакти:** `PROJECT_STATUS.md`, `docs/team/STATUS.md` (IN-PROGRESS + DONE), цей блок.
**Перевірки:** лише читання джерел і `gh api` для статусу CI; тести не запускав (економний режим, цифри з log бекенду та QA).
**Знахідка:** CI на PR #16 НЕ зелений: прогін на `b097cc8` скасовано, на поточному head `bba099a` — in_progress. У Verification записано як є.
**Ризики:** немає нових; див. Current limitations.
**Next:** @orchestrator — дочекатися зеленого CI на `bba099a`, потім злиття PR #16 і статус CRM-039 у BACKLOG.
