# [CRM-037] Security review — pipelines and stages (PR #13)

- Рецензент: `[@security-reviewer]`, 2026-12-14
- Гілка `feature/CRM-037-deals-pipelines`, head `3e0b3586e4d2432dfeebe410e3704d0e32c8f7fb`, дифф `origin/main...HEAD`
- Вхід: spec/design/log CRM-037, ADR 0006–0009, `docs/work/CRM-036-contacts/security-review.md`

## Зона ураження

Нові маршрути `/v1/workspaces/:workspaceId/pipelines[...]` і `/pipelines/:pipelineId/stages[...]` (12 операцій), raw SQL у `src/pipelines/pipeline-statements.ts` (6 будівників), розширений CTE `WorkspacesService.create`, вкладений create у `AuthService.register`, advisory locks 6037/6137, `isUniqueViolation` з P2010, міграція з backfill, seed.

## Що перевірено і коректно

| Область | Висновок |
|---|---|
| Raw SQL: параметризація | Усі 6 будівників і CTE `WorkspacesService.create` / `insertDefaultPipelines` — `Prisma.sql` / tagged `$executeRaw`; кожне значення (ws, ids, name, масиви назв/типів, `now`, ліміти, `position`) — bind-параметр з явним cast (`::uuid`, `::citext`, `::text[]`, `::stage_type[]`, `::int`, `::timestamptz`). `Prisma.raw` використано лише для трьох константних списків колонок (`STAGE_RETURNING`, `STAGE_COLUMNS`, `PIPELINE_RETURNING`) без даних. `$queryRawUnsafe`/`$executeRawUnsafe` у `src` немає (лише в int-spec для backfill-блоку без параметрів). |
| Raw SQL: фільтр за workspace | Кожне читання і кожен `UPDATE`/`INSERT` має `workspace_id = ${ws}::uuid` і явний стан `deleted_at`. Пайплайн завжди через CTE `pipe` (активний, цього ws); `INSERT INTO stages` іде лише з рядка `gate`, який існує тільки при `pipelineFound`. Додатково складений FK `stages(workspace_id, pipeline_id) → pipelines(workspace_id, id)` унеможливлює стадію під чужим пайплайном навіть при помилці в гейті. Підзапит `stages` у `restorePipelineSql` обчислюється й при `found = false`, але фільтрований ws і відкидається сервісом (404) — витоку немає. |
| Гейти фактів | create/restore пайплайна: ліміт, назва, (create) унікальність назв стадій; create/restore/delete стадії: `pipelineFound`, `stageFound`, ліміт, назва, `notLast`. Видалений або чужий пайплайн → `pipelineFound = false` → жодного запису (T5, BR13). `PATCH` стадії — Prisma `updateManyAndReturn` з `pipeline: { is: scoped(ws) }`. |
| Reorder і оракул | `ok` — одне булеве значення для відсутнього/зайвого/повтореного/чужого/видаленого id; `UPDATE` додатково фільтрує ws+pipeline+active. 400 має фіксований текст без id; 404 пайплайна перевіряється раніше. Через 400 не можна відрізнити чужу стадію від неіснуючої. |
| WorkspacesService.create | `p`/`s` вставляються лише `FROM ws`, тобто під тим самим гейтом ліміту `MAX_OWNED_WORKSPACES` і після `ownedWorkspacesLock`; значення — константи шаблону, параметризовані. |
| Реєстрація | `defaultPipelineNestedCreate()` — лише серверні константи; `RegisterBody` не змінено, тіло запиту в create не потрапляє. Mass assignment неможливий. |
| Mass assignment API | `z.object` відкидає `id`, `workspaceId`, `pipelineId`, `position` (крім create стадії, 0..19), `deletedAt`; `update` стадії складає `data` з whitelist. Відповіді — явні `select`, без `workspaceId`. |
| Advisory locks | Двоаргументна форма `(ns, hashtext(uuid::text))`, простори 6006/6032/6037/6137 унікальні; ключ з канонічного `::uuid::text` (pipe теж lowercase). Кожна транзакція бере ≤ 1 ключ, порядок задокументовано — дедлоку немає. `workspacePipelinesLock` береться з `ctx.workspaceId` (членство перевірене guard-ом) — чужий воркспейс не заблокувати. Колізії `hashtext` (32 біти) між випадковими gen_random_uuid ws — лише рідкісна серіалізація, не цільова атака. Див. minor #2 щодо ключа стадій. |
| Ролі | `@MinRole('admin')` на всіх 10 записувальних маршрутах; корзини — `hasRole(admin)` у сервісі після Zod. Member — лише list/get. |
| Ліміти 10/20 | Під lock + гейт у тому ж операторі на READ COMMITTED (snapshot після lock); Zod додатково обмежує `stages` ≤ 20, `stageIds` ≤ 20, `position` ≤ 19. Активні колекції обмежені. Корзини — ні (major #1). |
| `isUniqueViolation` | P2010 мапиться в 409 лише для точно названих `pipelines_workspace_id_name_active_key` / `stages_workspace_id_pipeline_id_name_active_key`; порушення `stages_..._position_key` та інші — rethrow → 500 без деталей (як у CRM-036). Тест покриває інший індекс і інший код. |
| Відкладене обмеження позицій | `DEFERRABLE INITIALLY IMMEDIATE` — перевірка в кінці оператора; ніде немає `SET CONSTRAINTS ... DEFERRED`, тож щільність/унікальність не можна «відкласти» через API. `CHECK (deleted_at IS NULL) = (position IS NOT NULL) AND position >= 0`. |
| Міграція / backfill | Лише `CREATE TYPE/TABLE/INDEX`, `ADD CONSTRAINT`; жодного `DROP`/`ALTER ... TYPE`. Backfill вставляє тільки для воркспейсів без жодного пайплайна, кожен рядок — свій `workspace_id`; чужі дані не змінюються, повторний прогін нічого не вставляє. FK на workspace — `CASCADE`, stage→pipeline — `NO ACTION` (як ADR 0007). |
| Seed | `insertDefaultPipelines` обмежено `ANY(${ids}::uuid[])` і `NOT EXISTS`; параметризовано. |
| Помилки/логи | Нових логів немає; 404/409/400 — фіксовані тексти. |
| Залежності | `pnpm audit --prod` — No known vulnerabilities found. |

## Знахідки

| # | Severity | Місце | Опис | Сценарій | Рекомендація |
|---|---|---|---|---|---|
| 1 | **major** | `apps/api/src/pipelines/pipelines.service.ts:46-55, 147-160`; `apps/api/src/pipelines/stages.service.ts:53-62`; spec D5 | Корзини `GET /pipelines?deleted=only` і `GET .../stages?deleted=only` без пагінації й без `take`. Spec D5 обґрунтовує це тим, що списки «обмежені лімітами 10/20», але ліміти рахують лише **активні** записи; кількість видалених необмежена (purge/retention немає). Корзина пайплайнів ще й підтягує до 20 активних стадій кожного видаленого пайплайна одним `findMany` з `IN (...)` на всі id. Порівняно з CRM-036 (корзина контактів пагінована, `limit ≤ 100`) — регрес: вартість одного запиту росте лінійно з накопиченим сміттям. | Будь-хто реєструється (owner свого ws; rate limit лише на auth) і циклом робить `POST /pipelines` з 20 стадіями + `DELETE` (2 запити = 21 рядок; або `POST/DELETE` стадії в одному пайплайні). Після ~10^5 циклів один `GET ?deleted=only` змушує API завантажити ~10^5 пайплайнів і ~2·10^6 стадій у пам'ять Node і серіалізувати сотні МБ JSON (або впертися в ліміт параметрів `IN`/`statement_timeout` → 500). Кілька паралельних таких запитів — OOM/блокування event loop спільного процесу, тобто відмова для **всіх** тенантів. | Обмежити корзини так само, як у CRM-036: `PaginationQuery` (`limit ≤ 100`, `offset`) для `deleted=only`, або щонайменше жорсткий `take` (напр. 100 найсвіжіших за `deletedAt desc, id asc`) і задокументувати; для корзини пайплайнів `withStages` тоді отримує ≤ 100 id. Оновити D5/README. Квота/purge видалених — у CRM-035. |
| 2 | minor | `apps/api/src/common/advisory-locks.ts:41-48`; `stages.service.ts` `write()`/`update()` | Ключ `pipelineStagesLock` = `hashtext(pipelineId)` з **path до перевірки належності**; простір ключів спільний для всіх воркспейсів. Атакувальник, що знає UUID чужого пайплайна, з **власного** воркспейсу (`/workspaces/<свій>/pipelines/<чужий>/stages/...`, він там admin) бере той самий ексклюзивний lock; запит закінчується 404, але lock тримається до кінця транзакції. | Колишній член воркспейсу A (id пайплайнів йому відомі) флудить паралельними `PUT .../order` з власного воркспейсу — записи стадій A серіалізуються з його запитами (затримки). У CRM-040 угоди братимуть цей ключ SHARED, тож вплив пошириться на запис угод. Кожне утримання — мілісекунди, потрібна стала висока частота запитів; конфіденційність не порушується (коментар у коді це визнає). | Включити workspace у ключ: `hashtext(${ws}::uuid::text \|\| ':' \|\| ${pipelineId}::uuid::text)` (ws уже перевірений guard-ом), тоді чужий тенант не може влучити в ключ A, окрім випадкової 32-бітної колізії. Узгодити з CRM-040 (shared-ключ угод). Плюс загальний throttling — CRM-035. |
| 3 | nit (carry-over CRM-036 #1) | усі записувальні маршрути pipelines/stages | Немає rate limit на не-auth мутації; кожен `POST /pipelines` — 21 вставка. | Накопичення рядків/навантаження БД з одного акаунта (обмежено своїм тенантом і `statement_timeout`). | Наявний тікет CRM-035 (rate limit + квота записів, включно з видаленими). |

Blocker: 0 · major: 1 · minor: 1 · nit: 1.

## Перевірки

- `pnpm --filter @crm/api exec vitest run src` — 35 файлів, 910 passed.
- `pnpm typecheck` — exit 0; `pnpm --filter @crm/api lint` — exit 0.
- `pnpm audit --prod` — No known vulnerabilities found.
- Ручний огляд: `pipeline-statements.ts`, `pipelines.service.ts`, `stages.service.ts`, контролери, схеми, views, `default-pipeline.ts`, `advisory-locks.ts`, `prisma-errors.ts`, `uuid.ts`, `uuid-or-not-found.pipe.ts`, `workspaces.service.ts`, `auth.service.ts`, `schema.prisma`, `migration.sql`, `seed-data.ts`.
- Не запускались (за інструкцією, паралельно QA): e2e, integration, сервер. Висновки щодо гонок/ізоляції T1–T10 спираються на код і на опис тестів у log.md.

## Вердикт: CHANGES-REQUESTED

Raw SQL, ізоляція воркспейсів, гейти (T5, видалений пайплайн), reorder без оракула, ролі, реєстрація, backfill, seed і мапінг P2010 — коректні. Потрібно виправити major #1 (необмежені корзини як вектор DoS спільного процесу); виправлення невелике (`take`/пагінація). Minor #2 — бажано в цьому PR або явно перенести в CRM-040; nit #3 — у CRM-035.
