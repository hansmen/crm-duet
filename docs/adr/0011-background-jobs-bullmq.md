# ADR 0011: Background jobs with BullMQ on Redis — in-process worker, idempotent jobs, no secrets in payloads

- Status: accepted (CRM-024 implemented and verified, 2026-12-18)
- Date: 2026-12-18
- Decided by the solution architect (CRM-024, the first queue: password reset email). Infrastructure choices (Redis and
  Mailpit without Docker in dev, CI `services:`) were made by the user: `docs/work/M8-decisions.md`.
  Design: `docs/work/CRM-024-password-reset/design.md`.

## Context

Milestone 8 introduces asynchronous work. The first job sends the password reset email; invitations (CRM-033) and
reminders will follow. The roadmap exit check requires that a background job can be retried safely and that the
failure and retry paths are tested. Constraints: free software only; no interactive database transactions (CRM-027);
secrets are stored only as hashes (ADR 0003); the API runs as a single instance today.

A spike (2026-12-18, bullmq 6.7.16) showed that `Queue.add` neither resolves nor rejects while Redis is unreachable,
whatever the connection options, so every enqueue needs its own timeout.

## Decision

1. **BullMQ 6 on Redis**, used directly (`bullmq` package) behind a thin Nest wrapper (`QueueService` for producing,
   `WorkerHost` for processing by job name). `@nestjs/bullmq` is not used: the wrapper keeps the lifecycle explicit
   (worker flag, close order, enqueue timeout, key prefix for tests). Redis holds only transient job state; PostgreSQL
   remains the source of truth.
2. **One queue per concern, starting with `email`.** Keys use a configurable prefix (`QUEUE_PREFIX`, default `crm`);
   test files use a unique prefix and obliterate it.
3. **Idempotent jobs.** Every job has a deterministic `jobId` derived from a request id (`<kind>-<uuid>`, no `:`), so
   adding it twice is a no-op. A handler must give the same result when run again with the same payload: database
   writes are keyed by the request id (`INSERT … ON CONFLICT DO NOTHING`), and side effects check current state first.
   Email delivery is at-least-once; a duplicate email is acceptable, a different link in it is not.
4. **No secrets in payloads.** Payloads carry ids and the minimum of personal data. A secret that must be emailed is
   derived inside the worker (for password reset: `HMAC(K, requestId)`, see CRM-024 D2), so neither Redis nor the
   database ever holds it in plain form.
5. **Retries:** `attempts` and exponential `backoff` from env (`EMAIL_JOB_ATTEMPTS` = 5, `EMAIL_JOB_BACKOFF_MS` =
   5000). Completed jobs are removed at once; failed jobs are kept for 24 hours. Logs carry job id, attempt and error
   name/code only, never payload values or SMTP error messages.
6. **Redis unavailable:** an enqueue that does not finish within `QUEUE_ENQUEUE_TIMEOUT_MS` (2000) fails the request
   with `503`. The decision to enqueue must not depend on data that would reveal something to the caller (for password
   reset the request handler enqueues for every email, so the 503 does not enumerate accounts). `/ready` stays
   database-only for now; Redis joins it when a second queue makes it critical for most traffic.
7. **Worker in the API process**, switched by `QUEUE_WORKER_ENABLED` (default `true`); closed on shutdown after the
   active job. Moving it to its own process later needs only a second entry point.
8. **No transactional outbox yet.** It is added when a database change must be published reliably together with a
   job (roadmap §8/§9). The password reset request writes nothing to the database before enqueueing.
9. **Local and CI infrastructure:** Redis 7 and Mailpit run as CI `services:`; locally from `docker-compose.yml` or,
   without Docker, from apt `redis-server` and the Mailpit release binary.

## Implementation notes (CRM-024)

- bullmq 6 in native ESM cannot build its own client from `connection: { url }`: it loads the optional peer `ioredis`
  with `require`, which does not exist in ESM, so **`ioredis` is a direct dependency** (the only client library; it is
  not used anywhere else).
- The `Worker` forces `maxRetriesPerRequest: null` itself; the producer `Queue` keeps the default. `Queue.add` against a
  dead Redis hangs (confirmed), hence the enqueue timeout. `Queue.close()` returns at once when Redis is down, but
  `Worker.close()` does not (see Shutdown below), so shutdown never relies on it (checked by an e2e test with an unreachable Redis).
- There is no cheap connection status in bullmq 6 for a fail-fast before the timeout (`Queue.client` is not a plain
  ioredis instance); the timeout alone bounds the request.
