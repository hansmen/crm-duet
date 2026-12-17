## [CRM-038] [@solution-architect] [DONE] — 2026-12-17

**Зроблено:** `docs/work/CRM-038-tasks/design.md` — brief + spec (26 AC, повтори таблицями) + design (API, Zod, модель, сервіс, ізоляція, гонки, план для одного виконавця, матриця AC↔тести, ризики). Нового ADR немає (ADR 0007 застосовано; FK на членство — той самий складений FK із SET NULL).

**Ключові рішення:** статус похідний від `completedAt` (D1–D2); 3 незалежні nullable FK контакт/компанія/угода (D3); `assigneeId` → `memberships(workspace_id, user_id)` `ON DELETE SET NULL (assignee_id)` — вихід члена знімає призначення, дані не видаляються (D4); пре-чек + P2003 → 404 `Assignee not found` для гонки з виходом члена (D6); member CRU, admin+ delete/restore/корзина; сортування `dueAt asc` NULLS LAST; без пріоритету.

**S0 (борг CRM-040):** `moveDealSql`/`restoreDealSql` → `deal = NULL` при неуспішному UPDATE, сервіс перечитує/404; **знайдено новий баг**: restore ∥ restore → 500 (`withRefs([null])`); `withRefs` угод — fallback на видалені стадії/пайплайни для будь-якого стану; minor 3 закрито як прийняте ADR 0007 п. 2; нітпіки.

**Перевірки:** spike на scratch-БД `crm_spike_038` (видалена): Prisma `onDelete: SetNull` + ручний `SET NULL ("assignee_id")` → `db:drift` «No difference», обнулюється лише `assignee_id`; з `NoAction` у схемі drift червоний; Prisma друкує warning (не помилка). Продуктовий код не змінено.

**Ризики:** форма meta P2003 під adapter-pg (перевірити першим); drift сліпий до колонкового списку SET NULL (ловить `schema.int-spec`); warning Prisma при generate.

**NEEDS-INPUT:** немає. Дефолти, змінні до реалізації: D2, D3, D7, D8.

**Next:** @backend-developer — §7 плану (S0 → міграція → код → тести), повні перевірки один раз перед handoff.
