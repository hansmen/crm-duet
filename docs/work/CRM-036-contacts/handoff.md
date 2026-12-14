# CRM-036 — Handoff

[CRM-036] [@orchestrator] [MERGED] — PR #12, merge commit 1095007 (milestone 7, slice 2 of 5: contacts)

## Що зроблено
- S0 (борг CRM-007): спільний `test/support/prisma-fake.ts` (`recordingDelegate`, `guardedPrisma` — Proxy по всіх делегатах, `expectScopedCalls`) із самоперевіркою; `test/unit/source-hygiene.spec.ts` ловить буквальні невидимі символи в `.ts`; 5 файлів переведено на `\uXXXX`.
- Міграція `add_contacts`: частковий унікальний індекс `(workspace_id, email) WHERE deleted_at IS NULL` (Prisma preview `partialIndexes`), складений FK `(workspace_id, company_id) → companies(workspace_id, id)` NO ACTION, ICU-колація для імен/email.
- Ресурс `contacts` під `/v1/workspaces/:workspaceId/contacts`: create, list, get, patch, delete (soft), restore, корзина `?deleted=only` (admin+).
- Список: `q` по імені/прізвищу/email/повному імені, фільтри `companyId`, `email`; сортування `firstName|lastName|email|createdAt|updatedAt`, NULLS LAST.
- `company: {id, name} | null` — один пакетний scoped-запит на сторінку (`withCompanies`); видалена компанія → `null`, після її restore зв'язок видно знову.
- Email: нормалізація trim+lowercase, той самий валідатор, що в auth (`common/email.ts`); дубль серед активних → 409 на create/patch/restore (`common/prisma-errors.ts`, мапінг лише для `contacts_workspace_id_email_active_key`).
- ADR 0007 — шаблон безпечних посилань між ресурсами воркспейсу; amendment до ADR 0006.

## Маршрут (M/L + security)
BA (spec) → architect (design + ADR 0007, spikes) → backend S0 → database-engineer → backend (перерваний лімітом і відновлений) → security (APPROVED) ∥ code review (APPROVED) ∥ QA (PASS + evidence) → однорядкове виправлення minor 1 code review (тест шляху помилки компанії) → merge.

## Перевірки
build, typecheck, lint, test 856, test:e2e 615 (+1 todo), db:drift — зелені; `pnpm audit --prod` — 0; CI зелений.
Evidence: `evidence/CRM-036/` (12 скріншотів).

## Рішення за замовчуванням
- AC1.12: не-ASCII local part email → 400 (як у реєстрації, BR2). EAI — окремий тікет за потреби.
- `q` з кількома пробілами поспіль між іменем і прізвищем нічого не знаходить (AC4.11).

## Відкладено
- CRM-037 (перший крок): `expectScopedCalls` має ловити relation `select`/`include` і вкладені relation-фільтри без `workspaceId` (code review minor 2, design H1); дрібні nits code review (дубль `snapshotContacts`, `@ApiNotFoundResponse` на рівні класу).
- CRM-035: rate limit/квота на мутації; дорогий `q` (3+N ILIKE) (security minor 1).
- Майбутні: редагування email у query string access-логів; CSV-injection при експорті; `CREATE INDEX CONCURRENTLY` для великих таблиць.
