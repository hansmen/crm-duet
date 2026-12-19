**[CRM-049] code review (`@code-reviewer`, economy mode: static review, no runs)**
1. **blocker**: `scripts/smoke-deploy.sh:87` sets `CORS_ORIGIN=http://localhost:5173` with `NODE_ENV=production`. `env.schema.ts:220` rejects any non-https origin in production, so the API exits at startup and the CI `backup-restore` job fails (the handoff's local SMOKE OK predates this rule). Fix: `CORS_ORIGIN=https://crm.example.test`.
2. **major (likely CI failure)**: `Dockerfile:19`: `pnpm deploy --prod` probably runs the package's `postinstall: prisma generate` in /out, but `prisma` is a devDependency, so `docker-build` fails. Fix: add `--ignore-scripts`; the client is already compiled into `dist/generated`.
3. **minor [security]**: `deploy/docker-compose.prod.yml:41,45`: the Redis password is in argv (`--requirepass`, `redis-cli -a`), so it shows in host `ps` and `docker inspect`. Fix: `command: ["sh","-c","exec redis-server --appendonly yes --requirepass \"$$REDIS_PASSWORD\""]`; healthcheck `REDISCLI_AUTH="$$REDIS_PASSWORD" redis-cli ping`.
4. **minor [security]**: `scripts/backup.sh:29,33`: `umask 077` comes after `mkdir -p "$out"`, so the backup dir is 0755 (docs say mode 600). Fix: move `umask 077` above `mkdir`.
5. **minor**: `scripts/restore.sh:46`: a failed restore leaves a half-filled DB, which later restores then refuse as "not empty". Fix: `pg_restore --single-transaction`.
6. **minor**: `scripts/lib/pg-url.sh:8-9`: `+`→space is form encoding, not URL userinfo (Prisma/libpq keep `+`), and `printf %b` also expands raw `\` in passwords. Fix: drop the `+` rule and escape `\` before the `%`→`\x` substitution.
7. **nit [security]**: `scripts/smoke-deploy.sh:115,121`: the test password and access token are in curl argv. They are throw-away values, but `--data @file` / `-H @file` would match the PG* discipline.
8. **nit**: `Dockerfile:27`: the `migrate` CMD runs global pnpm as `node`. `node_modules/.bin/prisma migrate deploy` avoids pnpm entirely. Actions are tag-pinned, not SHA-pinned (same as existing ci.yml).
Checked, OK [security]:
- No secrets in the image: `.dockerignore` drops `.env*`/`.git`/`.claude`, and runtime copies only `/out`.
- Passwords reach libpq via PG* env, never argv, and URLs are never echoed.
- `restore.sh` needs an explicit `RESTORE_DATABASE_URL` (no `DATABASE_URL` fallback), verifies checksums first, refuses a non-empty DB or attachment dir, and the smoke asserts that refusal.
- Runtime is `USER node` with a chowned volume dir.
- CI is top-level `contents: read`; only CodeQL's job gets `security-events: write`. No `pull_request_target`.
- All scripts use `set -euo pipefail`, quoting is sound, and the smoke only drops `crm_smoke_*` DBs.
Well done: the one-shot `migrate` gated by `service_completed_successfully`, the API port bound to localhost, and PLACEHOLDER secrets that fail fast in prod.
[CHANGES-REQUESTED]: fix 1 and 2. Items 3–6 are cheap, so please do them in the same round.
