#!/bin/sh
# One logical backup (V3 feature 13 §7 drill 4). Uses the standard PG* environment variables for the connection, so it
# works against any PostgreSQL. Writes a custom-format dump, removes dumps older than the retention, and writes a metrics
# file for the node exporter's textfile collector (the backup-age alert reads it). Safe to run by hand.
#
#   BACKUP_DIR=/backups PGHOST=... PGUSER=... PGPASSWORD=... PGDATABASE=... sh deploy/backup/backup.sh
set -eu

DIR="${BACKUP_DIR:-./backups}"
KEEP_DAYS="${BACKUP_RETENTION_DAYS:-14}"
mkdir -p "$DIR"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$DIR/dayboard-$STAMP.dump"
TMP="$FILE.partial"
START="$(date +%s)"

# -Fc: custom format (restorable table by table, compressed). --no-owner/--no-acl: restore into any role.
if pg_dump -Fc --no-owner --no-acl -f "$TMP"; then
  mv "$TMP" "$FILE"
else
  rm -f "$TMP"
  echo "backup failed" >&2
  exit 1
fi

END="$(date +%s)"
SIZE="$(wc -c < "$FILE" | tr -d ' ')"
# A dump that is nearly empty is a failed backup that did not say so.
if [ "$SIZE" -lt 1024 ]; then
  echo "backup is suspiciously small ($SIZE bytes)" >&2
  exit 1
fi

find "$DIR" -name 'dayboard-*.dump' -type f -mtime "+$KEEP_DAYS" -delete

cat > "$DIR/backup.prom.tmp" <<PROM
# HELP dayboard_backup_last_success_timestamp_seconds When the last backup finished.
# TYPE dayboard_backup_last_success_timestamp_seconds gauge
dayboard_backup_last_success_timestamp_seconds $END
# HELP dayboard_backup_last_size_bytes Size of the last backup.
# TYPE dayboard_backup_last_size_bytes gauge
dayboard_backup_last_size_bytes $SIZE
# HELP dayboard_backup_last_duration_seconds How long the last backup took.
# TYPE dayboard_backup_last_duration_seconds gauge
dayboard_backup_last_duration_seconds $((END - START))
PROM
mv "$DIR/backup.prom.tmp" "$DIR/backup.prom"

echo "backup ok: $FILE ($SIZE bytes, $((END - START)) s)"
