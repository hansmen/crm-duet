# CRM-008 — log

## 2026-12-18 [@solution-architect] DONE
- Написано `design.md` (brief + spec + design, 31 AC) і `docs/adr/0012-attachment-storage.md` (proposed).
- Ключове: одна ціль (contact/company/deal), multer memoryStorage 10 MiB, тип за magic bytes (allowlist), ключ `ws/<ws>/<id>`,
  стрімінг через API без presigned URL, bytes→row з компенсацією, soft delete зберігає байти, квоти рахують і корзину.
- S0 CRM-041: гіпотеза H1 — нічия `created_at` (timestamptz(3) округлює `clock_timestamp()`), тест сортує за id; зонд і фікс тесту в §6.
- Відкрите питання Q1 (hard delete з корзини через N днів) → CRM-042, CRM-008 не блокує.
→ next: @backend-developer (S0 → міграція → драйвери → API → тести), потім code-reviewer + security-reviewer.

## S0 CRM-041 — зонд R1 (2026-12-18, [@backend-developer])
Тимчасовий зонд (копія сценарію R1, 300 раундів × 3 запуски, не закомічений): для кожного раунду — події `deal_stage_changed`
угоди з `created_at` (мс), сортування `createdAt asc, id asc`, відновлення ланцюжка за ланками.

| Запуск | раундів | нічия `created_at` між сусідніми подіями (a) | ланцюжок розірвано при сортуванні за часом (b) | з них БЕЗ нічиї | не відновлюється за ланками (c) | інверсії часу |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 300 | 9 | 3 | 0 | 0 | 0 |
| 2 | 300 | 14 | 5 | 0 | 0 | 0 |
| 3 | 300 | 22 | 11 | 0 | 0 | 0 |

Висновок: **H1 підтверджена** ((b) ⊆ (a), (c) = 0, інверсій 0); H2 (справжня гонка в `moveDealSql`) спростована, код `moveDealSql` не
змінювався. Виправлення — лише тест: R1 будує ланцюжок за ланками (`from` = попередня `to`), вимагає всі 3 події, кінець = фінальна
стадія, `createdAt` не спадає вздовж ланцюжка (`<=`), повідомлення assert-ів містять дамп рядків. Після фіксу 5/5 запусків файла зелені.
Документація: `CRM-039-activity/design.md` D10 і ADR 0010 «Consequences» — порядок подій угоди з точністю до 1 мс, при рівному `created_at` вирішує `id`.

## 2026-12-18 [CRM-008] [@backend-developer] DONE
- Реалізовано за `design.md`: міграція `20261219100000_add_attachments` (diff + 5 ручних CHECK), `src/storage` (інтерфейс, `LocalDriver`,
  `S3Driver`, модуль, options), `src/attachments` (policy типів за magic bytes, санітизація імені, сервіс, контролер, модуль), env, квоти,
  `createTestApp({ storage })` (кожен застосунок — свій temp-каталог у `os.tmpdir()`, прибирається при close).
- Залежності (точні версії): `@aws-sdk/client-s3` 3.1193.0, `file-type` 22.3.0, `content-disposition` 3.1.0, dev `aws-sdk-client-mock` 4.1.0.
- ADR 0012 → accepted.
- Тести: unit (storage 23, attachments 72, env +4), e2e `attachments` (37), `attachments-limits` (5), `attachments-isolation` (18), int
  `attachments-concurrency` (4), `schema.int-spec` (+15 для AC30), `migrations.int-spec` та `prisma-fake.spec` оновлені під нову таблицю.
- Перевірки: build ✔ · typecheck ✔ · lint ✔ (0 warnings) · test 1628 ✔ · test:e2e 1194 ✔ + 1 todo · db:drift ✔.
→ next: @qa-engineer ∥ @code-reviewer ∥ @security-reviewer
