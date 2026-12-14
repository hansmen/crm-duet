# CRM-032 — Handoff

[CRM-032] [@orchestrator] [MERGED] — PR #9 (milestone 6 completed)

## Що зроблено
- `GET /v1/workspaces/:workspaceId/members` — `{ items, total, limit, offset }` (ADR 0005: offset-пагінація і конверт для всіх списків; `pageOf()` у `common/pagination.ts`).
- `PATCH …/members/:userId` (owner) — зміна ролі; `DELETE …/members/:userId` — видалення; `me` — вихід/самопониження.
- Права: owner-и рівні; admin видаляє лише member-ів; member — список і вихід; останній owner не може піти чи понизитись (409); недостатні права перевіряються раніше за інваріант (403).
- Batch ReadCommitted: lock воркспейсу → lock ліміту owned цілі (при підвищенні до owner) → один CTE з колонкою `verdict`, яка є і умовою мутації, і відповіддю; TS лише мапить вердикт.
- `UuidOrNotFoundPipe`: невідомий/не-член/невалідний → однаковий 404 `Member not found`.
- T1–T10 для нового ресурсу; сторож маршрутів покриває нові маршрути. Без міграції й нових залежностей.

## Маршрут (M + security)
architect (design + ADR 0005) → backend → security (APPROVED) ∥ code review (APPROVED, 7 minor) ∥ QA (PASS + evidence; перерваний лімітом і відновлений) → раунд виправлень → re-review (APPROVED ×2) → merge.

## Перевірки
build, typecheck, lint, test 436, test:e2e 390 (+1 todo), db:drift — зелені; `pnpm audit --prod` — 0; CI зелений.
Evidence: `evidence/CRM-032/01-api-calls.png`, `02-swagger-ui.png`.

## Відкладено
CRM-033 (інвайти; T5), CRM-034 (ownership/видалення; каскад видалення акаунта; N9), CRM-035 (rate limit на мутації). N8/N10 (JSDoc, design §4.2) — косметика.
