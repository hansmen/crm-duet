# CRM-032 — log

2026-12-13 20:34 | [CRM-032] [@orchestrator] [IN-PROGRESS] Старт після merge PR #8. Зріз 2 з 2 воркспейсів.

## [CRM-032] [@solution-architect] [DONE] — 2026-12-13 20:41

**Що зроблено:**
- design.md з розділами Brief і Acceptance criteria (M): 5 stories, AC1.1–AC5.3, контракт трьох маршрутів (GET list / PATCH role / DELETE member, вихід = DELETE …/members/me через аліас me в одному handler-і), матриця прав, інваріант «≥ 1 owner», ліміт owned при підвищенні до owner (security #5), PII email, enumeration, T1–T10, план з 10 кроків.
- Спайки S1–S5 на PostgreSQL 16.15 (scratch-БД видалена): умовний SQL без lock-а дає 0 owner-ів (S1); batch [advisory lock W → CTE] тримає інваріант (S2); CTE з фактами розрізняє 204/403/404/409 одним запитом (S3, S4); підвищення одного користувача у двох W без lock-а ліміту протікає (3 > 2), з lock-ом — рівно 2 (S5).
- ADR 0005 (accepted): пагінація limit/offset + конверт { items, total, limit, offset } — перша пагінація в проєкті.

**Ключові рішення:**
- PATCH лише owner; admin видаляє лише member-ів; member — список і вихід; owner-и рівні; самопониження owner-а дозволене, якщо є ще owner; останній owner (понизити себе/вийти) → 409.
- Мутації: batch-транзакція ReadCommitted [lock(6032, W) → (lock(6006, target) лише для role=owner) → один CTE], без interactive-транзакцій; порядок lock-ів workspaceMembers → ownedWorkspaces; ключ hashtext(id::uuid::text). Викликач перевіряється повторно під lock-ом.
- Неіснуючий / не-член / невалідний userId → однаковий 404 Member not found (UuidOrNotFoundPipe, перевикористовний для CRM-007). Сесії видаленого не відкликаються — наступний запит → 404 guard-а.
- email у списку бачать усі члени. Міграції немає.

**Артефакти:**
- docs/work/CRM-032-members/design.md — дизайн з Brief/AC
- docs/adr/0005-list-pagination-offset-envelope.md — ADR пагінації

**Перевірки:**
| Команда | Результат |
| --- | --- |
| спайки psql S1–S5 | ✅ очікувані результати (див. design.md) |
| pnpm build/typecheck/lint/test/test:e2e | ⏭ not run — код не змінювався (лише docs) |

**Відкриті питання / ризики:**
- Q1–Q3 користувачу (не блокують, дефолти прийняті): чи можуть admin-и змінювати ролі (ні); email видно всім членам (так); owner може прибрати іншого owner-а (так).
- Правила прав у SQL і в decide* можуть розійтись — drift-гілка → 500 + повна матриця в int-тесті.
- Каскадне видалення користувача-єдиного owner-а (майбутнє видалення акаунтів / CRM-034).
- Індекс (workspace_id, created_at, id) для пагінації — переглянути в CRM-033.

**Наступний крок:** @backend-developer — реалізувати design.md §8 (DB-етап skipped: міграції немає); далі QA ∥ security ∥ code review.
