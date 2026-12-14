# CRM-037: QA report

- **QA:** @qa-engineer, 2026-12-14 · гілка `feature/CRM-037-deals-pipelines`, код = `3e0b358` (HEAD `2ae1e72` додає лише docs), PR #13
- **Вердикт: pass** (blocker 0, major 0, minor 0, info 4)

## Матриця AC → тест
Рівні (design §6): H1 `test/support/prisma-fake.spec.ts`, H2 `test/unit/source-hygiene.spec.ts`, U2 `src/pipelines/pipelines.schemas.spec.ts`, U3 `pipelines.service.spec.ts`, U4 `stages.service.spec.ts`, U5 `pipeline-statements.spec.ts`, U6 `default-pipeline.spec.ts`, U7/U8 `workspaces.service.spec.ts`/`auth.service.spec.ts`, E1 `test/pipelines.e2e-spec.ts`, E2 `test/stages.e2e-spec.ts`, E3 `test/pipelines-isolation.e2e-spec.ts`, E4 `test/workspace-routes.e2e-spec.ts`, E5 `workspaces.e2e-spec.ts` + `auth-register.e2e-spec.ts`, I1 `test/integration/pipelines-concurrency.int-spec.ts`, I2 `schema.int-spec.ts`, I3 `migrations.int-spec.ts`, I4 `default-pipeline.int-spec.ts`, I5 `workspace-limit.int-spec.ts`, I6 `seed.int-spec.ts`, **Q** `test/pipelines-qa.e2e-spec.ts` (новий, 31 тест). Прочитано реальні асерти (статуси, повні тіла помилок `{statusCode,error,message}`, знімки `snapshotPipelines/Stages` до/після відмови, інваріанти I1-I6 після кожного сценарію), а не лише назви. Усі 171 AC покрито (AC13.x за скоупом у CRM-040; AC4.8, AC9.15 — майбутнє).

