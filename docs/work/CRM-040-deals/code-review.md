# CRM-040 — code review (+ security, економний режим)

**PR #14**, head `c5b0d8a`, diff `origin/main...HEAD` (43 файли). Рецензент: `[@code-reviewer]`. Тести не запускались (виконавець + QA + CI).

## Вердикт: **APPROVE** — blocker 0, major 0, minor 3, nit 3

## Що перевірено (без зауважень)
- **[security] Raw SQL** (`deal-statements.ts`, `pipeline-statements.ts`, `advisory-locks.ts`): кожне значення — параметр `Prisma.sql`; `Prisma.raw` лише для констант (списки колонок, 2 імені lock-функцій); `$queryRawUnsafe` у новому коді немає. Кожен CTE/підзапит по `stages/pipelines/deals/contacts/companies` має `workspace_id = ws` і явний `deleted_at`; гейти — кон'юнкції фактів; `noDeals` у `deleteStageSql`/`deletePipelineSql` у гейті UPDATE.
- **[security] S0 lock-ключ** (`advisory-locks.ts:280-287`): ключ `hashtext(ws||':'||(SELECT … WHERE workspace_id = ws AND id = $id))`; чужий/невідомий id → NULL → strict-функція lock не бере (int-тест через `pg_locks` + «чужий id не чекає»). Три джерела дають один текст ключа на пайплайн. Борг CRM-037 «Відкладено» закрито разом з нітпіками і ADR 0008.
- **Порядок lock-ів / deadlock**: кожна транзакція бере рівно ОДИН advisory-lock (deal create/move/restore — shared; стадії й DELETE пайплайна — exclusive; `workspacePipelinesLock` ніде не поєднується з `pipelineStagesLock`). FK-перевірка вставки угоди бере `KEY SHARE` на stages/contacts, а оновлення стадій/контактів не чіпають ключові колонки → циклу немає. Snapshot оператора після lock-а (READ COMMITTED, batch) ✓. I-D (немає активної угоди у видаленій стадії/пайплайні) — тримається для R1–R4.
- **Міграція vs schema.prisma**: складені FK `(ws, pipeline, stage) → stages(ws, pipeline, id)`, `(ws, contact)`, `(ws, company)` — `NO ACTION` (не `SetNull`, що занулило б `workspace_id`); `workspace` — CASCADE (каскад воркспейсу з `NO ACTION`-FK працює, є тест). Нові unique `stages(ws,pipeline,id)`, `contacts(ws,id)`; індекси ведуться `workspace_id`; 3 CHECK (0..10^15−1, `^[A-Z]{3}$`, пара) перевіряються в `schema.int`.
- **BigInt → JSON**: SQL-шлях — `row_to_json` (JSON-число, < 2^53 за CHECK), запис рядком `::bigint`; Prisma-шлях — `Number()` у `fromPrisma`; PATCH — `BigInt(v)`.
- **Валюта**: Zod regex + `Intl.supportedValuesOf('currency')`, у БД — CHECK форми; пара сума/валюта — Zod + CHECK.
- **[security] Ізоляція T1–T10, T5**: create/PATCH/move/restore з id воркспейсу B → 404 цілі (факти + складені FK як другий рубіж); фільтри з id B → порожня сторінка; e2e покривають multi-actor і колишнього члена.
- **[security] Ролі**: DELETE/restore — `@MinRole('admin')`; корзина — 403 у сервісі після Zod; решта — member (за design). **Mass assignment**: `z.object` відкидає `workspaceId/pipelineId/status/…`; PATCH будує `data` з білого списку `UPDATABLE`, `stageId` у PATCH → 400.
- **Проекція**: `withRefs` — ≤ 4 (+2 у корзині) scoped-запити на сторінку, без N+1; видалений/чужий контакт чи компанія → `null`, ім'я не витікає.
- **Тести гонок**: R1–R5 × 10 з перевіркою обох допустимих гілок та I-D/I1–I6 після кожного раунду; детерміновані «shared∥shared» і «exclusive чекає shared».

Добре зроблено: факти з одного оператора замість read-then-write; сторож statements-спеків (кожна таблиця з `workspace_id`/`deleted_at`, заборона `OR` у гейті); denormalized `pipeline_id` + 3-польовий FK робить «стадія належить пайплайну угоди» інваріантом БД.

## Знахідки
| # | Рівень | Де | Суть | Пропозиція |
|---|---|---|---|---|
| 1 | minor | `deal-statements.ts:466-468` (`moveDealSql`) | Fallback `COALESCE(upd, d)` повертає рядок зі snapshot-а ДО очікування row-lock-а. Гонки: (а) move ∥ DELETE угоди — EPQ відкидає UPDATE (`deleted_at IS NULL`), клієнт отримує **200** з `deletedAt: null` і старою стадією, хоча угода видалена; (б) 2× move в одну стадію — другий отримує 200 зі **старою** `stageId`. Інваріанти не ламаються, але відповідь бреше. | У сервісі: якщо `f.deal.stageId !== b.stageId` (оновлення не відбулось і це не no-op) — перечитати угоду (`get`) або відповісти 404; або тест на (а). |
| 2 | minor | `deals.service.ts:244-283` (`withRefs`) | Проекція читається окремими запитами ПІСЛЯ коміту запису / після `findMany`. Між ними інший користувач може перемістити угоду і видалити стару стадію (або в корзині — відновити стадію між запитом активних і видалених) → `throw new Error('deal reference invariant')` → **500** на легітимний запит. Вузьке вікно, але це 500. | Стадії/пайплайни (обов'язкові посилання) читати одним запитом в обох станах (`OR: [scoped(ws), scoped(ws,'deleted')]`, як у фільтрі `status`) — і менше запитів у корзині, і без 500; або повторити запит один раз перед `Error`. |
| 3 | minor | `deals.service.ts:165-184` (`update`) | Перевірка «контакт/компанія активні» і UPDATE — різні оператори без lock-а: контакт, видалений між ними, буде прив'язаний до угоди. Наслідки обмежені (складений FK не пускає чужий воркспейс; видалений → `null` у view), тому не major. | Перенести перевірку в `where` UPDATE (`contact: { is: scoped(ws) }` неможливе в `updateMany`) — простіше: задокументувати як прийнятий ризик у design (D4) або гейтований CTE, як у create. |
| 4 | nit | `deals-concurrency.int-spec.ts` «exclusive waits for shared» | `setTimeout(300)` не доводить, що DELETE справді чекав: якщо він стартує пізніше за `release()`, тест пройде і без lock-а. | Перед `release()` перевірити в `pg_locks` наявність `granted = false` для класу 6137. |
| 5 | nit | `deal-statements.ts:402` | JSDoc `NewDeal.amountMinor`: «a string keeps the full precision», а тип — `number` (рядком стає в `createDealSql`). | Уточнити коментар. |
| 6 | nit | `stages.service.ts:45-46` | Рядок JSDoc після правки S0 значно довший за решту блоку. | Переформатувати. |

## [security] підсумок
Вразливостей зі сценарієм атаки не знайдено. Знахідки 1–3 — коректність/доступність під гонками, не витік і не обхід ізоляції. Rate limit мутацій — поза скоупом (CRM-035). Нових залежностей немає.
