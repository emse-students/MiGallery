#!/usr/bin/env bash
#
# Self-tests for the offsite encryption (`scripts/encrypt-offsite.sh`, as `backup-offsite.sh` and
# `restore-offsite.sh` use it) and for `scripts/restore-test.sh`, asserted on BOTH sides of each
# decision: a gate known to pass is not a gate known to be able to refuse.
#
# NO DOCKER AND NO NETWORK, BUT REAL CRYPTOGRAPHY: the fake `docker run` hands the gpg arguments to
# the machine's own `gpg` (mounts mapped back to paths), with a key pair generated for this run, so
# a dump really is encrypted to the public half and really is restored with the private one.
# `rsync` copies into a mirror directory and `ssh` records its call. Needs gpg and sqlite3.
#
# Usage: .github/scripts/tests/backup.test.sh   (no arguments)
set -uo pipefail

scripts=$(cd "$(dirname "$0")/../../../scripts" && pwd)
work=$(mktemp -d)
keyhome="$work/keyhome"
cleanup() {
  GNUPGHOME="$keyhome" gpgconf --kill all >/dev/null 2>&1
  rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$work/bin" "$work/immich" "$keyhome" "$work/mirror"
chmod 700 "$keyhome"
failures=0

pass() { echo "PASS $1"; }
flunk() {
  echo "FAIL $1"
  [ -z "${2:-}" ] || echo "     ${2//$'\n'/$'\n'     }"
  failures=$((failures + 1))
}
# check WHAT CONDITION-EXIT-CODE [OUTPUT]
check() { if [ "$2" -eq 0 ]; then pass "$1"; else flunk "$1" "${3:-}"; fi; }
yes_if() { if "$@"; then echo 0; else echo 1; fi; }

# --- fixtures -----------------------------------------------------------------------------------
gpg --homedir "$keyhome" --batch --quiet --pinentry-mode loopback --passphrase '' \
  --quick-generate-key 'test@example.invalid' default default never >/dev/null 2>&1 \
  || { echo "cannot generate the test key"; exit 2; }
gpg --homedir "$keyhome" --batch --armor --export >"$work/recipient.pub"
gpg --homedir "$keyhome" --batch --armor --pinentry-mode loopback --passphrase '' \
  --export-secret-keys >"$work/private.asc"

make_db() { # $1 path, $2 number of users
  rm -f "$1"
  sqlite3 "$1" 'CREATE TABLE users (id_user TEXT); CREATE TABLE albums (id TEXT);'
  local i
  for ((i = 0; i < $2; i++)); do sqlite3 "$1" "INSERT INTO users VALUES ('u$i')"; done
}
make_db "$work/good.db" 3
make_db "$work/empty.db" 0
printf 'PostgreSQL database dump, invented for this test\n' | gzip >"$work/immich/immich-db-backup-20261231T020000.sql.gz"

# --- the fakes ----------------------------------------------------------------------------------
cat >"$work/bin/docker" <<'FAKE'
#!/usr/bin/env bash
echo "docker $*" >>"$FAKE_LOG"
[ "$1" = run ] || exit 0
shift
home="" recipient="" key="" net=""
while [ $# -gt 0 ]; do
  case "$1" in
    -v)
      case "$2" in
        *:/gnupg) home="${2%:/gnupg}" ;;
        *:/recipient.pub:ro) recipient="${2%:/recipient.pub:ro}" ;;
        *:/key:ro) key="${2%:/key:ro}" ;;
      esac
      shift 2 ;;
    --network) net="$2"; shift 2 ;;
    --user | --tmpfs) shift 2 ;;
    --rm | -i | --read-only) shift ;;
    *) shift; break ;; # the image name: what follows is gpg's
  esac
done
[ "$net" = none ] || { echo "gpg container with a network" >&2; exit 4; }
[ "${FAKE_GPG:-ok}" = fail ] && { cat >/dev/null; exit 2; }
args=()
for a in "$@"; do
  case "$a" in
    /gnupg) args+=("$home") ;;
    /recipient.pub) args+=("$recipient") ;;
    /key) args+=("$key") ;;
    *) args+=("$a") ;;
  esac
done
chmod 700 "$home"
gpg "${args[@]}"
rc=$?
GNUPGHOME="$home" gpgconf --kill all >/dev/null 2>&1
exit "$rc"
FAKE
# Copies into the mirror directory; `-n` is the verification's dry run, answered by the real rsync
# when there is one (CI), else by `cmp`. FAKE_RSYNC=truncate cuts every upload short.
cat >"$work/bin/rsync" <<'FAKE'
#!/usr/bin/env bash
echo "rsync $*" >>"$FAKE_LOG"
src="${@: -2:1}"
copy="$FAKE_MIRROR/$(basename "$src")"
if [ "$1" = -n ]; then
  [ -n "${REAL_RSYNC:-}" ] && exec "$REAL_RSYNC" -n -c -i "$src" "$FAKE_MIRROR/"
  cmp -s "$src" "$copy" || echo "<f+++++++++ $(basename "$src")"
  exit 0
