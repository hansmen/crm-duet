#!/usr/bin/env bash
# Backup of the CRM database and the local attachment directory (CRM-049).
#
#   DATABASE_URL=postgresql://user:pass@host:5432/crm scripts/backup.sh <output-dir>
#
# Environment:
#   DATABASE_URL        database to dump (required; the password is passed to pg_dump via PGPASSWORD, never as an argument)
#   STORAGE_LOCAL_DIR   local attachment directory to archive (optional; skipped with a notice when unset or missing)
# Output (<output-dir> must not exist or be empty):
#   db.dump             pg_dump custom format (-Fc)
#   attachments.tar.gz  the attachment directory (only when it exists)
#   MANIFEST.txt        sha256 checksums of the files above (verified by restore.sh)
#   backup.info         UTC timestamp, tool versions and table counts at backup time (informational)
# S3 attachments (STORAGE_DRIVER=s3) are NOT covered: use bucket versioning / replication of the provider.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/pg-url.sh
source "$here/lib/pg-url.sh"

out="${1:-}"
[[ -n "$out" ]] || { echo "usage: DATABASE_URL=... $0 <output-dir>" >&2; exit 2; }
[[ -n "${DATABASE_URL:-}" ]] || { echo "error: DATABASE_URL is not set" >&2; exit 2; }

if [[ -d "$out" && -n "$(ls -A "$out")" ]]; then
  echo "error: output directory '$out' is not empty" >&2
  exit 1
fi
mkdir -p "$out"

pg_export_from_url "$DATABASE_URL"
echo "dumping database '$PGDATABASE' on $PGHOST:$PGPORT"
umask 077
pg_dump --format=custom --no-owner --file="$out/db.dump"

files=(db.dump)
storage="${STORAGE_LOCAL_DIR:-}"
if [[ -n "$storage" && -d "$storage" ]]; then
  echo "archiving attachment directory '$storage'"
  tar -czf "$out/attachments.tar.gz" -C "$storage" .
  files+=(attachments.tar.gz)
else
  echo "notice: no local attachment directory (STORAGE_LOCAL_DIR unset or missing); attachments are not part of this backup"
fi

(cd "$out" && sha256sum "${files[@]}" > MANIFEST.txt)
{
  echo "created_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "pg_dump=$(pg_dump --version)"
  echo "database=$PGDATABASE"
  echo "migrations_applied=$(psql -XAtq -c 'SELECT count(*) FROM _prisma_migrations' 2>/dev/null || echo unknown)"
} > "$out/backup.info"

echo "backup written to '$out':"
ls -l "$out"
