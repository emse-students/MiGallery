#!/usr/bin/env bash
#
# THE NIGHTLY RESTORE TEST of the offsite backup's dumps: a backup is believed because it restored,
# not because it was written. Same shape and same verdict file as Sky's and Canari's restore-test.sh.
#
#   1. takes the newest local dump backup-offsite.sh kept (MIGALLERY_BACKUP_DIR), the very bytes
#      the offsite copy is encrypted from; a newest dump OLDER THAN 26 h is `status=stale` (no
#      backup ran, and yesterday's restoring proves nothing). It is then decompressed into a
#      scratch directory: a truncated gzip fails here;
#   2. PRAGMA integrity_check, then the SENTINEL: `users` is not empty and `albums` can be read
#      (a restore of an empty base is no restore);
#   3. tests the gzip stream of the newest Immich dump, when IMMICH_BACKUP_DIR is configured
#      (INCLUDE_IMMICH=0 skips it). It does NOT load that dump into a Postgres: Immich's own.
#
# It never touches the production database: it only reads the archive. restore-offsite.sh is the
# destructive one; this is its harmless twin. THE ENCRYPTED OFFSITE COPY IS NOT OPENED HERE: its
# private key is off the host on purpose.
#
# THE RESULT is `migallery-restore-test.result` beside the dumps (key=value: epoch, archive,
# status, detail; status is ok, failed or stale), written atomically whatever the outcome.
#
# Scheduling is the host's (a root crontab line after the backup); no new tool: sqlite3 and gzip.
#
set -uo pipefail

log() { printf '[migallery-restore-test] %s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
fail() { printf '[migallery-restore-test] ERROR %s\n' "$*" >&2; exit 1; }

# shellcheck source=scripts/backup-config.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/backup-config.sh"
# No key is required: the dumps are local. The directory and IMMICH_BACKUP_DIR come from backup.env.
# shellcheck disable=SC2119
load_backup_config

INCLUDE_IMMICH="${INCLUDE_IMMICH:-1}"
RESULT_FILE="${MIGALLERY_RESTORE_TEST_RESULT:-$MIGALLERY_BACKUP_DIR/migallery-restore-test.result}"
# A nightly dump, plus two hours for a slow run.
MAX_DUMP_AGE_HOURS=26
ARCHIVE_NAME=""
WORK=""

trap '[ -z "$WORK" ] || rm -rf "$WORK"' EXIT

# write_result STATUS DETAIL - a failed write is itself loud and returns non-zero.
write_result() {
  local status="$1" detail="$2" tmp
  tmp="$RESULT_FILE.tmp.$$"
  if {
    printf 'epoch=%s\n' "$(date +%s)"
    printf 'archive=%s\n' "$ARCHIVE_NAME"
    printf 'status=%s\n' "$status"
    printf 'detail=%s\n' "$(printf '%s' "$detail" | tr '\n' ' ' | cut -c1-300)"
  } >"$tmp" && mv "$tmp" "$RESULT_FILE"; then
    log "result written: status=$status archive=${ARCHIVE_NAME:-none} ($detail)"
  else
    log "ERROR: cannot write $RESULT_FILE - the reader will see a stale or missing result"
    rm -f "$tmp"
    return 1
  fi
}

fail_run() {
  log "FAILED: $1"
  write_result failed "$1"
  exit 1
}

main() {
  log "start: MIGALLERY_BACKUP_DIR=$MIGALLERY_BACKUP_DIR"
  command -v sqlite3 >/dev/null || fail_run "sqlite3 is not on this host"
  local archive
  archive="$(find "$MIGALLERY_BACKUP_DIR" -maxdepth 1 -name 'migallery-*.db.gz' -type f 2>/dev/null | sort | tail -1)"
  [ -n "$archive" ] || fail_run "no migallery-*.db.gz in the backup directory"
  ARCHIVE_NAME="$(basename "$archive")"
  log "decision: testing the newest dump $ARCHIVE_NAME"
  local age_h
  age_h=$((($(date +%s) - $(stat -c %Y "$archive")) / 3600))
  if [ "$age_h" -ge "$MAX_DUMP_AGE_HOURS" ]; then
    log "STALE: the newest dump is ${age_h} h old (limit ${MAX_DUMP_AGE_HOURS} h)"
    write_result stale "the newest dump is ${age_h} h old: no backup since"
    exit 1
  fi

  WORK="$(mktemp -d)" || fail_run "cannot create a scratch directory"
  gzip -dc "$archive" >"$WORK/migallery.db" 2>"$WORK/gzip.err" \
    || fail_run "the dump does not decompress: $(head -c 200 "$WORK/gzip.err")"
  [ -s "$WORK/migallery.db" ] || fail_run "the restored database is empty"

  local check users
  check="$(sqlite3 "$WORK/migallery.db" 'PRAGMA integrity_check;' 2>&1)" \
    || fail_run "the restored file is not a readable database: $check"
  [ "$check" = ok ] || fail_run "integrity_check: $check"
  users="$(sqlite3 "$WORK/migallery.db" 'SELECT count(*) FROM users;' 2>&1)" \
    || fail_run "sentinel: the users table cannot be read: $users"
  [ "${users:-0}" -gt 0 ] || fail_run "sentinel: the restored users table is empty"
  sqlite3 "$WORK/migallery.db" 'SELECT count(*) FROM albums;' >/dev/null 2>&1 \
    || fail_run "sentinel: the albums table cannot be read"
  log "sentinel: users=$users"

  local immich="not checked" latest
  if [ "$INCLUDE_IMMICH" = "1" ] && [ -n "${IMMICH_BACKUP_DIR:-}" ]; then
    latest="$(find "$IMMICH_BACKUP_DIR" -maxdepth 1 -name 'immich-db-backup-*.sql.gz' -type f -printf '%T@ %p\n' 2>/dev/null | sort -n | tail -1 | cut -d' ' -f2-)"
    [ -n "$latest" ] || fail_run "no immich-db-backup-*.sql.gz in the Immich dump directory"
    log "testing the gzip stream of $(basename "$latest")"
    gzip -t "$latest" 2>"$WORK/immich.err" \
      || fail_run "the Immich dump is not a whole gzip stream: $(head -c 200 "$WORK/immich.err")"
    immich="gzip ok"
  else
    log "Immich dump not checked (INCLUDE_IMMICH=$INCLUDE_IMMICH, IMMICH_BACKUP_DIR=${IMMICH_BACKUP_DIR:-unset})"
  fi

  write_result ok "database restored (users=$users), Immich dump $immich" || exit 1
  log "done: $ARCHIVE_NAME restored and verified"
}

main "$@"