| AC | Тест | Статус |
| --- | --- | --- |
| S0 AC0.1-0.9 (сторож relation, nits CRM-036) | H1, H2, U3/U4 під `guardedPrisma`; unit-гейт: 1041 ≥ 856, e2e 789 ≥ 615 | ✅ |
| S1 AC1.1-1.4, 1.6, 1.7, 1.10-1.13, 1.15 create | E1 «AC1.1…AC1.13», U2, E3 T6/T7 | ✅ |
| AC1.5, 1.8, 1.9 409 назва/ліміт, ліміт → назва | E1 (кирилиця, видалений не рахується), U3 (порядок фактів), **Q «limits»** (ліміт перемагає назву для 4 назв, у т.ч. `ПРОДАЖІ`) | ✅ |
| AC1.14 атомарність | I4 (fault-тригер) | ✅ |
| S2 AC2.1-2.9 читання | E1 «AC2.*», U3 | ✅ |
| S3 AC3.1-3.7 rename | E1 «AC3.*», U3; **Q «names… rename»** (зміна лише регістру власної назви, 409 на чужу, кирилиця) | ✅ |
| S4 AC4.1-4.7 delete (AC4.8 → CRM-040) | E1, **Q «stage routes of a deleted pipeline»** | ✅ |
| S5 AC5.1-5.11 restore/корзина | E1 (round-trip, 409 і стан «лишився видаленим»), U3, **Q «restore at the limit»** (ліміт → назва, після звільнення слота — назва) | ✅ |
| S6 AC6.1-6.8, 6.14-6.16 create стадії | E2 (знімок `updatedAt` зсунутих), U2 | ✅ |
| AC6.9-6.13 409 назва/ліміт 20, 404, ролі | E2, U4, **Q «at 20 stages»** (create з позицією і без, 4 назви, нічого не зсувається; PATCH і reorder працюють; delete+create+restore ≤ 20), **Q** «stage name … Cyrillic» | ✅ |
| S7 AC7.1-7.11 список/PATCH/`order` як id | E2, U2, U4 | ✅ |
| S8 AC8.1-8.3, 8.8, 8.11, 8.12, 8.14 reorder happy | E2 | ✅ |
| AC8.4-8.7, 8.10, 8.13 неповний/зайвий/застарілий/дубльований | E2 (8 розбіжностей → однакове тіло), E3 T5, U2, **Q «reorder»** (5 тестів): застарілий після add / після delete / тієї ж довжини з видаленою стадією / неповний / стадія чужого пайплайна й воркспейсу → один 400; дублікати (в т.ч. регістр uuid, довжина = набору) → 400 `stageIds` без id у тілі; сусідній пайплайн не змінюється; після restore список «до» застарілий | ✅ |
| AC8.9 404 пайплайна | E2, **Q** (пайплайн у корзині + застарілий/чужий список → 404 Pipeline) | ✅ |
| S9 AC9.1-9.2, 9.4-9.14 delete/restore стадій | E2 (ущільнення першої/середньої/останньої), U4; **Q «positions stay dense»** (delete 3 стадій, restore у іншому порядку → кінець, вставка на позицію й clamp, 4 цикли delete→restore, корзина `position: null`) | ✅ |
| AC9.3 остання стадія | E2, **Q «last stage»** (2 з 3 через API → 409 → restore → знову працює; member 403 і стороння 404 перед 409; owner = admin) | ✅ |
| S10 AC10.1, 10.2, 10.6, 10.7 | E5 (`workspaces.e2e` «default pipeline», `auth-register` «AC10.2»), U7, U8, **Q «default Sales»** (реєстрація + другий воркспейс: по одному Sales із 6 стадіями, 14 різних id, 0 перехресних) | ✅ |
| AC10.3-10.5, 10.13 атомарність, ліміт воркспейсів, один шаблон | I4, I5, U6 | ✅ |
| AC10.8-10.12 backfill, seed, drift | I3, I6, `pnpm db:drift` (No difference) | ✅ |
| S11 AC11.1-11.8, 11.10-11.18 T1-T10 | E3 (знімки A і B, 12 маршрутів) | ✅ |
| AC11.9, 11.22 БД-інваріант, cascade | I2, E3 `afterAll` + `invariantViolations` після кожного тесту | ✅ |
| AC11.11 ролі | E3 T7; **Q «roles»** (member: 9 записувальних маршрутів 403 і БД без змін, 3 читання 200, корзина 403; admin і owner проходять весь цикл) | ✅ |
| AC11.14 однаковий 404 | E3 T10; **Q «one 404»**: 6 видів поганого `pipelineId` × 10 маршрутів → рівно одне тіло; `stageId` (чужий/іншого пайплайна/видалений/невалідний) × patch/delete/restore → одне тіло | ✅ |
| AC11.19-11.21 сторожі | E4, E1 `/docs-json` (12 операцій), `expectDeletedInvisible` E1/E2, U3-U5 | ✅ |
| S12 AC12.1-12.17 гонки | I1 (17 тестів, цикли ROUNDS) | ✅ |

## Додані тести (`apps/api/test/pipelines-qa.e2e-spec.ts`, 31, детерміновані, кожен готує дані сам; I1-I6 після кожного)
1. **reorder** (5): один однаковий 400 для 6 видів застарілих/неповних/чужих списків; дублікати; атомарність і сусідній пайплайн; restore робить список застарілим; пайплайн у корзині → 404.
2. **щільність позицій** (3): delete/restore/insert-послідовності, цикли, pipeline delete+restore.
3. **ліміти 10/20 і порядок «ліміт → назва»** (5): create, restore, PATCH/reorder на межі, 20 стадій у `POST /pipelines` ок / 21 → 400.
4. **назви без регістру** (9 = 4 пари × pipeline/stage + «схожа літера не конфліктує»): кирилиця (`Продажі/ПРОДАЖІ`, `ґанок Їжак/Ґанок їжак`, `№`), латиниця з діакритикою; create, PATCH, restore. Закрито слабкий асерт E2 AC6.9 (`create(...).catch(() => undefined)` для «вільно в іншому пайплайні» нічого не перевіряв).
5. **остання стадія** (2), **дефолтний Sales** (2), **ролі** (1), **однаковий 404** (3, зокрема всі 10 маршрутів стадій видаленого пайплайна → `Pipeline not found`, включно з корзиною й restore видаленої стадії), **формат помилки + `Cache-Control: no-store`** (1).

