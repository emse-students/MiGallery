#!/usr/bin/env bash
#
# Writes `backup.env`, the file backup-config.sh reads, from the environment the deploy hands it.
#
# OFFSITE_HOST and IMMICH_BACKUP_DIR are required. OFFSITE_PATH is optional: it is written only when
# set and non-empty, so an unset repository secret leaves the scripts' own default
# (`migallery-offsite`, relative to the backup account's home) in force instead of an empty key.
# A value holding a newline or CR is refused: it would write a second key into the file.
#
# Usage: write-backup-env.sh <output-file>
set -euo pipefail

log() { printf '[write-backup-env] %s\n' "$*" >&2; }
fail() { printf '[write-backup-env] ERROR %s\n' "$*" >&2; exit 1; }

out="${1:-}"
[ -n "$out" ] || fail "usage: write-backup-env.sh <output-file>"
log "writing ${out}"

for key in OFFSITE_HOST IMMICH_BACKUP_DIR; do
  [ -n "${!key:-}" ] || fail "${key} is not set"
done
for key in OFFSITE_HOST IMMICH_BACKUP_DIR OFFSITE_PATH; do
  case "${!key:-}" in
    *$'\n'* | *$'\r'*) fail "${key} holds a line break" ;;
  esac
done

umask 077
{
  printf 'OFFSITE_HOST=%s\n' "$OFFSITE_HOST"
  printf 'IMMICH_BACKUP_DIR=%s\n' "$IMMICH_BACKUP_DIR"
  if [ -n "${OFFSITE_PATH:-}" ]; then
    printf 'OFFSITE_PATH=%s\n' "$OFFSITE_PATH"
  else
    log "OFFSITE_PATH unset: the scripts' default directory applies"
  fi
} >"$out"
