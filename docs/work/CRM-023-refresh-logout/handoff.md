# CRM-023 — Handoff

[CRM-023] [@orchestrator] [MERGED] — PR #7

## Що зроблено
- `POST /v1/auth/refresh` (204): ротація refresh-токена; повторне використання → відкликання всієї сесії (без grace window).
- `POST /v1/auth/logout` (204): відкликання сесії, очищення cookie.
- `AccessTokenGuard` звіряє `sid` з `sessions` на кожному захищеному запиті.
- ≤10 активних сесій на користувача (найстаріші відкликаються).
- Rate limit (`@nestjs/throttler` 6.8.0, in-memory): login 10/хв/IP + 10/15 хв/email (нормалізований), register 10/год/IP, refresh/logout 30/хв/IP; `Retry-After` на кожен 429; `TRUST_PROXY` 0–5.
- Без міграції; без interactive-транзакцій.

## Маршрут (M + security)
architect (design з Brief/AC) → backend → QA (PASS + evidence) ∥ security (CHANGES-REQUESTED: обхід email-ліміту пробілами) ∥ code review (APPROVED, 5 minor) → раунд виправлень → re-review (APPROVED ×2) → merge.

## Перевірки
build, typecheck, lint, test 250, test:e2e 187, db:drift — зелені; `pnpm audit --prod` — 0; CI зелений.
Evidence: `evidence/CRM-023/01-api-calls.png`, `02-swagger-ui.png`.

## Наслідки
- Exit check M5 закрито; заборону публічного деплою з CRM-005 знято (лишається CRM-029 перед першим деплоєм).
- Follow-up: CRM-031 (лок-аут через email-ліміт, Redis), CRM-028 (прибирання сесій), CRM-027.
