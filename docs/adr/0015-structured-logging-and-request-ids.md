# ADR 0015: Structured JSON logs with Nest's built-in logger, request IDs via AsyncLocalStorage, readiness without Terminus

- Status: accepted
- Date: 2026-12-19
- Decided by the solution architect (CRM-048, milestone 10). Not escalated: no paid service, no new dependency.
  Design: `docs/work/CRM-048-observability-readiness/design.md`.

## Context

M10 needs logs an operator can search, an ID that ties a user's error to the server log, and a readiness probe that
covers every hard dependency. The app logs few, self-written messages (Prisma errors already reduced to codes, CRM-030).
`apps/api/AGENTS.md` asks to prefer first-party Nest packages. No external error-tracking service is available.

## Decision

1. **Logger:** Nest `ConsoleLogger` with `json: true` (default in production), `LOG_LEVEL` filter. No `nestjs-pino`/`pino`.
2. **Request ID:** `X-Request-Id` accepted if `^[A-Za-z0-9._:-]{1,128}$`, else a generated UUID; echoed in the response
   header, stored in `AsyncLocalStorage`, added to log lines, and added as `requestId` to the error body (additive field;
   existing error keys unchanged).
3. **Redaction:** sensitive keys and e-mail values are masked by one helper; access logs never carry headers, cookies,
   bodies or query strings (route pattern only).
4. **Error reporting:** stdout JSON is the sink (collected by the platform); fatal process errors are logged then the
   process exits for the orchestrator to restart.
5. **Readiness:** the existing `ReadinessService` is extended to DB + Redis; `@nestjs/terminus` not adopted (changes the
   response shape, adds a dependency for two checks). Object storage is not a readiness dependency.

## Consequences

- Zero new runtime dependencies; log schema is Nest's (`level`, `timestamp`, `context`, `message`, `pid`) + our fields.
- Pino-level throughput and transports are not available; acceptable at this scale; revisit if log volume grows.
- No aggregated error dashboard; operators search by `requestId`. Adding Sentry/OpenTelemetry later only needs a
  logger/filter hook.
- An S3 outage leaves the API "ready" while attachment calls fail with 5xx — documented in known limitations.
