# QA report — CRM-040 (deals), head c5b0d8a — економний режим

**Вердикт: pass (APPROVED).** Дефектів немає. Евіденс не знімався (економний режим); повний набір — виконавець, арбітр — CI.

## Матриця 30 AC → тест (за design §7 і відхиленнями з log.md)
| AC | Тест | Статус |
| --- | --- | --- |
| 0.1, 0.2 | `advisory-locks.spec`, `pipelines-concurrency.int` (pg_locks), `prisma-fake/pipeline-statements/stages.service.spec` | ✓ (виконавець) |
| 1.1–1.5 | `deals.e2e` S1 (28 невалідних значень, T6) | ✓ |
| 2.1–2.6 | `deals.e2e` S2 (фільтри, NULLS LAST, null для видалених contact/company, зміна типу стадії) | ✓ |
| 3.1–3.4 | `deals.e2e` S3 + **qa**: межі суми в PATCH | ✓ |
| 4.1–4.3 | `deals.e2e` S4 + **qa**: move/restore лише в межах пайплайна | ✓ |
| 5.1–5.5 | `deals.e2e` S5 + **qa**: restore після видалення стадії/пайплайна | ✓ |
| 6.1–6.3 | `deals.e2e` S6 (409 «Stage has deals»/«Pipeline has deals», порядок перевірок) + **qa** (повторний захист після restore) | ✓ |
| 6.4, 8.1 | `deals-concurrency.int` (7, I-D) — прогнано, зелено | ✓ |
| 7.1, 7.2 | `deals-isolation.e2e` T1–T10; T5: create/PATCH/move/restore, актор-член обох воркспейсів, прямий запис у БД → P2003 | ✓ |
| 9.1, 9.2 | `schema.int` (CHECK, FK, індекси), Swagger у `deals.e2e` | ✓ |

Перевірені реальні асерти ризикових місць: move (409 «Stage belongs to another pipeline», 404 для чужої/видаленої стадії, рядок без змін через `snapshotDeals`); T5 перевіряє тіло відповіді й незмінність БД; сума/валюта парою (6 комбінацій у PATCH, 1e15, MAX); контакт/компанія → `null` з id після видалення; корзина лише admin+ (403 після Zod).

## Прогалини, закриті `apps/api/test/deals-qa.e2e-spec.ts` (7 нових тестів)
1. restore після видалення збереженої стадії: 409 `Stage is deleted`; з видаленою `stageId` — 404; з активною — 200.
2. restore після видалення пайплайна: 409 `Pipeline is deleted` (з `stageId` і без), угода лишається в корзині.
3. після restore угоди стадія/пайплайн знову захищені (409 «has deals»).
4. move/restore в стадію іншого пайплайна того ж воркспейсу — 409; PATCH зі `stageId` — 400.
5. PATCH: 1e15, −1, не ISO, нижній регістр, рядок → 400 без змін; 0 і 10^15−1 точно; числове сортування за `amountMinor`.
6. формат помилки `{statusCode,error,message,path,timestamp}` на 400/401/403/404/409.
7. `Cache-Control: no-store` (list/get/create/move/trash); фільтр `contactId` не рахує видалені угоди, корзина з фільтром.

## Прогін (лише свої)
`vitest --config vitest.config.e2e.ts test/deals-qa.e2e-spec.ts test/integration/deals-concurrency.int-spec.ts` — 2 файли, 15/15 ✓. `npm run lint` — чисто; `npm run typecheck` — чисто.

## Відкладено / зауваги
Гонки R1–R5 ймовірнісні (10 ітерацій) — арбітр CI. Список валют залежить від ICU Node (відомий ризик).