fi
if [ "${FAKE_RSYNC:-ok}" = truncate ]; then head -c 20 "$src" >"$copy"; else cp "$src" "$copy"; fi
FAKE
cat >"$work/bin/ssh" <<'FAKE'
#!/usr/bin/env bash
echo "ssh $*" >>"$FAKE_LOG"
exit 0
FAKE
chmod +x "$work/bin/docker" "$work/bin/rsync" "$work/bin/ssh"

REAL_RSYNC="$(command -v rsync || true)"
export REAL_RSYNC
export FAKE_LOG="$work/fake.log"
export FAKE_MIRROR="$work/mirror"
export PATH="$work/bin:$PATH"

# ================================================================================================
echo "=== the offsite copies are encrypted, and never fall back to plain ==="
run_backup() { # $1 app dir, $2 recipient file; prints the output, returns the exit code
  mkdir -p "$1/data"
  cp "$work/good.db" "$1/data/migallery.db"
  OFFSITE_HOST='backup@mirror.invalid' IMMICH_BACKUP_DIR="$work/immich" \
    MIGALLERY_DIR="$1" BACKUP_GPG_RECIPIENT_FILE="$2" BACKUP_ENV_FILE="$work/none.env" \
    bash "$scripts/backup-offsite.sh" 2>&1
}
reset_fakes() { rm -f "$FAKE_MIRROR"/*; : >"$FAKE_LOG"; }

app="$work/app"
reset_fakes
out=$(run_backup "$app" "$work/recipient.pub"); rc=$?
check 'a backup with a public key succeeds' "$rc" "$out"
n_gpg=$(find "$FAKE_MIRROR" -name '*.gpg' | wc -l)
n_plain=$(find "$FAKE_MIRROR" -type f ! -name '*.gpg' | wc -l)
check 'the mirror receives the two .gpg and nothing plain' "$(yes_if [ "$n_gpg" -eq 2 -a "$n_plain" -eq 0 ])" "gpg=$n_gpg plain=$n_plain"
local_dump=$(find "$app/backups-local" -name 'migallery-*.db.gz' | head -1)
check 'the local dump stays plain' "$(yes_if [ -n "$local_dump" ])"

for case_ in 'private key:'"$work/private.asc" 'missing file:'"$work/absent.pub"; do
  label="${case_%%:*}"; keyfile="${case_#*:}"
  reset_fakes
  out=$(run_backup "$work/app-$label" "$keyfile"); rc=$?
  check "a $label stops the run" "$(yes_if [ "$rc" -ne 0 ])" "$out"
  check "a $label sends nothing offsite" "$(yes_if [ -z "$(ls "$FAKE_MIRROR")" ])"
  check "a $label still leaves the local dump" "$(yes_if [ -n "$(find "$work/app-$label/backups-local" -name '*.db.gz')" ])"
done

reset_fakes
out=$(FAKE_GPG=fail run_backup "$work/app-gpgfail" "$work/recipient.pub"); rc=$?
check 'a gpg failure stops the run and sends nothing' "$(yes_if [ "$rc" -ne 0 -a -z "$(ls "$FAKE_MIRROR")" ])" "$out"

reset_fakes
out=$(FAKE_RSYNC=truncate run_backup "$work/app-truncated" "$work/recipient.pub"); rc=$?
check 'a truncated upload fails the run' "$(yes_if [ "$rc" -ne 0 ])" "$out"
echo "$out" | grep -q 'differe du fichier envoye'; check 'and says the mirror copy differs' $? "$out"

reset_fakes
printf '#!/usr/bin/env bash\nexit 255\n' >"$work/bin/ssh.down"; chmod +x "$work/bin/ssh.down"
cp "$work/bin/ssh" "$work/ssh.up"; cp "$work/bin/ssh.down" "$work/bin/ssh"
out=$(run_backup "$work/app-down" "$work/recipient.pub"); rc=$?
cp "$work/ssh.up" "$work/bin/ssh"
check 'an unreachable mirror fails the run' "$(yes_if [ "$rc" -ne 0 ])" "$out"
check 'and still leaves a fresh local dump' "$(yes_if [ -n "$(find "$work/app-down/backups-local" -name '*.db.gz' 2>/dev/null)" ])" "$out"

# ================================================================================================
echo "=== restore-offsite.sh opens an encrypted copy ==="
reset_fakes
run_backup "$app" "$work/recipient.pub" >/dev/null
enc=$(find "$FAKE_MIRROR" -name 'migallery-*.db.gz.gpg' | head -1)
target="$work/restore"; mkdir -p "$target"
run_restore() {
  DEPLOY_DIR="$target" BACKUP_ENV_FILE="$work/none.env" \
    bash "$scripts/restore-offsite.sh" "$enc" --yes 2>&1
}
out=$(run_restore); rc=$?
check 'an encrypted copy without the private key is refused' "$(yes_if [ "$rc" -ne 0 ])" "$out"
check 'a refused decryption touches no database' "$(yes_if [ ! -e "$target/data/migallery.db" ])"
out=$(RESTORE_GPG_KEY_FILE="$work/private.asc" run_restore); rc=$?
check 'an encrypted copy with the private key restores' "$rc" "$out"
restored=$(sqlite3 "$target/data/migallery.db" 'SELECT count(*) FROM users' 2>&1)
check 'the restored database holds the backed up rows' "$(yes_if [ "$restored" = 3 ])" "$restored"

echo "=== and the Immich copy decrypts to the dump that was sent ==="
plain="$work/immich.out"
out=$(
  log() { echo "$*"; }
  SCRIPT_DIR="$scripts"
  # shellcheck source=scripts/encrypt-offsite.sh
  . "$scripts/encrypt-offsite.sh"
  RESTORE_GPG_KEY_FILE="$work/private.asc" decrypt_offsite "$(find "$FAKE_MIRROR" -name 'immich-*.gpg')" "$plain" 2>&1
)
check 'the Immich copy is byte for byte the dump' "$(yes_if cmp -s "$plain" "$work/immich/immich-db-backup-20261231T020000.sql.gz")" "$out"

# ================================================================================================
echo "=== the nightly restore test ==="
run_rt() { # $1 backup dir; prints the output, returns the exit code
  MIGALLERY_BACKUP_DIR="$1" IMMICH_BACKUP_DIR="$work/immich" BACKUP_ENV_FILE="$work/none.env" \
    bash "$scripts/restore-test.sh" 2>&1
}
result_of() { sed -n "s/^$2=//p" "$1/migallery-restore-test.result"; }
dump() { mkdir -p "$1"; gzip -c "$2" >"$1/migallery-20261231-050000.db.gz"; }

dir="$work/r-good"; dump "$dir" "$work/good.db"
out=$(run_rt "$dir"); rc=$?
check 'a good dump restores' "$rc" "$out"
check 'the verdict says status=ok' "$(yes_if [ "$(result_of "$dir" status)" = ok ])" "$out"
check 'the verdict has exactly the four keys, in order' \
  "$(yes_if [ "$(sed 's/=.*//' "$dir/migallery-restore-test.result" | tr '\n' ' ')" = 'epoch archive status detail ' ])"
result_of "$dir" detail | grep -q 'users=3'; check 'the verdict carries the users count' $?

expect_failure() { # $1 label, $2 dir, $3 expected text in the detail
  local out rc
  out=$(run_rt "$2"); rc=$?
  check "$1: the run exits non-zero" "$(yes_if [ "$rc" -ne 0 ])" "$out"
  check "$1: the verdict says status=failed" "$(yes_if [ "$(result_of "$2" status)" = failed ])"
  result_of "$2" detail | grep -qi "$3"; check "$1: the detail names the cause" $? "$(result_of "$2" detail)"
}

dir="$work/r-stale"; dump "$dir" "$work/good.db"
touch -d "@$(($(date +%s) - 27 * 3600))" "$dir/migallery-20261231-050000.db.gz"
out=$(run_rt "$dir"); rc=$?
check 'a dump older than 26 h: the run exits non-zero' "$(yes_if [ "$rc" -ne 0 ])" "$out"
check 'a dump older than 26 h: the verdict says status=stale' "$(yes_if [ "$(result_of "$dir" status)" = stale ])" "$out"

dir="$work/r-empty"; dump "$dir" "$work/empty.db"
expect_failure 'an empty users table' "$dir" 'users table is empty'
dir="$work/r-junk"; printf 'not a database, just text\n' >"$work/junk.db"; dump "$dir" "$work/junk.db"
expect_failure 'a file that is no database' "$dir" 'not a readable database'
dir="$work/r-trunc"; dump "$dir" "$work/good.db"
head -c 60 "$dir/migallery-20261231-050000.db.gz" >"$dir/part" && mv "$dir/part" "$dir/migallery-20261231-050000.db.gz"
expect_failure 'a truncated dump' "$dir" 'does not decompress'
dir="$work/r-none"; mkdir -p "$dir"
expect_failure 'a directory with no dump' "$dir" 'no migallery'
dir="$work/r-immich"; dump "$dir" "$work/good.db"
printf 'torn' >"$work/immich/immich-db-backup-20270101T020000.sql.gz"
touch -d '2030-01-01' "$work/immich/immich-db-backup-20270101T020000.sql.gz"
expect_failure 'a torn Immich dump' "$dir" 'Immich dump'

echo
if [ "$failures" -ne 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
echo "all passed"