## Дефекти
Blocker/major/minor: немає. Спостереження (info):
- **I1.** Дубльований `stageIds` дає 400 з іншим повідомленням (`stageIds: must not contain duplicates`, схема), ніж застарілий/неповний/чужий (`must list every active stage … reload`, сервіс). AC8.6 вимагає лише 400 `stageIds`; оракула існування немає (id не повертаються). Лишено як є; зафіксовано в Q.
- **I2.** Слабкий асерт у E2 AC6.9 (див. вище) — закрито Q, правка існуючого файлу не потрібна.
- **I3.** Лог e2e містить очікувані `WARN` (reuse refresh token) і `ERROR` від `AllExceptionsFilter` на fault-injection — не збої.
- **I4.** `postgres:17` (CI) локально не перевірявся — лише PG 16 (як зазначив design).

## Результати команд (корінь репозиторію, `.../scratchpad/q37-*.log`)
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ exit 0 (prisma generate + nest build) |
| `pnpm typecheck` | ✅ exit 0 |
| `pnpm lint` | ✅ exit 0, 0 попереджень |
| `pnpm test` | ✅ 39 файлів, **1041** тест |
| `pnpm test:e2e` | ✅ 36 файлів, **789 passed**, 1 todo (наявний `workspace-members-isolation` T5, CRM-033) — включно з 31 новим Q і всіма `*.int-spec.ts` |
| `pnpm db:drift` | ✅ No difference detected |
| `pipelines-concurrency.int-spec.ts` ×3 поспіль | ✅ 17/17, 17/17, 17/17 (≈5.4 с кожен) |

## Evidence
Зібраний API (`node dist/main.js`, :3100) проти dev-БД `crm`, Origin `http://localhost:5173` на всіх викликах, нові користувачі `qa+o.crm037@example.test` (owner) і `qa+m.crm037@example.test` (member через INSERT), токени замасковано (`access_token=eyJhbG…[masked 248 chars]`), пароль у psql — `PGPASSWORD=***`. Усі 12 скріншотів переглянуто, усі відповідають заявленому. Гілка `evidence`, коміт `71ac8c8`: `https://github.com/hansmen/crm-duet/tree/evidence/CRM-037`.

| Файл | AC / що показує |
| --- | --- |
| `00-setup.png` | реєстрація owner і member (201, cookies замасковано), membership INSERT |
| `01-default-sales.png` | AC10.2: у новому воркспейсі рівно один «Sales», 6 стадій Lead/Qualified/Proposal/Negotiation/Won/Lost, позиції 0..5 |
| `02-create-pipeline.png` | AC1.1: «Support» з власними стадіями; «Продажі» без `stages` → 6 стадій за замовчуванням |
| `03-add-stage-at-position.png` | AC6.2: «Demo» на позицію 1 → решта зсунулась, 0..6 без дір |
| `04-reorder.png` | AC8.1: `PUT /stages/order`, 200, позиції в новому порядку |
| `05-stale-reorder-400.png` | AC8.10 / AC8.6: застарілий список → 400 `stageIds … reload the stages and retry`; дублікат → 400 `must not contain duplicates` |
| `06-duplicate-409.png` | AC6.9, AC1.5: `won`, `SALES`, `ПРОДАЖІ` → 409 |
| `07-delete-stage-compaction.png` | AC9.1: DELETE 204 → позиції 0..6 ущільнено |
| `08-restore-to-end.png` | AC9.7: restore → позиція 7 (кінець), корзина порожня |
| `09-member-403.png` | AC9.3: остання стадія → 409; member: GET stages 200, PATCH стадії / POST пайплайна / корзина → 403 |
| `10-db-state.png` | T1/T10: чужий воркспейс → 404 Workspace not found; стан БД: позиції 0..n-1 |
| `90-swagger-ui.png` | Swagger: розділи `pipelines` (6 операцій) і `stages` (6 операцій, включно з `PUT …/stages/order`), описи 409/400 |

Тестові дані з dev-БД (`qa+…crm037@…`, їхні 2 воркспейси, пайплайни/стадії) видалено (перед і після зйомки; залишились 4 чужі воркспейси, 4 пайплайни, 24 стадії); сервер :3100 зупинено.

## Рекомендація
`pass` → наступний крок `security-reviewer` ∥ `code-reviewer` (обидва вже IN-PROGRESS). Новий файл `pipelines-qa.e2e-spec.ts` і цей звіт у гілку не закомічено (інструкція) — потрібен коміт оркестратора.
