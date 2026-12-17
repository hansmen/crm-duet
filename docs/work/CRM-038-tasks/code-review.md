# CRM-038 — Code review (+ security, економний режим)

**Рев'юер:** [@code-reviewer] · **PR:** #15 · **head:** 437e582 · **Дифф:** `git diff origin/main...HEAD` (33 файли)
**Вердикт: APPROVE** (лише nit; блокерів/major/minor немає). Тести не запускав — арбітр CI.

## Перевірено
- **S0 угод.** `moveDealSql`: `deal` = `upd` або знімок `d` лише для no-op (`d.stageId = st.id`), інакше NULL → `move` перечитує scoped (`findFirst`): видалено → 404, переміщено іншим → 200 з фактичним рядком. Розібрав EvalPlanQual: move∥DELETE (повторна перевірка `deleted_at IS NULL` → NULL → 404), move∥move в ту саму стадію (`stage_id <> st.id` → NULL → перечитування), move∥move в інші стадії (оновлення застосовується, last-writer-wins). Застарілих 200 немає. `restoreDealSql`: `deal` лише з `upd`; restore∥restore → NULL → 404 (знімок до або після коміту — обидва шляхи 404). `withRefs` угод: видалені стадії/пайплайни довантажуються лише для відсутніх серед активних (0 зайвих запитів зазвичай); 500 лишається тільки для фізично зниклого рядка (неможливо). Тест `pg_locks granted=false` замість `sleep(300)` — добре.
- **Міграція vs schema.prisma.** Колонки/типи/9 індексів збігаються; `deals_workspace_id_id_key` під складений FK; 4 складені FK з `workspace_id`; ручне `ON DELETE SET NULL ("assignee_id")` з коментарем у міграції й у схемі, перевіряється `schema.int-spec` (`pg_get_constraintdef`); PG 17 у compose і CI (потрібно ≥ 15). Індекс `(workspace_id, assignee_id, due_at)` обслуговує і «мої задачі», і SET NULL при видаленні членства.
- **`isForeignKeyViolation`.** Мапить лише `tasks_assignee_fkey` (ім'я з `constraint.index`), P2003 або P2010+23503; інше → rethrow. Використовується тільки в create/update задач.
- **Ізоляція (T1–T10, T5).** Усі Prisma-виклики задач/контактів/компаній/угод — `scoped(ws…)`; `membership.findFirst/findMany` — обидва з `workspaceId: ws` (checkRefs, withRefs). Чужий assignee/ціль → той самий 404, що й невідомий; складені FK роблять міжворкспейсне посилання неможливим навіть при гонці. `findUnique` немає, raw SQL немає.
- **Членство assignee:** пре-чек + FK; гонка з виходом члена → P2003 → 404 `Assignee not found`; після запису — SET NULL у БД. Повернення в воркспейс призначення не відновлює (D4).
- **Фільтри.** `me` → `auth.userId` з `@CurrentAuth()` (не з тіла/ctx); `none` → `null`; `overdue` = `completedAt IS NULL AND dueAt < now()` (час застосунку, задокументовано); `dueAfter` включно / `dueBefore` виключно, `dueAfter > dueBefore` → 400; overdue + вікно через `AND`. Фільтри за ціллю вимагають АКТИВНУ ціль цього воркспейсу (`contact: { is: scoped(ws) }`).
- **Ролі.** list/get/create/PATCH — будь-який член; DELETE/restore — `@MinRole('admin')`; `deleted=only` → 403 у сервісі після Zod.
- **Mass assignment.** Zod `z.object` відкидає `id/workspaceId/status/completedAt/…`; `update` будує `data` лише з whitelist `UPDATABLE`, без spread; `completedAt` — серверний час.
- **Проекція.** `withRefs` — ≤ 4 батч-запити на сторінку (≤ 100 id), без N+1; контакти/компанії/угоди — лише активні цього воркспейсу (видалені/чужі → `null`, id зберігається); `assignee.email` — лише членів цього воркспейсу (як у `GET /members`, доступному будь-якому члену).
- **[security]** Знахідок немає: tenant isolation, authZ на мутаціях, Zod на всіх входах, `escapeLike` у пошуку, ліміт пагінації 100, без секретів/стеків у відповідях. Нових залежностей немає.
- Тести: кожен AC має тест за матрицею design §8; `.only/.skip` немає; гонки R1/R2/R3 — по 20 раундів зі звіркою інваріантів.

## Знахідки
| # | Рівень | Файл:рядок | Суть | Пропозиція |
|---|---|---|---|---|
| 1 | nit | `apps/api/src/pipelines/stages.service.ts:47` | Нітпік CRM-040 «довгий рядок JSDoc» не закрито: перенос лише перемістив його — рядок тепер 202 символи | Перенести по ~120 |
| 2 | nit | `apps/api/src/deals/deals.service.ts` (`withRefs`, блок після `pipelineById`) | Після видалення `if (state === 'deleted')` лишився голий блок `{ … }` | Прибрати дужки |
| 3 | nit | `apps/api/src/deals/deal-statements.ts` (`moveDealSql`, фінальний SELECT) | `f."stageFound" AND` у гілці знімка зайве (порожній `st` дає NULL у порівнянні) | Можна лишити для читабельності |

## Що зроблено добре
- S0 закрито мінімально: NULL-сигнал із SQL + перечитування лише на рідкісному шляху, без нових lock-ів; гонки доведено int-тестами.
- Інваріант «виконавець — поточний член» тримає БД (складений FK + SET NULL з колонкою) — без коду в `MembersService`; ручну правку захищено тестом і коментарями.
- `update` перевіряє існування задачі лише на шляху помилки — коректний порядок 404 без зайвого запиту на щасливому шляху.
