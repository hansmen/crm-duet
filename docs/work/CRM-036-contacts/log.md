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
