#!/usr/bin/env bash
# Deployment smoke test without Docker (CRM-049). Proves the "clean environment" path end to end:
#   new database -> migrate deploy -> API from dist (NODE_ENV=production) -> /ready -> create data -> backup ->
#   restore into a second new database -> API against it -> /ready -> data, login and attachment file match.
#
# Prerequisites: `pnpm install` and `pnpm build` done in the repository root; psql/pg_dump/pg_restore, curl, node on PATH;
# a PostgreSQL server where the user may create databases; a reachable Redis.
#   DATABASE_URL=postgresql://user:pass@localhost:5432/anything REDIS_URL=redis://localhost:6379 scripts/smoke-deploy.sh
# Only the two databases created here (crm_smoke_<id>_src / _dst) are ever dropped; DATABASE_URL's own database is not touched.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/.." && pwd)"
# shellcheck source=lib/pg-url.sh
source "$here/lib/pg-url.sh"

[[ -n "${DATABASE_URL:-}" ]] || { echo "error: DATABASE_URL is not set (server and credentials; its database name is ignored)" >&2; exit 2; }
[[ -n "${REDIS_URL:-}" ]] || { echo "error: REDIS_URL is not set" >&2; exit 2; }
[[ -f "$root/apps/api/dist/main.js" ]] || { echo "error: apps/api/dist/main.js is missing; run 'pnpm build' first" >&2; exit 2; }

id="$$_$(date +%s)"
src_db="crm_smoke_${id}_src"
dst_db="crm_smoke_${id}_dst"
pg_assert_safe_name "$src_db"; pg_assert_safe_name "$dst_db"

base_url="${DATABASE_URL%%\?*}"
base_url="${base_url%/*}"
src_url="$base_url/$src_db?schema=public"
dst_url="$base_url/$dst_db?schema=public"

work="$(mktemp -d)"
api_pid=""
dropped=0
log() { printf '\n== %s\n' "$*"; }

# Admin connection (the server's maintenance database).
admin() { ( pg_export_from_url "$DATABASE_URL"; export PGDATABASE=postgres; psql -XAtq -v ON_ERROR_STOP=1 "$@" ); }

stop_api() {
  if [[ -n "$api_pid" ]] && kill -0 "$api_pid" 2>/dev/null; then
    kill "$api_pid" 2>/dev/null || true
    wait "$api_pid" 2>/dev/null || true
  fi
  api_pid=""
}
cleanup() {
  local rc=$?
  stop_api
  if [[ $rc -ne 0 && -f "$work/api.log" ]]; then echo "--- last API log lines ---"; tail -n 20 "$work/api.log" || true; fi
  for db in "$src_db" "$dst_db"; do
    if [[ "$db" == crm_smoke_* ]]; then admin -c "DROP DATABASE IF EXISTS \"$db\" WITH (FORCE)" >/dev/null 2>&1 || true; fi
  done
  rm -rf -- "$work"
  [[ $rc -eq 0 ]] && echo && echo "SMOKE OK" || echo "SMOKE FAILED (exit $rc)"
  exit $rc
}
trap cleanup EXIT

