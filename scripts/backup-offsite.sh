#!/usr/bin/env bash
#
# Sauvegarde offsite de MiGallery (et, en option, du dump de la base Immich)
# vers OFFSITE_HOST (un serveur du meme reseau local).
#
# - Base MiGallery : dump SQLite coherent via l API de sauvegarde en ligne
#   (sqlite3 ".backup", WAL-safe), gzip, puis envoi rsync offsite.
# - Base Immich : on ne re-dumpe pas ; Immich produit deja un dump SQL quotidien
#   (library/backups/immich-db-backup-*.sql.gz) avec ses extensions vector. On
#   envoie simplement le plus recent offsite. Les medias (sur le RAID) sont exclus.
#
# - LES COPIES OFFSITE SONT CHIFFREES (encrypt-offsite.sh) avant de quitter l hote, vers une cle
#   PUBLIQUE : le miroir ne recoit que des `.gpg`, jamais de copie en clair, meme en cas d echec.
#   Le dump SQLite reste aussi en clair sur l hote (MIGALLERY_BACKUP_DIR) : restauration rapide, et
#   c est lui que restore-test.sh ouvre chaque nuit.
#
# Tourne sur le serveur de production (root, via cron). L offsite utilise la cle
# SSH de root, autorisee pour le compte de sauvegarde sur OFFSITE_HOST.
#
set -euo pipefail
# The dumps hold personal data: nothing this script writes is readable by another account.
umask 077

log() { printf '[migallery-backup] %s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
fail() { printf '[migallery-backup] ERROR %s\n' "$*" >&2; exit 1; }

# ── Configuration (surchargeable via l environnement) ─────────────────────────
INCLUDE_IMMICH="${INCLUDE_IMMICH:-1}"
# OFFSITE_HOST and IMMICH_BACKUP_DIR come from the deploy-written backup.env (backup-config.sh);
# the Immich dump directory is required only when the Immich dump is sent.
# shellcheck source=scripts/backup-config.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/backup-config.sh"
if [ "$INCLUDE_IMMICH" = "1" ]; then
  load_backup_config OFFSITE_HOST IMMICH_BACKUP_DIR
else
  load_backup_config OFFSITE_HOST
fi
# The deploy syncs this script into <deploy-dir>/scripts, so its parent IS the deploy directory.
MIGALLERY_DIR="${MIGALLERY_DIR:-$(dirname "$BACKUP_SCRIPTS_DIR")}"
MIGALLERY_DB="${MIGALLERY_DB:-$MIGALLERY_DIR/data/migallery.db}"
OFFSITE_PATH="${OFFSITE_PATH:-migallery-offsite}"   # relatif au home du compte de sauvegarde
MIGALLERY_RETENTION_DAYS="${MIGALLERY_RETENTION_DAYS:-14}"
MIGALLERY_LOCAL_RETENTION_DAYS="${MIGALLERY_LOCAL_RETENTION_DAYS:-14}"
IMMICH_RETENTION_DAYS="${IMMICH_RETENTION_DAYS:-7}"   # dumps ~1 Go : retention courte

SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10)

command -v sqlite3 >/dev/null || fail "sqlite3 CLI requis (apt-get install sqlite3)"
command -v rsync >/dev/null || fail "rsync requis"
command -v docker >/dev/null || fail "docker requis (chiffrement de la copie offsite)"
[ -f "$MIGALLERY_DB" ] || fail "base MiGallery introuvable: $MIGALLERY_DB"

SCRIPT_DIR="$BACKUP_SCRIPTS_DIR"
# shellcheck source=scripts/encrypt-offsite.sh
. "$SCRIPT_DIR/encrypt-offsite.sh"

TS="$(date '+%Y%m%d-%H%M%S')"
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/migallery-backup.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

# verify_mirrored FILE DIR - FAILS the night unless the copy on the mirror is byte for byte FILE.
# A dry-run checksum rsync lists the file again (a `<f` or `>f` line) when the two differ, so a
# truncated or corrupt upload is loud. No shell command is needed on the mirror.
verify_mirrored() {
  local file="$1" dir="$2" diff
  log "verify_mirrored: $(basename "$file")"
  diff="$(rsync -n -c -i "$file" "$OFFSITE_HOST:$dir/")" \
    || fail "verification impossible de la copie offsite $(basename "$file")"
  if printf '%s\n' "$diff" | grep -q '^[<>]f'; then
    fail "la copie offsite de $(basename "$file") differe du fichier envoye (tronquee ou corrompue)"
  fi
}

