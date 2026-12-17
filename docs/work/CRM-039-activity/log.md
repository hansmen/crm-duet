# CRM-039 — журнал

## [CRM-039] [@solution-architect] [DONE] — 2026-12-17

**Зроблено:** brief + spec (30 AC) + design в одному документі; ADR 0010 (курсорна пагінація). Spike на PG 17
(scratch-БД `crm_spike_039`, видалена): `FOR UPDATE` у CTE `d` дає свіжу «стадію до» при move ∥ move і 404 при move ∥ delete;
CHECK розміру payload працює.
**Ключові рішення:** активність = нотатка або подія угоди (`deal_created`, `deal_stage_changed`), подія пишеться тим самим
SQL-оператором (CTE `INSERT … FROM ins/upd`), без транзакцій і outbox; таблиця `activities` з `workspace_id`, 3 складені
nullable FK + CHECK ≥ 1 цілі, `type` enum, `body` (нотатки) / `payload jsonb ≤ 2048 Б` (події), `author_id → users SET NULL`;
нотатки: створює member, редагує лише автор, видаляє автор або admin+, soft delete + корзина/restore admin+; системні
події незмінні (409); стрічка `GET /activities?<рівно одна ціль>` з курсором `(createdAt,id)` без підпису.
Події задач/полів, delete/restore угод, backfill — поза скоупом (аудит M9).
**Артефакти:** `docs/work/CRM-039-activity/design.md`, `docs/adr/0010-cursor-pagination.md`.
**Перевірки:** лише spike SQL; продуктовий код не змінювався, не комітив.
**Ризики:** Prisma `lt` на uuid у keyset (fallback `$queryRaw`); FK події в одному CTE з INSERT угоди — перевірити першим;
CHECK-и сліпі для drift (`schema.int-spec`); скоуп M/L — S3 відокремлюваний.
**NEEDS-INPUT:** немає; змінювані дефолти D1, D6, D11, D12.
**Next:** @backend-developer — план §7 (S0 → міграція → код → тести).