# Per-database table counts: "<table> <rows>" sorted, for every table in schema public.
counts() {
  ( pg_export_from_url "$1"; psql -XAtq -F ' ' -c "
      SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text
      FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1" )
}
# One checksum over the control rows (ids and business columns of users, companies, memberships).
control() {
  ( pg_export_from_url "$1"; psql -XAtq -c "
      SELECT md5(
        (SELECT coalesce(string_agg(id::text || email || coalesce(password_hash, ''), ',' ORDER BY id), '') FROM users) || '|' ||
        (SELECT coalesce(string_agg(id::text || name || workspace_id::text, ',' ORDER BY id), '') FROM companies) || '|' ||
        (SELECT coalesce(string_agg(id::text || role::text, ',' ORDER BY id), '') FROM memberships))" )
}

secret() { node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))"; }
export JWT_ACCESS_SECRET="smoke_access_$(secret)"
export JWT_REFRESH_SECRET="smoke_refresh_$(secret)"
port="${SMOKE_API_PORT:-$((20000 + RANDOM % 20000))}"
attachments_src="$work/attachments-src"
attachments_dst="$work/attachments-dst"
mkdir -p "$attachments_src"
api="http://127.0.0.1:$port"

start_api() { # $1 = database URL, $2 = attachment dir
  # cwd is the empty temp dir on purpose: the API looks for .env files relative to its cwd and must not pick up a developer .env.
  ( cd "$work" && \
    NODE_ENV=production PORT="$port" DATABASE_URL="$1" STORAGE_LOCAL_DIR="$2" \
    CORS_ORIGIN=https://crm.example.test PASSWORD_RESET_URL=https://crm.example.test/reset-password \
    QUEUE_PREFIX="smoke-${id//_/-}" QUEUE_WORKER_ENABLED=false SESSION_CLEANUP_ENABLED=false \
    exec node "$root/apps/api/dist/main.js" ) >"$work/api.log" 2>&1 &
  api_pid=$!
  for _ in $(seq 1 60); do
    if curl -fsS "$api/ready" >/dev/null 2>&1; then return 0; fi
    kill -0 "$api_pid" 2>/dev/null || { echo "error: the API exited during startup" >&2; return 1; }
    sleep 1
  done
  echo "error: /ready did not become 200 within 60 s" >&2
  return 1
}
json() { node -e "const v=JSON.parse(require('fs').readFileSync(0,'utf8'));const r=($1);process.stdout.write(String(r))"; }

log "1. create database $src_db and migrate deploy"
admin -c "CREATE DATABASE \"$src_db\""
( cd "$root" && DATABASE_URL="$src_url" pnpm --filter @crm/api exec prisma migrate deploy ) 2>&1 | tail -n 4
migrations_src="$( ( pg_export_from_url "$src_url"; psql -XAtq -c 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL' ) )"
echo "migrations applied: $migrations_src"
[[ "$migrations_src" -gt 0 ]]

log "2. start the API (NODE_ENV=production, node dist/main.js) and wait for /ready"
start_api "$src_url" "$attachments_src"
echo "/ready -> $(curl -sS -o /dev/null -w '%{http_code}' "$api/ready"); /health -> $(curl -sS -o /dev/null -w '%{http_code}' "$api/health")"

log "3. create data through the API (2 accounts, 3 companies) and one attachment-directory file"
pw="Smoke-pass-$(secret)"
reg_headers="$work/reg.headers"
reg_body="$(curl -fsS -D "$reg_headers" -H 'content-type: application/json' -d "{\"email\":\"smoke-a@example.test\",\"password\":\"$pw\"}" "$api/v1/auth/register")"
curl -fsS -o /dev/null -H 'content-type: application/json' -d "{\"email\":\"smoke-b@example.test\",\"password\":\"$pw\"}" "$api/v1/auth/register"
ws="$(printf '%s' "$reg_body" | json 'v.workspaces[0].id')"
token="$(grep -i '^set-cookie: access_token=' "$reg_headers" | sed -E 's/^[^=]+=([^;]+);.*/\1/' | tr -d '\r')"
[[ -n "$ws" && -n "$token" ]]
for n in 1 2 3; do
  curl -fsS -o /dev/null -H "cookie: access_token=$token" -H 'content-type: application/json' \
    -d "{\"name\":\"Smoke company $n\"}" "$api/v1/workspaces/$ws/companies"
done
mkdir -p "$attachments_src/ab"
head -c 4096 /dev/urandom > "$attachments_src/ab/smoke-object.bin"
stop_api
counts "$src_url" > "$work/counts.src"
control "$src_url" > "$work/control.src"
grep -E '^(users|companies|memberships|workspaces) ' "$work/counts.src" | tr '\n' ';'; echo
grep -qx 'users 2' "$work/counts.src"; grep -qx 'companies 3' "$work/counts.src"

log "4. backup (scripts/backup.sh)"
DATABASE_URL="$src_url" STORAGE_LOCAL_DIR="$attachments_src" "$here/backup.sh" "$work/backup"

log "5. restore into a new database $dst_db (scripts/restore.sh)"
admin -c "CREATE DATABASE \"$dst_db\""
RESTORE_DATABASE_URL="$dst_url" "$here/restore.sh" "$work/backup" "$attachments_dst"
echo "-- restore must refuse a second run into the now non-empty database and attachment directory:"
if RESTORE_DATABASE_URL="$dst_url" "$here/restore.sh" "$work/backup" "$attachments_dst" >/dev/null 2>&1; then
  echo "error: restore into a non-empty database was NOT refused" >&2; exit 1
fi
echo "refused, as expected"

log "6. compare the restored database"
counts "$dst_url" > "$work/counts.dst"
control "$dst_url" > "$work/control.dst"
diff "$work/counts.src" "$work/counts.dst" && echo "row counts of $(wc -l < "$work/counts.dst") tables are identical"
diff "$work/control.src" "$work/control.dst" && echo "control checksum identical: $(cat "$work/control.dst")"
( cmp "$attachments_src/ab/smoke-object.bin" "$attachments_dst/ab/smoke-object.bin" ) && echo "attachment file identical"
( cd "$root" && DATABASE_URL="$dst_url" pnpm --filter @crm/api exec prisma migrate status ) 2>&1 | tail -n 2

log "7. start the API against the restored database: /ready and login with a restored account"
start_api "$dst_url" "$attachments_dst"
echo "/ready -> $(curl -sS -o /dev/null -w '%{http_code}' "$api/ready")"
code="$(curl -sS -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d "{\"email\":\"smoke-a@example.test\",\"password\":\"$pw\"}" "$api/v1/auth/login")"
echo "login (restored password hash) -> $code"
[[ "$code" == 200 ]]
n_companies="$(curl -fsS -H "cookie: access_token=$token" "$api/v1/workspaces/$ws/companies" | json 'Array.isArray(v) ? v.length : (v.items ?? v.data ?? []).length')"
echo "companies listed through the API (old access token still valid): $n_companies"
[[ "$n_companies" == 3 ]]
stop_api
