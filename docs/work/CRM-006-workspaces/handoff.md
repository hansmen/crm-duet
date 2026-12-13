# CRM-006 — Handoff

[CRM-006] [@orchestrator] [MERGED] — PR #8

## Що зроблено (зріз 1 з 2)
- ADR 0004 accepted: воркспейс у шляху `/v1/workspaces/:workspaceId/<resource>` — шаблон для CRM-007+.
- `GET /v1/workspaces` (`{ items }`), `POST`, `GET /:workspaceId`, `PATCH /:workspaceId` (owner/admin).
- `WorkspaceMembershipGuard` + `@WorkspaceScoped` / `@MinRole` (найсуворіша з класу й методу) / `@CurrentWorkspace`: чужий/неіснуючий/невалідний → однаковий 404, недостатня роль → 403; роль з БД на кожен запит.
- Ліміт `MAX_OWNED_WORKSPACES` (20) через advisory lock + CTE у batch-транзакції; атомарне створення workspace + owner membership.
- Назва: 1–100 code points, без `\p{Cf}` (крім ZWJ/ZWNJ — емодзі й перський текст працюють); plain-text контракт у README.
- Шаблон тестів для CRM-007: `test/support/tenancy.ts`, T1–T10, сторож маршрутів з роутера Express (ловить відсутній guard, інше ім'я параметра, `@ApiExclude*`).
- Скіли `tenant-isolation`, `api-contract`, `prisma-migration`, `nestjs-module` оновлено під ADR 0004. Міграції немає.

## Маршрут (L)
PM → BA → architect (ADR 0004 + design) → backend → QA (PASS + evidence) ∥ security (APPROVED) ∥ code review (APPROVED) → раунд виправлень → re-review (APPROVED ×2) → дрібна правка регресії емодзі (запропонована обома рев'юерами) → merge.

## Перевірки
build, typecheck, lint, test 372, test:e2e 257, db:drift — зелені; `pnpm audit --prod` — 0; CI зелений.
Evidence: `evidence/CRM-006/01-api-calls.png`, `02-swagger-ui.png`.

## Відкладено
CRM-032 (члени), CRM-033 (інвайти), CRM-034 (ownership/видалення — рішення користувача), CRM-035 (rate limit на запис), CRM-027 (транзакції).
