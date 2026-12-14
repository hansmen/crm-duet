# CRM-007 — Handoff

[CRM-007] [@orchestrator] [MERGED] — PR #11, merge commit 090e85a (milestone 7, slice 1 of 5: companies)

## Що зроблено
- Ресурс `companies` під `/v1/workspaces/:workspaceId/companies`: create, list, get, patch, delete (soft), restore; корзина `?deleted=only` (admin+).
- Список: offset-пагінація (ADR 0005), `q` (ILIKE з `escapeLike`), `industry` (citext), сортування `name|createdAt|updatedAt` з ICU-колацією `und-x-icu` для `name`.
- Soft delete — ADR 0006: `deleted_at`, хелпер `scoped(workspaceId, 'active'|'deleted')`, записи через умовні `updateMany`/`updateManyAndReturn` (0 рядків → 404), сторож-тест на кожен виклик Prisma, e2e-хелпер `expectDeletedInvisible`.
- Спільні правила тексту: `common/text.ts` (`plainText`, `queryText`, заборона `\p{Cf}` крім ZWJ/ZWNJ), `common/escape-like.ts`; `WorkspaceName` переведено на `plainText`.
- Website: лише http(s) з хостом, без облікових даних, без пробілів/Cc/Cf і незакодованих `` \ " < > ` { } | ^ ``.
- Перша бізнес-міграція з `workspace_id` (FK cascade, індекси `(workspace_id, …, id)`).

## Маршрут (M/L + security)
BA (spec) → architect (design + ADR 0006) → database-engineer (міграція; CI підтвердив ICU-колацію в postgres:17-alpine) → backend → security (APPROVED) ∥ code review (APPROVED) ∥ QA (PASS + evidence) → раунд виправлень → re-review (APPROVED ×2) → merge.

## Перевірки
build, typecheck, lint, test 653, test:e2e 479 (+2 todo), db:drift — зелені; `pnpm audit --prod` — 0; CI зелений.
Evidence: `evidence/CRM-007/` (8 скріншотів).

## Відкладено
- CRM-036 (перший крок): спільні хелпери `recordingDelegate`/`expectScopedCalls` і Proxy-сторож по всіх делегатах Prisma (code review minor 3, security nit 4); буквальні невидимі символи в `companies.schemas.spec.ts` і `companies.e2e-spec.ts` → `\uXXXX` (re-review N2); фрагмент `UpdateCompanyBody` у design.md (N3).
- CRM-035: розширено — rate limit і квота записів на воркспейс для мутацій ресурсів (security minor #2).
- Майбутні: `notes` у списку (до ~2 MB на сторінку), CSV-формули при експорті, IDN-гомогліфи у website (security nits).
- Рішення користувача, які лишаються за замовчуванням: delete/restore/корзина для admin+; без purge; без каскаду.