- **Producer connection:** `enableOfflineQueue: false`, and `QueueService.add` first awaits `waitUntilReady()` under the
  enqueue deadline and only then calls `add`. BullMQ's `add` otherwise waits for the connection without a limit and
  would complete once Redis returns, so a request answered with 503 could still produce an email later.
- **Shutdown:** the worker and the queue close in `onModuleDestroy` (the worker waits up to 10 s for the active job, then closes with
  force: with Redis down a graceful `Worker.close()` never returns, and a forced close issued while it is pending hangs too); the SMTP transport and Prisma close in
  `onApplicationShutdown`, which Nest runs after all `onModuleDestroy` hooks, so the active job can still finish.
- Queue settings are one injectable object (`QUEUE_OPTIONS`), which is how tests give every app its own key prefix,
  a small backoff or an unreachable Redis (`createTestApp({ queue })`).
- Shutdown order of the worker against Prisma is not guaranteed by Nest; a job interrupted by shutdown is retried
  (stalled-job recovery), and every job is idempotent.

## Security notes (CRM-024 review)

- **Key material.** Token, stored hash and `Message-ID` keys derive (HMAC with distinct labels) from one secret:
  `PASSWORD_RESET_SECRET` if set, otherwise `JWT_REFRESH_SECRET`. The `Message-ID` header carries only an opaque
  HMAC of the request id, never the request id itself (headers pass through third-party mail servers, and the request id
  is the input of the token). **Risk of the fallback:** anyone who knows `JWT_REFRESH_SECRET` can compute reset tokens
  for known request ids; the request id is in Redis and in the job only, so a leak of both is needed, but a dedicated
  secret keeps the blast radius of each secret separate. **Rotation:** changing `PASSWORD_RESET_SECRET` (or
  `JWT_REFRESH_SECRET` while no dedicated secret is set) makes every unused reset link and queued job produce
  different tokens; links already emailed stop working (the user asks again), nothing else is affected.
- **SMTP in production** must upgrade to TLS: with `SMTP_SECURE=false` the transport uses `requireTLS` when
  `NODE_ENV=production`, so a reset link is never sent over plain SMTP; `SMTP_SECURE=true` is implicit TLS. Dev and CI
  (Mailpit) stay plain.
- **Accepted trade-offs:**
  - The per-email limit (3 per hour) can be used to keep a victim from requesting a reset (an attacker spends the
    quota); the IP limit and the "newest link wins" rule are unchanged. Follow-up CRM-031 (shared Redis store, keying by
    email plus IP or a challenge).
  - Limits are per instance (in-memory) until CRM-031.
  - A job for an unknown address still costs one queue job and one lookup (D1); bounded by the rate limits.
  - Failed jobs keep the address in Redis for up to 24 hours (`removeOnFail.age`).

## Repeatable jobs (CRM-042)

Housekeeping runs as BullMQ **job schedulers** (`Queue.upsertJobScheduler`) on a separate `maintenance` queue with its own
worker (`AttachmentPurgeScheduler`): `attachment-purge` and `attachment-orphan-sweep`. Registration is idempotent, so every
instance calls it on boot; BullMQ hands each tick to one worker. Jobs are idempotent and batched (`LIMIT`), `attempts: 1`
(the next tick retries). They run only with `QUEUE_WORKER_ENABLED=true` and `ATTACHMENT_PURGE_ENABLED=true`, never under
`NODE_ENV=test`. The session cleanup (`setInterval`, CRM-028) can move to the same mechanism later.

## Alternatives

- **`@nestjs/bullmq` decorators.** Less code, but processors register implicitly, which makes the worker flag, the
  enqueue timeout and test isolation harder to see and to test. Revisit if the number of queues grows.
- **PostgreSQL-backed queue (pg-boss, or BullMQ's optional pg backend).** No new service, and jobs could share a
  transaction with domain writes (no outbox needed). Rejected: Redis is part of the milestone 8 scope by the user's
  decision and will also back shared rate limits (CRM-031).
- **Fire-and-forget email from the request (no queue).** No retry, lost on restart, and timing depends on SMTP.
- **Random token stored as plain text in the job payload.** Simple, but a Redis dump would leak working reset links.

## Consequences

- All e2e tests now need a reachable Redis (CI services; local Redis), because AppModule opens a queue connection.
- An outage of Redis disables password reset (503) but nothing else.
- Rate limits stay per instance until CRM-031 moves them to Redis.
- Every new job type must document its `jobId`, what makes it idempotent, and what it keeps out of the payload.
