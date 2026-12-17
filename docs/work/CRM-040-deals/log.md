# CRM-040 — log

## [CRM-040] [@solution-architect] [DONE] — 2026-12-17
**Що зроблено:** один документ `design.md` (spec як BA + design), економний режим. 30 AC (S0 борг, CRUD/move/restore, цілісність воронки S13, T1–T10 з T5, гонки R1–R5, схема/Swagger).

**Ключові рішення:**
- D1 `deals.pipeline_id` + складений FK `(workspace_id, pipeline_id, stage_id) → stages(workspace_id, pipeline_id, id)`; FK на contacts/companies за ADR 0007 (нові unique: `stages(ws, pipeline, id)`, `contacts(ws, id)`).
- D2/D3 create/move/restore угоди — batch `[pipelineStagesLock shared, gated CTE]`; DELETE стадії і пайплайна — той самий ключ exclusive + факт `noDeals`. Ключ рахується в SQL з рядка свого воркспейсу (pipelines/stages/deals); чужий id → NULL → lock не береться (spike підтвердив) — закриває security minor 2a CRM-037.
- D4 PATCH не змінює стадію (`stageId` → 400), PATCH/DELETE угоди без lock-а.
- D5 `amountMinor` bigint 0…10^15−1, JSON-число; D6 сума+валюта парою; D7 валюта з `Intl.supportedValuesOf`; D8 статус = тип стадії; D9 stage/pipeline у проекції завжди об'єкт; D10 restore з необов'язковим `stageId`.
- Проекція без N+1: ≤ 4 scoped-запити на сторінку (корзина ≤ 6).

**Артефакти:** `docs/work/CRM-040-deals/design.md`. Нового ADR немає (ADR 0008 «Consequences» оновлює виконавець у S0).
**Перевірки:** spike у scratch-БД `crm_spike_040` (NULL-ключ не бере lock; shared = ShareLock), БД видалена; dev/test БД не чіпались.
**Ризики:** контенція lock-а пайплайна; парсер relation сторожа і 3-польовий FK; BigInt-серіалізація; ICU-список валют.
**NEEDS-INPUT:** немає (дефолти D5/D6/D9 можна змінити до реалізації).
**Next:** @backend-developer — план §6 (S0 → міграція → код → тести, повний набір перевірок один раз).
