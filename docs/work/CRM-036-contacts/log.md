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
