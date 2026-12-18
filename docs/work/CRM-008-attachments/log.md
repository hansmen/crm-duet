# CRM-008 — log

## 2026-12-18 [@solution-architect] DONE
- Написано `design.md` (brief + spec + design, 31 AC) і `docs/adr/0012-attachment-storage.md` (proposed).
- Ключове: одна ціль (contact/company/deal), multer memoryStorage 10 MiB, тип за magic bytes (allowlist), ключ `ws/<ws>/<id>`,
  стрімінг через API без presigned URL, bytes→row з компенсацією, soft delete зберігає байти, квоти рахують і корзину.
- S0 CRM-041: гіпотеза H1 — нічия `created_at` (timestamptz(3) округлює `clock_timestamp()`), тест сортує за id; зонд і фікс тесту в §6.
- Відкрите питання Q1 (hard delete з корзини через N днів) → CRM-042, CRM-008 не блокує.
→ next: @backend-developer (S0 → міграція → драйвери → API → тести), потім code-reviewer + security-reviewer.
