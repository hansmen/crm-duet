# CRM-024 handoff (backend-developer → QA ∥ code-reviewer ∥ security-reviewer)

Merged: PR #18 → main `efedf14`.

Branch `feature/CRM-024-password-reset`, not committed (orchestrator commits). Full report: `log.md`, design: `design.md`.

Done: Redis/BullMQ queue (`src/queue`), SMTP mail (`src/mail`), `POST /v1/auth/password-reset/{request,confirm}`, job
`password-reset-email`, migration `password_reset_tokens`, cleanup of expired tokens, CI services (redis, mailpit), ADR 0011 accepted,
ADR 0003 amendment.

Checks: build ✔ · typecheck ✔ · lint ✔ (0 warnings) · test 1517 ✔ · test:e2e 1098 ✔ + 1 todo · db:drift ✔.

Deviations from design: `ioredis@6.2.0` added (bullmq 6 in native ESM cannot create a client from `url` without it); production requires an
explicit https `PASSWORD_RESET_URL`; no fail-fast connection check (only the enqueue timeout).

## Deferred
- `dump.rdb` in the repository root is tracked and was modified by the local Redis; do not commit it (`git checkout dump.rdb`).
- Flaky (not from this ticket): `test/integration/activities-concurrency.int-spec.ts` R1 failed once in a full e2e run, 3/3 green alone.
- CI images `axllent/mailpit:v1.35` and healthcheck `/mailpit readyz` verified only locally (binary), not in Docker.
- Worker vs Prisma shutdown order is not guaranteed (a job cut by shutdown is retried; jobs are idempotent).
- Follow-ups from design §7: "password changed" email, Redis in `/ready`, separate worker process, queue metrics; README local setup (tech-writer).
- DEBT-batch-1 minors (index on `sessions.expires_at`/`revoked_at`, quota partial index) not touched.

## Fix round 1 (PR #18 reviews) — done
- Message-ID is an opaque HMAC (`messageKeyFor`), optional `PASSWORD_RESET_SECRET` (fallback `JWT_REFRESH_SECRET`); risk and rotation in ADR 0011.
- SMTP: `requireTLS` in production when `SMTP_SECURE=false` (+ unit test). Compose and CI pin `redis:7.4-alpine`.
- Worker shutdown: waits for the active job (≤ 10 s) then `close(true)`; a graceful `close()` first is not possible (hangs with Redis down, and a forced close issued after it hangs too). Unit test added.
- Shutdown order: SMTP transport and Prisma close in `onApplicationShutdown` (after the queue/worker `onModuleDestroy`).
- Producer: `enableOfflineQueue: false` **and** `waitUntilReady()` under the deadline before `add` — the flag alone does not stop a late add (`add` waits for the connection and never gives up; checked). Unit test added.
- Email says the time actually left; comment in session cleanup; readable assertion in the service spec.
- Not done (accepted trade-offs, recorded in ADR 0011): per-email limit can be used to block a victim's reset, in-memory limits (CRM-031), nit-1/2/3.
- Flaky, not from this ticket: `activities-concurrency.int-spec` R1 failed in 2 of 5 full e2e runs, 5/5 green alone.
