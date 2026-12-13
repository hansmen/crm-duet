# CRM-005 — Handoff

[CRM-005] [@orchestrator] [MERGED] — PR #6

## Що зроблено
- Автентифікація, зріз 1: `POST /v1/auth/register` (user + `Personal workspace` + membership `owner` + сесія, автологін), `POST /v1/auth/login` (non-enumerating), `GET /v1/auth/me`.
- ADR 0003 accepted — варіант A, обраний користувачем: JWT access (15 хв, HttpOnly, SameSite=Lax) + опаковий refresh (HMAC-хеш у БД, HttpOnly, SameSite=Strict, Path=/v1/auth).
- Argon2id (`@node-rs/argon2` 2.2.2), `@nestjs/jwt` 12.0.5; глобальний deny-by-default guard + `@Public()`; вбудований CSRF NestJS; таблиці `sessions`, `refresh_tokens`; суворіша валідація `JWT_*`; pool `idle_in_transaction_session_timeout`.

## Маршрут
PM → BA → architect (ADR, NEEDS-INPUT → користувач: A) → design → DB → backend → QA (PASS + evidence) ∥ security (APPROVED) ∥ code review (APPROVED) → раунд виправлень → re-review (APPROVED ×2) → tech-writer → merge.

## Перевірки
build, typecheck, lint, test 187, test:e2e 142, db:drift — зелені; `pnpm audit --prod` — 0; CI зелений.
Evidence: `evidence/CRM-005/01-api-calls.png`, `02-swagger-ui.png`.

## Відкладено
- CRM-023: refresh-ротація, logout, rate limit (**не деплоїти публічно до злиття**), ліміт сесій.
- CRM-027 (adapter-pg транзакції), CRM-028 (прибирання сесій), CRM-029 (перед деплоєм), CRM-030 (логування помилок Prisma); CRM-024–026 (reset, email confirm, 2FA).
