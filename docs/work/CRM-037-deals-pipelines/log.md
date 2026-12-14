# CRM-037 — log

## [CRM-037] [@product-manager] [DONE] — 2026-12-14

**Що зроблено:**
- Написано `brief.md` для зрізу 3 з 5 майлстоуну 7 (пайплайни, стадії, угоди).
- Розбиття: **CRM-037** — пайплайни + стадії (M/L); новий **CRM-040** — угоди (L, залежить від CRM-037). У BACKLOG додано рядок CRM-040, оновлено CRM-037, CRM-038 тепер залежить від CRM-040, «наступний вільний ID» = CRM-041.
- Дефолти продукту: дефолтний пайплайн «Sales» (Lead, Qualified, Proposal, Negotiation, Won, Lost) створюється з воркспейсом (і при реєстрації) + backfill існуючих; тип стадії `open|won|lost`, статус угоди похідний від типу стадії; конфігурація воронки admin+, угоди member+ (delete/restore admin+); позиції щільні, reorder повним списком `stageIds` одним оператором/batch; пайплайни й стадії soft-deletable (ADR 0006), стадію/пайплайн з активними угодами видалити не можна (409, перевірку додає CRM-040); сума — ціле в мінорних одиницях + валюта ISO 4217 (обов'язкова при сумі), без конвертації й агрегатів; переміщення угоди — один умовний UPDATE у межах одного пайплайна; історії переміщень немає (CRM-039); ліміти 10 пайплайнів / 20 стадій (дефолт).
- Перший крок CRM-037 (S0): борг CRM-036 — `expectScopedCalls`/`guardedPrisma` мають ловити relation `select`/`include` і вкладені relation-фільтри без `workspaceId`; дрібні nits code review.

**Артефакти:** `docs/work/CRM-037-deals-pipelines/brief.md`, `docs/team/BACKLOG.md`, `docs/team/STATUS.md`.
**Перевірки:** код не змінювався; тести не запускались (лише документація). Гілку не перемикав, не комітив.
**Ризики:** транзакції (CRM-027: reorder, створення воркспейсу з пайплайном — один оператор/batch); гонки позицій стадій; регресія критичного шляху створення воркспейсу/реєстрації; витоки видалених/чужих записів у relation-читаннях (S0); масштаб/переповнення суми.
**Питання до користувача:** NEEDS-INPUT немає; 7 прийнятих дефолтів перелічено в brief.
**Наступний крок:** @business-analyst — spec.md для CRM-037 (CRM-040 — окремий spec пізніше).

## [CRM-037] [@business-analyst] [DONE] — 2026-12-14

**Що зроблено:** `spec.md` для CRM-037 (пайплайни + стадії; угоди — CRM-040): S0 (борг CRM-036: сторож relation select/include/вкладені фільтри/вкладені записи + самоперевірка, nits), S1-S5 пайплайни, S6-S9 стадії (create/позиція, PATCH, reorder, delete/restore/корзина), S10 дефолтний «Sales» (воркспейс, реєстрація, backfill, seed), S11 ізоляція T1-T10 (T5 стадія чужого пайплайна/воркспейсу), S12 гонки, S13 відкладені правила CRM-040.
**Ключові дефолти:** назви унікальні ci серед активних → 409; ліміти 10/20 (409, ліміт перед назвою); restore стадії в кінець; position>n → clamp; reorder: будь-яка розбіжність → 400 `stageIds`; остання стадія не видаляється (409); create пайплайна без `stages` = 6 стадій шаблону; списки без пагінації; updatedAt не змінюється побічними зсувами позицій; backfill за відсутністю будь-яких пайплайнів у воркспейсі.
**Артефакти:** `docs/work/CRM-037-deals-pipelines/spec.md`, `STATUS.md`. Код не змінювався, гілку не перемикав, не комітив.
**Ризики:** атомарність воркспейс+пайплайн+стадії (CRM-027), unique-індекс позицій при reorder, гонки позицій/лімітів, регресія реєстрації.
**NEEDS-INPUT:** немає. **Наступний крок:** @solution-architect (Q1-Q12 у spec).

## [CRM-037] [@solution-architect] [DONE] — 2026-12-14

**Що зроблено:** `design.md` — відповіді Q1–Q12, API-контракт 12 маршрутів (Zod, порядок помилок, Swagger), модель даних для @database-engineer (ручні правки міграції, backfill-блок з маркерами), сервіси з SQL-формами gated CTE, гонки S12, мапінг AC → тести (H/U/E/I), план S0 → DB → BE (14 кроків), ризики R1–R10 і відкинуті альтернативи. ADR 0008 (впорядковані дочірні колекції) і ADR 0009 (дефолтні дані воркспейсу) — accepted.

**Ключові рішення:**
- Позиції: `position NULL` для видаленої стадії + **не-частковий `UNIQUE (workspace_id, pipeline_id, position) DEFERRABLE INITIALLY IMMEDIATE`** + `CHECK (deleted_at IS NULL) = (position IS NOT NULL) AND position >= 0`; reorder/вставка зі зсувом/ущільнення — **один оператор** (частковий unique-індекс ламає перестановку — spike P1).
- Серіалізація: batch `$transaction([advisory lock, gated CTE], ReadCommitted)`; нові простори lock-ів `workspacePipelines` 6037 (create/rename/restore пайплайна) і `pipelineStages` 6137 (усі записи стадій); порядок 6032 → 6006 → 6037 → 6137. Помилки (404/409/400) — з рядка фактів того ж оператора, без другого раунду.
- Дефолтний «Sales»: `POST /workspaces` — +2 CTE в наявному операторі; реєстрація — вкладений Prisma create (`pipelines.create.stages.create`); seed — той самий SQL, що backfill; шаблон один — `src/pipelines/default-pipeline.ts`; backfill — один ідемпотентний оператор у міграції (`NOT EXISTS` будь-якого пайплайна).
- Назви: `citext COLLATE "und-x-icu"` + частковий unique (`partialIndexes`), а не `lower()` (drift не бачить expression-індекс; `lower` під `C` — лише ASCII). `isUniqueViolation` розширити на `P2010` (raw-оператори).
- Один `PipelinesModule`, 2 контролери/2 сервіси; raw SQL — лише в `pipeline-statements.ts` (чисті `Prisma.sql`-будівники); `@@unique([workspaceId, id])` на `Stage` уже зараз (ціль FK угод CRM-040).
- S0: relation-метадані зі `schema.prisma` (парсер у `test/support`), рекурсивний обхід select/include/where/data, `allowRelations` з обґрунтуванням; `expectDeletedInvisible` — опції `paginated`/`getById`.
- Один PR, S0 — перші коміти; restore/корзина в скоупі.

**Spike-и:** PG 16.15, Prisma 7.10.1 + adapter-pg, scratch-БД `crm_spike_037` (створена й **видалена**), клієнт згенеровано в scratchpad (видалено). P1–P17 у design §0: deferrable vs частковий індекс, drift (сліпий до DEFERRABLE/CHECK/колації/expression-індексу), гонки з/без lock-а (без lock-а: 23505, deadlock, ліміт 11/10), CTE воркспейсу з пайплайном, fault injection (AFTER ROW і deferred constraint trigger), вкладений create реєстрації (`tsc` strict OK), форма P2010, citext/ICU на `C.UTF-8`, backfill (ідемпотентний, 50k воркспейсів — 4.8 с). Dev `crm`/`crm_test` не чіпались.

**Артефакти:** `docs/work/CRM-037-deals-pipelines/design.md`, `docs/adr/0008-ordered-child-collections.md`, `docs/adr/0009-default-workspace-data.md`, `docs/team/STATUS.md`, цей лог. Код не змінювався; гілку не перемикав, не комітив.
**Перевірки:** лише spike-и (продуктові гейти не запускались — змін коду немає).
**Ризики:** drift сліпий до ручних обмежень (I2 перевіряє); batch-транзакції на записах воронки (клас CRM-006, закриє CRM-027); raw SQL поза типізацією (U5 + I1/E3); щільність позицій тримають оператори (I1-інваріант після гонок).
**NEEDS-INPUT:** немає.
**Наступний крок:** @backend-developer — S0 (design §8 крок 1), далі @database-engineer (крок 2), потім @backend-developer (кроки 3–13).
