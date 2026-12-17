# CRM-038 — Handoff

[CRM-038] [@orchestrator] [MERGED] — PR #15, merge commit 2d9f78d (milestone 7, slice 4: tasks). Lean mode.

## Що зроблено
- S0 (борг CRM-040): `moveDealSql` не повертає застарілий знімок (сервіс перечитує → актуальний рядок або 404); restore ∥ restore → 404 замість 500; `withRefs` угод довантажує видалені стадії/пайплайни в будь-якому стані.
- Міграція `20261217120000_add_tasks`: складені FK на contacts/companies/deals (ADR 0007) і `(workspace_id, assignee_id) → memberships ON DELETE SET NULL ("assignee_id")`; `deals @@unique([workspaceId, id])`.
- Ресурс `tasks`: CRUD, статус похідний від `completedAt` (`status: done|open` у PATCH), фільтри `assigneeId=me|none|uuid`, status, overdue, dueAfter/dueBefore, ціль, `q`; сортування за `dueAt` (NULL в кінці), пагінація ADR 0005; soft delete/restore/корзина admin+.
- `isForeignKeyViolation`: P2003/P2010 лише для `tasks_assignee_fkey` → 404 `Assignee not found` (гонка «призначення ∥ вихід члена»).

## Маршрут (M, економний режим)
architect (spec + design, 26 AC) → backend (S0 + міграція + код + тести, один повний прогін) → QA (pass, +6 тестів) ∥ code+security review (APPROVED, 3 nit) → merge.

## Перевірки
build, typecheck, lint, test 1312, test:e2e 972 (+1 todo) у виконавця; QA-файл і гонки 20/20; CI зелений.

## Відкладено → перший крок CRM-039
Nit 2 (голий блок у `DealsService.withRefs`), nit 3 (зайве `f."stageFound"` у `moveDealSql`). Ризик: майбутня міграція, що перегенерує `tasks_assignee_fkey`, мусить зберегти `SET NULL ("assignee_id")` (ловить `schema.int-spec`).
