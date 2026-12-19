# CRM-047 log

## [CRM-047] [@backend-developer] [DONE] — 2026-12-19
Scope: OpenAPI export + additive check, Redis throttler storage with failure policy, `docs/api/external-api.md` (see handoff.md).
Branch `feature/CRM-047-openapi-redis-limits`, worktree only, nothing committed.
Notes during work:
- First Redis script refused `blockDuration > 0`; the auth throttlers get `blockDuration = ttl` by default → 500s. Script now implements the block (key + counter reset), same as in-memory.
- First export had no `/v1` prefix (versioning is enabled in `setupApp`) → extracted `enableApiVersioning`, shared with the exporter.
- Checks: build, typecheck, lint, test (1724), test:e2e (1408 + 1 todo), db:drift — all green.
Next: @code-reviewer.
