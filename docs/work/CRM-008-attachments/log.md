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

## QA

## [CRM-008] [@qa-engineer] [DONE] — 2026-12-18

**Verdict: PASS.** No defects found. 65 new tests in `apps/api/test/attachments-qa.e2e-spec.ts` (only gaps; economy mode — no full suite run).

Gaps found and closed (existing tests covered AC1-AC22 happy paths + T1-T10 isolation):
- **Forged types (AC5/16/17):** EXE/ELF/shell/PHP/JS/HTML/SVG/plain-zip with image/pdf/docx names and Content-Types, upper-case extensions → 415, nothing stored; PNG/GIF + HTML tail named `.html` → stored as image, `x.html.png`, nosniff/attachment; SVG refused even as `.txt`/`.csv`; HTML text only as text/plain|csv; lying client Content-Type ignored.
- **Names (AC6/7):** RLO, zero-width/BOM, tab/LF, `../`, `..\`, `C:\`, only dots/spaces/ext, `%2e%2e%2f`, quotes/semicolons, 5000-char and 300-emoji names, `CON.pdf` → clean ≤255 code-point name, key is always `ws/<ws>/<uuid>`, Content-Disposition is one ASCII line whose `filename*` decodes to the stored name. Raw NUL/C1/DEL in the multipart header and names reduced to empty (`.`, `..`, `/`) → clean 400 (parser level), nothing stored.
- **Download headers (AC16):** all 10 allowed types: type, length, attachment, nosniff, `default-src 'none'; sandbox`, no-store, bytes sha256; 404 carries no file headers; Range never returns more than the file.
- **Workspace boundary (exit check M8):** user who is owner of A and member of B: B files → 403 via B (delete/restore/trash), 404 via A on all routes; ids never cross after delete/restore; uploads of the same user keep `ws/<A>` vs `ws/<B>`; foreign deal in query → 404, no bytes; already-deleted foreign file → 404 for a member (no existence hint).
- **Targets (AC8/14/18/22):** contact, company and deal each: deleted target hides all routes + list + trash, upload/restore refused, bytes stay; after restore of the target the live file returns, the deleted one does NOT resurrect and is restorable by admin.
- **Limits:** size limit-1/limit/limit+1 (413 for any type, also forbidden types), bytes not characters, 1-byte file; quota of ONE file (delete doesn't free, restore not gated, B untouched); byte cap exact / +1 byte, deleted bytes counted; 10 parallel uploads at quota 3 → only 201/409, rows = objects = 201s, no orphans (D10 overshoot tolerance).

Not covered / noted: raw control characters in a multipart filename are rejected by the parser (400) rather than sanitized — safe, differs from design AC6 wording (low). Evidence run needed `prisma migrate deploy` on the dev DB (migration 20261219100000 was not applied there) — environment only.

Checks (own tests only): `attachments-qa.e2e-spec.ts` 65/65, 3 consecutive runs; `test/unit/source-hygiene.spec.ts` 15/15; prettier/oxlint clean on the new file.

**Evidence:** branch `evidence`, commit `b8bb9ef`, folder `CRM-008-M8/` (01 upload+list, 02 download headers+sha256, 03 forged type + traversal name, 04 delete/restore, 05 foreign workspace 404 on all routes, 06 workspace boundary, 90 Swagger). Cookies not shown (jar files); dev-DB test users removed. Not committed to the feature branch.
Next: @code-reviewer.

## 2026-12-18 [CRM-008] [@backend-developer] DONE — fix round 1 (PR #19)
Security major (upload slots + Content-Length pre-check), m1, m3, code M1-M5 and nits: see `handoff.md` «Fix round 1». test 1633, e2e 1267 + 1 todo, build/typecheck/lint/db:drift ✔.
→ next: @security-reviewer (re-review fix diff)
