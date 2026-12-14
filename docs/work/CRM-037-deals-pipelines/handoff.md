# CRM-037 — Handoff

[CRM-037] [@orchestrator] [MERGED] — PR #13, merge commit 08c29cf (milestone 7, slice 3: pipelines and stages; deals → CRM-040)

## Що зроблено
- S0 (борг CRM-036): relation-aware сторож Prisma (`test/support/prisma-fake.ts` + парсер `schema.prisma`): relation `select`/`include`/`_count`/`orderBy`, вкладені фільтри й записи без `workspaceId` — провал; `allowRelations` з обґрунтуванням.
- Міграція `add_pipelines_and_stages`: citext + ICU назви, унікальні серед активних; `UNIQUE (workspace_id, pipeline_id, position) DEFERRABLE INITIALLY IMMEDIATE`; CHECK «видалена ⇔ position NULL»; складений FK stages → pipelines; ідемпотентний backfill «Sales» між маркерами.
- Дефолтний «Sales» (6 стадій) — у CTE `POST /workspaces`, у вкладеному create реєстрації і в seed; один шаблон `src/pipelines/default-pipeline.ts` (U6 звіряє з міграцією).
- `PipelinesModule`: 12 маршрутів (CRUD пайплайнів і стадій, `PUT …/stages/order`, delete/restore, корзина). Записи — batch `[advisory lock, CTE з фактами]` ReadCommitted; ключі 6037/6137 (стадії — від `workspaceId:pipelineId`).
- Списки пайплайнів і стадій (активні й корзина) — offset-пагінація ADR 0005.
- ADR 0008 (впорядковані дочірні колекції), ADR 0009 (дефолтні дані воркспейсу).

## Маршрут (L)
PM (brief, розбиття на CRM-037/CRM-040) → BA (spec) → architect (design + ADR 0008/0009, spikes) → backend S0 → database-engineer → backend → QA (PASS + evidence) ∥ security (CHANGES-REQUESTED: major — корзини без меж) ∥ code review (APPROVED) → раунд виправлень → re-review (APPROVED ×2) → merge.

## Перевірки
build, typecheck, lint, test 1065, test:e2e 791 (+1 todo), db:drift — зелені; гонки 17/17 ×3; CI зелений.
Evidence: `evidence/CRM-037/` (12 скріншотів).

## Відкладено → перший крок CRM-040
- security minor 2a: ключ lock-у стадій — 32-бітний `hashtext` від id, які задає клієнт; брати lock лише для пайплайна свого воркспейсу або `hashtextextended`; виправити JSDoc і ADR 0008 («random»).
- code nits: U5 не ловить заміну `AND` на `OR`; `_count: true` вимагає allow і для to-one; тест «lock first» не перевіряє `ops[0]` напряму; застарілий JSDoc у `stages.service.ts:44`.
- QA I1: дубль у `stageIds` дає 400 з іншим текстом, ніж застарілий список (прийнято).
- CRM-035: rate limit на мутації.

## Процес
Після цього тікета користувач затвердив економний режим (`docs/team/ORCHESTRATION.md` §2 «Економний режим»): одна повна перевірка у виконавця + CI, одне рев'ю (код + безпека), evidence лише в кінці майлстоуну, ≤ 30–50 AC, повторне рев'ю лише після blocker/major.
