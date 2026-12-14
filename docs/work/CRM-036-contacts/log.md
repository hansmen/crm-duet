# CRM-036 — log

## [CRM-036] [@business-analyst] [DONE] — 2026-12-14

**Що зроблено:**
- Написано `spec.md` контактів: S0 (борг CRM-007) + S1–S8 (create, get, patch, список/фільтри/сортування/пагінація, soft delete, restore/корзина, ізоляція T1–T10 з T5, життєвий цикл зв'язку з компанією), 157 AC, BR1–BR22, erDiagram, ролі, DoR.
- Ключові рішення: `firstName` (обов'язк.) + `lastName`; `jobTitle`; email trim+lowercase, citext, унікальний серед активних у воркспейсі (409 на create/patch/restore, інваріант БД, не read-then-write); `companyId` тільки активна компанія того ж воркспейсу (інакше 404 `Company not found`, формат — 400); видалена компанія → `company: null`, `companyId` зберігається; PATCH `companyId: null` відв'язує; фільтри `q` (імʼя/прізвище/email/повне імʼя), `companyId`, `email`; сортування firstName|lastName|email|createdAt|updatedAt, NULL завжди в кінці; restore при зайнятому email → 409.
- S0: `recordingDelegate`, `guardedPrisma` (Proxy по всіх делегатах), `expectScopedCalls` + самоперевірка; `\uXXXX` замість буквальних невидимих символів (скан знайшов також workspaces.* і normalize-email.spec) з автоматичною перевіркою; фрагмент UpdateCompanyBody у design.md CRM-007.

**Артефакти:** `docs/work/CRM-036-contacts/spec.md`, `docs/team/STATUS.md`.
**Перевірки:** код не змінювався; тести не запускались (лише документація).
**Відкриті питання:** блокуючих (NEEDS-INPUT) немає; D1–D12 — дефолти BA; Q1–Q7 для архітектора (partial unique index + P2002→409, складений FK workspace, notes у списку, NULLS LAST/колація, company без N+1, розбиття PR, місце хелперів S0).
**Наступний крок:** @solution-architect — `design.md`.

## [CRM-036] [@solution-architect] [DONE] — 2026-12-14

**Що зроблено:**
- `design.md`: відповіді на Q1–Q7, API-контракт, Zod-схеми, модель даних і міграція (ТЗ для DB), сервіс і порядок помилок, гонки, мапінг AC → тести, план задач, ризики R1–R12.
- Spike-и S1–S11 (PG 16.15, Prisma 7.10.1 + adapter-pg, scratch-БД видалена): partial unique через `partialIndexes` видно в `db:drift`; P2002 в adapter-pg несе ім'я індексу в `meta.driverAdapterError.cause.constraint.index` (без `meta.target`); складений FK валідний у Prisma, крос-воркспейс → P2003, каскад воркспейсу працює з `NO ACTION`; relation select на записах = неявна транзакція (CRM-027) → відкинуто; NULLS LAST asc іде індексом, desc — top-N Sort; генерована `full_name` ламає drift → `q` через OR + розбиття по пробілах.
- Ключові рішення: `@@unique([workspaceId, email], where: { deletedAt: null }, map: "contacts_workspace_id_email_active_key")`, 409 лише для цього індексу; складений FK `(workspace_id, company_id) → companies(workspace_id, id)` NO ACTION + `Company @@unique([workspaceId, id])`; активність компанії — scoped `findFirst` перед записом, без lock/транзакцій (гонка з soft delete дає лише дозволені AC8.9 результати, без 500); `company {id,name}` — пакетний scoped-lookup `withCompanies` (без N+1, видалені не завантажуються); колація `und-x-icu` для first_name/last_name/email (citext); `notes` у списку лишається; S0 — першими комітами того ж PR; хелпери в `test/support/prisma-fake.ts`, `\uXXXX` — unit-тест `test/unit/source-hygiene.spec.ts`; `Email` переноситься в `src/common/email.ts`.
- ADR 0007 (accepted) — tenant-safe references; ADR 0006 — розділ Amendments.

**Артефакти:** `docs/work/CRM-036-contacts/design.md`, `docs/adr/0007-tenant-safe-references-between-resources.md`, `docs/adr/0006-soft-delete-pattern.md` (amendment), `docs/team/STATUS.md`.
**Перевірки:** продуктовий код не змінювався; spike-и в scratchpad (не в репо).
**Ризики:** форма meta P2002 — внутрішня деталь Prisma (R1); preview `partialIndexes` (R2); `workspaceId_email` unique input без предиката — заборонено (R3); колації не бачить drift → I2 (R4); desc NULLS LAST — Sort (R6); P2003 при паралельному видаленні воркспейсу → CRM-034 (R7).
**Відкриті питання:** NEEDS-INPUT немає. Уточнення спеки: `companyId=` → 400; uuid у тілі/query за правилом pipe (`isUuidShaped`), не `z.uuid()`.
**Наступний крок:** @backend-developer — S0 (крок 1 плану, перші коміти); паралельно/далі @database-engineer — крок 2 (схема + міграція `add_contacts` + I2).

## [CRM-036] [@backend-developer] [DONE] — 2026-12-14
**Зроблено (S0, борг CRM-007; поведінка API не змінювалась, код/схему/міграції контактів не чіпав):**
- `apps/api/test/support/prisma-fake.ts` (NEW): `recordingDelegate(model, results, journal)`, `guardedPrisma(delegates, { allow })`, `expectScopedCalls(calls, ws, label)` за design §7.1. `results` читаються під час виклику (тести компаній змінюють їх після `setup()`).
- `apps/api/test/support/prisma-fake.spec.ts` (NEW, 28 тестів): самоперевірка AC0.4 (без workspaceId, без/`undefined` deletedAt, findUnique/upsert/delete*, create з deletedAt, незаявлений делегат, метод без значення, порожній журнал).
- `apps/api/test/unit/source-hygiene.spec.ts` (NEW, 11 тестів): скан `src/**` (без `generated`) і `test/**` на `\p{Cf}`, `\p{Zs}`≠U+0020, `\p{Zl}`, `\p{Zp}`, `\p{Cc}`≠`\n`/`\t`; самоперевірка сканера. Підхоплюється `vitest.config.ts` (`**/*.spec.ts`), правок конфігів не потрібно.
- `\uXXXX` замість буквальних символів: `src/companies/companies.schemas.spec.ts`, `src/workspaces/workspaces.schemas.spec.ts`, `src/common/normalize-email.spec.ts`, `test/companies.e2e-spec.ts`, `test/workspaces.e2e-spec.ts` (значення після парсингу ті самі).
- `src/companies/companies.service.spec.ts`: `setup()` на `guardedPrisma`, сторож-тест — `expectScopedCalls` для 8 операцій; решта тестів без змін.
- `docs/work/CRM-007-contacts-companies/design.md`: фрагмент `UpdateCompanyBody` = реальний код (`UPDATABLE`, `join` у message).
**Перевірки:** build, typecheck, lint (0 warnings) зелені; unit 692 (було 653, +39; тестів компаній стільки ж); e2e 479 passed + 2 todo (як було). `db:drift` не запускав (схему не чіпав).
**Ризики/нотатки:** нічого не закомічено (за інструкцією оркестратора) — коміти `CRM-036 S0: …` робить оркестратор. Невидимі символи в самих docs/*.md (напр. CRM-007 design §2.2) не скануються — лише `.ts`.
**Наступний крок:** @database-engineer — крок 2 (схема + міграція `add_contacts` + I2).

## [CRM-036] [@database-engineer] [DONE] — 2026-12-14
**Зроблено (крок 2 плану, design §3.4/§8):**
- `apps/api/prisma/schema.prisma`: `previewFeatures += "partialIndexes"`; модель `Contact` (+ коментар: колації вручну, частковий unique з іменем для 409, складений FK/`NoAction`, заборона `workspaceId_email`); `@@unique([workspaceId, email], where: { deletedAt: null }, map: "contacts_workspace_id_email_active_key")`; 5 індексів `(workspace_id, <key>, id)` + `(workspace_id, company_id)`; `Company @@unique([workspaceId, id])` + `contacts`; `Workspace.contacts`.
- Міграція **`20261214025213_add_contacts`**: `prisma migrate dev` у цьому середовищі відмовляється (non-interactive), тому SQL згенеровано `prisma migrate diff --from-config-datasource --to-schema … --script` (dev-БД була на HEAD міграцій) і покладено в нову теку. Вручну: `first_name TEXT COLLATE "und-x-icu" NOT NULL`, `last_name TEXT COLLATE "und-x-icu"`, `email CITEXT COLLATE "und-x-icu"` (до першого застосування). Порядок: `companies_workspace_id_id_key` створюється ДО `contacts_workspace_id_company_id_fkey` (NO ACTION/NO ACTION); є `WHERE ("deleted_at" IS NULL)`; жодних DROP.
- Застосовано до dev (`db:migrate`) і test (`db:test:migrate`); клієнт перегенеровано.
- `test/support/db.ts`: `contacts` у TRUNCATE.
- `test/integration/schema.int-spec.ts`: `describe('contacts (CRM-036, I2)')` (14 тестів): колація/тип на 3 колонках, ICU-сортування, повний набір індексів, UNIQUE + `WHERE (deleted_at IS NULL)`, FK на workspace CASCADE, складений FK (`confdeltype/confupdtype='a'`, колонки, цільовий індекс), 23503 для чужої компанії (create/update), NULL company і soft-deleted компанія OK, hard-delete компанії з контактом → P2003, дублі email (регістр → P2002 з `constraint.index`; інший воркспейс/NULL/видалений OK), restore з зайнятим email → P2002, AC7.18 каскад, дефолти/NOT NULL, `resetDatabase`. Оновлено тест індексів companies (додався `companies_workspace_id_id_key`). `migrations.int-spec.ts`: таблиця `contacts` і два нові FK.
**Перевірки (з кореня):** build, typecheck, lint (0 warn) зелені; `test` 692; `test:e2e` 493 passed + 2 todo (було 479+2: +14); `db:drift` — "No difference detected", exit 0. Нічого не закомічено.
**Ризики:** колації й `DESC NULLS LAST` індекс drift не бачить (закрито лише тестами колацій; desc-індекс не додавався, R6); перевірка на CI-образі `postgres:17-alpine` не виконувалась (локально лише PG 16) — зробить CI на PR; `migrate dev --create-only` недоступний non-interactive (діф-скрипт еквівалентний).
**Наступний крок:** @backend-developer — кроки 3–10 (`email.ts`, `prisma-errors.ts`, схеми, сервіс, контролер, тести).
