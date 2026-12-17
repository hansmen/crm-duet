# CRM-038 — QA report ([@qa-engineer], 2026-12-17, head 437e582, економний режим)

**Вердикт: pass (APPROVED).** Дефектів немає. Evidence не знімався (лише на майлстоуні); повний набір — виконавець, арбітр — CI.

## Матриця AC → тест (перевірено реальні асерти)
| AC | Тест | Статус |
| --- | --- | --- |
| 0.1 move∥DELETE / move∥move; 0.2 restore∥restore | `deals-concurrency.int` R3 ×3 (200 з цільовою стадією або 404; рівно один 200 + один 404) | ✔ |
| 0.3 / 0.4 | `deals.service.spec`, `deal-statements.spec` (unit) | ✔ |
| 1.1–1.5 | `tasks.e2e` S1 (+ `it.each` 19 невалідних тіл, порядок 404 Contact→Company→Deal→Assignee, T6) | ✔ |
| 2.1–2.5 | `tasks.e2e` S2: `assigneeId=me/none/uuid/чужий`, overdue, межі dueAfter `>=` / dueBefore `<` + зсуви, сорт NULLS LAST, видалена ціль → null і назад | ✔ |
| 3.1–3.3 | `tasks.e2e` S3: `status` ↔ `completedAt` (done/open/повторне done/ігнор `completedAt`), 404 цілі без змін, невідома задача перемагає | ✔ |
| 4.1–4.4 | `tasks.e2e` S4 + `tasks-isolation` T7 (member 403, admin/owner ok, 403 після Zod) | ✔ |
| 5.1–5.2 | `tasks.e2e` S5: assignee → null (активні й корзина, `updatedAt` без змін, повторне приєднання не повертає), `/members/me` | ✔ |
| 6.1–6.2 | `tasks-isolation` T1–T10 + T5 (contact/company/deal/assignee чужого WS, актор-член обох) | ✔ |
| 7.1 | `tasks-concurrency.int` R1, R2, змішаний, контроль + I-T | ✔ |
| 8.1 / 8.2 | `schema.int-spec`, `tasks.e2e` Swagger | ✔ |

## Додано: `apps/api/test/tasks-qa.e2e-spec.ts` — 6 тестів
Валідні межі (title 200, description 5000, роки 1900/2999); формат помилки 400/403/404 + `no-store` на всіх 5 успішних маршрутах; 400 перед 403 для `deleted=only&limit=0`; `assigneeId: null` у PATCH, restore задачі з колишнім виконавцем + колишній член → 404 `Assignee not found`; overdue (−5 с / +60 с, reopen done → знову overdue); PATCH видаленої задачі → 404, restore активної → 404.

## Запуск (лише свій файл + 2 int гонок, e2e-конфіг)
`tasks-qa.e2e-spec`, `tasks-concurrency.int-spec`, `deals-concurrency.int-spec`: 3 файли, **20 passed**. oxlint і `tsc --noEmit` — чисто.

## Зауваження (не дефекти, S4)
- R1/R2 не доводять, що трапляються обидва результати (недетерміновано) — прийнято; перевіряється заборона 500 та інваріант.
- Prettier не дотримується в test/* (як у наявних файлах) — не блокер.

Next: `security-reviewer` ∥ `code-reviewer`.
