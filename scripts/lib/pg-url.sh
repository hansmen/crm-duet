#!/usr/bin/env bash
# Sourced helper (CRM-049): turns a postgresql:// URL into PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE variables.
# Passwords therefore never appear on a command line (visible in `ps`); libpq reads them from the environment.
# Usage:  pg_export_from_url "$SOME_URL"      (then run psql / pg_dump / pg_restore without a connection string)
# The Prisma-only query part (?schema=public) is dropped; other query parameters are not supported and are refused.

pg_urldecode() {
  # libpq/Prisma keep '+' literal in URLs; escape backslashes so %b only expands the %XX sequences.
  local data="${1//\\/\\\\}"
  printf '%b' "${data//%/\\x}"
}

pg_export_from_url() {
  local url="$1"
  local re='^postgres(ql)?://([^:@/]+)(:([^@]*))?@([^:/?]+)(:([0-9]+))?/([^?]+)(\?(.*))?$'
  if [[ ! "$url" =~ $re ]]; then
    echo "error: not a postgresql://user[:password]@host[:port]/database URL (value not shown)" >&2
    return 1
  fi
  local query="${BASH_REMATCH[10]:-}"
  if [[ -n "$query" && "$query" != "schema=public" ]]; then
    echo "error: only the '?schema=public' query is supported in database URLs" >&2
    return 1
  fi
  export PGUSER PGHOST PGPORT PGDATABASE
  PGUSER="$(pg_urldecode "${BASH_REMATCH[2]}")"
  if [[ -n "${BASH_REMATCH[4]:-}" ]]; then
    export PGPASSWORD
    PGPASSWORD="$(pg_urldecode "${BASH_REMATCH[4]}")"
  fi
  PGHOST="${BASH_REMATCH[5]}"
  PGPORT="${BASH_REMATCH[7]:-5432}"
  PGDATABASE="$(pg_urldecode "${BASH_REMATCH[8]}")"
}

# Database names are interpolated into SQL by the smoke script only; accept a conservative charset.
pg_assert_safe_name() {
  [[ "$1" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || { echo "error: unsafe database name '$1'" >&2; return 1; }
}
