#!/usr/bin/env bash
# Restore of a backup made by scripts/backup.sh into an EMPTY database (CRM-049).
#
#   RESTORE_DATABASE_URL=postgresql://user:pass@host:5432/crm_restored scripts/restore.sh <backup-dir> [attachments-target-dir]
#
# Safety rules:
#   * The target is given explicitly in RESTORE_DATABASE_URL (DATABASE_URL is deliberately NOT used as a fallback,
#     so a restore never hits the production database by accident). The database must exist and be empty.
#   * Checksums from MANIFEST.txt are verified before anything is changed.
#   * Attachments are extracted only into a missing or empty directory (second argument, or STORAGE_LOCAL_DIR).
#   * Passwords travel via PGPASSWORD, never on a command line.
# Afterwards run `prisma migrate deploy` (a no-op when the backup is current) before starting a newer API version.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/pg-url.sh
source "$here/lib/pg-url.sh"

dir="${1:-}"
[[ -n "$dir" && -d "$dir" ]] || { echo "usage: RESTORE_DATABASE_URL=... $0 <backup-dir> [attachments-target-dir]" >&2; exit 2; }
[[ -n "${RESTORE_DATABASE_URL:-}" ]] || { echo "error: RESTORE_DATABASE_URL is not set (the target database must be named explicitly)" >&2; exit 2; }
attach_target="${2:-${STORAGE_LOCAL_DIR:-}}"

echo "verifying checksums in '$dir'"
(cd "$dir" && sha256sum --check --strict MANIFEST.txt)

pg_export_from_url "$RESTORE_DATABASE_URL"
echo "target database: '$PGDATABASE' on $PGHOST:$PGPORT"
psql -XAtq -c 'SELECT 1' > /dev/null || { echo "error: cannot connect; the target database must exist (createdb first)" >&2; exit 1; }

objects="$(psql -XAtq -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast') AND c.relkind IN ('r','v','m','S','p')")"
if [[ "$objects" != "0" ]]; then
  echo "error: target database '$PGDATABASE' is not empty ($objects relations); refusing to restore" >&2
  exit 1
fi

if [[ -f "$dir/attachments.tar.gz" ]]; then
  [[ -n "$attach_target" ]] || { echo "error: the backup has attachments; pass a target directory or set STORAGE_LOCAL_DIR" >&2; exit 2; }
  if [[ -d "$attach_target" && -n "$(ls -A "$attach_target")" ]]; then
    echo "error: attachment target '$attach_target' is not empty; refusing to restore" >&2
    exit 1
  fi
fi

echo "restoring database"
pg_restore --no-owner --exit-on-error --single-transaction --dbname="$PGDATABASE" "$dir/db.dump"

if [[ -f "$dir/attachments.tar.gz" ]]; then
  echo "restoring attachments into '$attach_target'"
  mkdir -p "$attach_target"
  tar -xzf "$dir/attachments.tar.gz" -C "$attach_target"
fi

echo "restore finished; tables in schema public: $(psql -XAtq -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")"