# ── 1. Base MiGallery (dump coherent + gzip + offsite) ────────────────────────
log "Dump SQLite MiGallery (online backup)..."
sqlite3 "$MIGALLERY_DB" ".backup '$STAGE/migallery-$TS.db'"
gzip "$STAGE/migallery-$TS.db"
mkdir -p "$MIGALLERY_BACKUP_DIR"
cp "$STAGE/migallery-$TS.db.gz" "$MIGALLERY_BACKUP_DIR/"
find "$MIGALLERY_BACKUP_DIR" -maxdepth 1 -name 'migallery-*.db.gz' -type f \
  -mtime "+$MIGALLERY_LOCAL_RETENTION_DAYS" -delete || log "WARN purge locale incomplete"
log "Dump pret ($(du -h "$STAGE/migallery-$TS.db.gz" | cut -f1)), chiffrement puis envoi offsite..."
# Everything above is local: a mirror outage from here on still leaves tonight's dump on the host.
# The paths and retentions are LOCAL settings and must expand here, not on the remote
# shell - that is what the single quotes inside the double-quoted command are for.
# shellcheck disable=SC2029
ssh "${SSH_OPTS[@]}" "$OFFSITE_HOST" "mkdir -p '$OFFSITE_PATH/migallery' '$OFFSITE_PATH/immich'"

encrypt_for_offsite "$STAGE/migallery-$TS.db.gz" "$STAGE/migallery-$TS.db.gz.gpg" \
  || fail "chiffrement impossible: le dump local est ecrit, rien n est parti offsite"
rsync -a --partial "$STAGE/migallery-$TS.db.gz.gpg" "$OFFSITE_HOST:$OFFSITE_PATH/migallery/"
verify_mirrored "$STAGE/migallery-$TS.db.gz.gpg" "$OFFSITE_PATH/migallery"
# Same as above: LOCAL settings, meant to reach the remote shell already expanded.
# shellcheck disable=SC2029
ssh "${SSH_OPTS[@]}" "$OFFSITE_HOST" \
  "find '$OFFSITE_PATH/migallery' \( -name 'migallery-*.db.gz' -o -name 'migallery-*.db.gz.gpg' \) -type f -mtime +$MIGALLERY_RETENTION_DAYS -delete" \
  || log "WARN purge offsite MiGallery incomplete"
log "MiGallery offsite OK"

# ── 2. Dump Immich (le plus recent, deja produit par Immich) -> offsite ───────
if [ "$INCLUDE_IMMICH" = "1" ]; then
  if [ -d "$IMMICH_BACKUP_DIR" ]; then
    # The names are generated by this very script, so `ls -1t` is safe and is the
    # shortest way to say "newest".
    # shellcheck disable=SC2012
    LATEST_IMMICH="$(ls -1t "$IMMICH_BACKUP_DIR"/immich-db-backup-*.sql.gz 2>/dev/null | head -1 || true)"
    if [ -n "$LATEST_IMMICH" ]; then
      log "Envoi du dump Immich $(basename "$LATEST_IMMICH") ($(du -h "$LATEST_IMMICH" | cut -f1))..."
      IMMICH_ENCRYPTED="$STAGE/$(basename "$LATEST_IMMICH").gpg"
      encrypt_for_offsite "$LATEST_IMMICH" "$IMMICH_ENCRYPTED" \
        || fail "chiffrement du dump Immich impossible: il n est pas parti offsite"
      rsync -a --partial "$IMMICH_ENCRYPTED" "$OFFSITE_HOST:$OFFSITE_PATH/immich/"
      verify_mirrored "$IMMICH_ENCRYPTED" "$OFFSITE_PATH/immich"
      # Same as above: LOCAL settings, meant to reach the remote shell already expanded.
      # shellcheck disable=SC2029
      ssh "${SSH_OPTS[@]}" "$OFFSITE_HOST" \
        "find '$OFFSITE_PATH/immich' \( -name 'immich-db-backup-*.sql.gz' -o -name 'immich-db-backup-*.sql.gz.gpg' \) -type f -mtime +$IMMICH_RETENTION_DAYS -delete" \
        || log "WARN purge offsite Immich incomplete"
      log "Immich offsite OK"
    else
      log "WARN aucun dump Immich dans $IMMICH_BACKUP_DIR"
    fi
  else
    log "WARN dossier de dumps Immich introuvable: $IMMICH_BACKUP_DIR"
  fi
fi

log "Sauvegarde offsite terminee."
