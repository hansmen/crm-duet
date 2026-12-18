# CRM-024 — log

## 2026-12-18 · @solution-architect · DONE

- Артефакти: `docs/work/CRM-024-password-reset/design.md` (33 AC), `docs/adr/0011-background-jobs-bullmq.md` (proposed).
- Spike: bullmq 6.7.16 + nodemailer 10.6.7 проти локальних Redis/Mailpit — jobId-дедуп, retry з backoff, 1 лист у Mailpit;
  `Queue.add` висить при недоступному Redis → таймаут enqueue (D6).
- Ключові рішення: D1 (HTTP-шлях request без БД, job на кожен email), D2 (токен = HMAC від requestId, сирий токен ніде не
  зберігається), D3 (діє лише найновіший токен), D4 (confirm одним CTE-оператором), D6 (Redis down → 503 для всіх), D8 (воркер
  у процесі API з прапорцем), D9 (чистий bullmq, не @nestjs/bullmq).
- Для виконавця: перевірити пункти (а)–(в) §4 щодо API з'єднання bullmq 6; хелпер `createTestApp` застосовує env після
  компіляції — потрібна опція overrideProvider.
- next: @backend-developer
