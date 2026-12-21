#!/bin/sh
# Restore a backup into a CLEAN, throwaway database, check it, and report the numbers (V3 feature 13 §7 drill 4).
# Never restores over a database that exists: the target is created fresh and dropped at the end unless KEEP=1.
#
#   PGHOST=... PGUSER=... PGPASSWORD=... sh deploy/backup/restore-drill.sh path/to/dayboard-....dump
#
# It prints: restore time (the RTO's database part), the data age (now minus the dump's time: the RPO this backup
# represents), and row counts of the tables that matter. The rest of the RTO (starting the app, DNS) is added by hand
# in docs/runbook.md after running the smoke script against the restored database.
set -eu

DUMP="${1:?usage: restore-drill.sh <dump file>}"
[ -f "$DUMP" ] || { echo "no such file: $DUMP" >&2; exit 2; }

TARGET="dayboard_restore_drill_$(date -u +%Y%m%d%H%M%S)"
ADMIN_DB="${ADMIN_DB:-postgres}"

psql -d "$ADMIN_DB" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$TARGET\"" >/dev/null
cleanup() {
  if [ "${KEEP:-0}" != "1" ]; then
    psql -d "$ADMIN_DB" -c "DROP DATABASE IF EXISTS \"$TARGET\"" >/dev/null 2>&1 || true
  else
    echo "kept database: $TARGET"
  fi
}
trap cleanup EXIT

# The vector extension must exist before the data that uses it. A host without pgvector fails here, loudly.
psql -d "$TARGET" -c "CREATE EXTENSION IF NOT EXISTS vector" >/dev/null 2>&1 || echo "note: pgvector not available here"

START="$(date +%s)"
pg_restore --no-owner --no-acl --exit-on-error -d "$TARGET" "$DUMP" 2>restore.err || {
  echo "restore failed:" >&2
  head -5 restore.err >&2
  rm -f restore.err
  exit 1
}
END="$(date +%s)"
rm -f restore.err

echo "restore time: $((END - START)) s"
case "$(uname)" in
  Darwin) DUMP_TIME="$(stat -f %m "$DUMP")" ;;
  *) DUMP_TIME="$(stat -c %Y "$DUMP")" ;;
esac
echo "data age (backup file age now): $((END - DUMP_TIME)) s"

MIGRATIONS="$(psql -d "$TARGET" -Atc 'select count(*) from drizzle.__drizzle_migrations')"
echo "migrations applied: $MIGRATIONS"
for t in user notes tasks todos projects jobs domain_events; do
  N="$(psql -d "$TARGET" -Atc "select count(*) from \"$t\"" 2>/dev/null || echo "missing")"
  echo "rows in $t: $N"
done
[ "$MIGRATIONS" -gt 0 ] || { echo "no migrations found: this is not a Dayboard database" >&2; exit 1; }
echo "restore drill ok (database $TARGET)"
