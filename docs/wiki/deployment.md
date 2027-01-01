# Deployment

MiGallery runs as a single Docker container (SvelteKit + Node) on port `3000`,
behind a reverse proxy terminating TLS for `gallery.mitv.fr`. The image is built
and published to GHCR by the CD. This page is the operational summary;
[MIGRATION.md](../MIGRATION.md) is the authoritative runbook for cloning
MiGallery onto a new server.

Media is **not** part of MiGallery's backup/migration: it lives in Immich on the
RAID. MiGallery migrates its own SQLite database (and, optionally, the Immich
database, via Immich's own procedure).

## Topology

| Element       | Detail                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------- |
| Runtime       | Docker container `migallery` (SvelteKit 3 on bun, adapter-bun), port 3000                                  |
| Data          | `data/` mounted as a volume (`<deploy-dir>/data`): SQLite + caches                                         |
| Image         | `ghcr.io/emse-students/migallery:latest` (built by CD)                                                     |
| CD            | `release.yml`: preflight -> `deploy.yml` (build-image -> deploy, self-hosted). **A push deploys nothing.** |
| Backups       | `scripts/backup-offsite.sh` -> offsite rsync to `<backup-host>` (root cron, 05:00)                         |
| Photo backend | Immich, separate stack, reachable at `IMMICH_BASE_URL`                                                     |

## The public Host, and how the container stops

The origin is NOT configured: adapter-bun derives it from the request's `Host` header and assumes
`https`. **The tunnel or proxy in front MUST forward the public Host unchanged** (the OIDC `redirect_uri`,
the canonical and OG URLs and the CSRF self-origin all come from it). A build never carries a host, so a
dev, preview or local build points at itself. Pinned by `tests/server-env.test.ts`.

`docker stop` sends SIGTERM: adapter-bun drains the listener and emits `sveltekit:shutdown`, and
`src/lib/server/shutdown.ts` (the listener adapter-bun does not provide) stops the timers, waits up to 10 s
for a face-erasure pass and exits 0. `stop_grace_period: 45s` in the compose file covers the 30 s drain
plus that wait; `scripts/test-with-server.mjs` sends a real SIGTERM on Linux and fails unless the server
exits 0 within 15 s.

## Configuration

The CD generates `.env` from GitHub repo secrets, `IMMICH_BASE_URL` included (the compose file
refuses to start without it). Non-secret values (MICONNECT_ISSUER, ports) have defaults in
`docker-compose.prod.yml`. The deploy directory is the `DEPLOY_DIR` secret, and the backup
destinations (`OFFSITE_HOST`, `IMMICH_BACKUP_DIR`) are secrets the deploy writes into
`scripts/backup.env` ([Backups](#backups)).

| Variable                                                   | Role                                                 |
| ---------------------------------------------------------- | ---------------------------------------------------- |
| `IMMICH_BASE_URL`                                          | Immich API base (`http://<immich-host>:2283`)        |
| `IMMICH_API_KEY` (secret)                                  | Immich API access; injected server-side by the proxy |
| `MICONNECT_ISSUER`                                         | Authentik issuer (`.../application/o/migallery`)     |
| `MICONNECT_CLIENT_ID` / `MICONNECT_CLIENT_SECRET` (secret) | OIDC client                                          |
| `DATABASE_PATH`                                            | SQLite path (`./data/migallery.db`)                  |
| `BODY_SIZE_LIMIT`                                          | max upload body (e.g. `20G`)                         |

## Dependency updates, and the merge that reaches production

Dependabot opens the pull requests (`.github/dependabot.yml`); **from there they are the same as
anybody's**. `arm-auto-merge.yml` arms GitHub's own auto-merge on every pull request in the
repository, and GitHub squash-merges each one the moment `CI passed` goes green.

**There is no sweep any more (deleted 2026-09-04).** `dependabot-auto-merge.yml` was ~300 lines on
an hourly cron: it enumerated the open Dependabot pull requests, decided for ITSELF whether each was
green, and merged them with its own `gh pr merge`. It existed because a `pull_request` run raised by
Dependabot **gets no secrets** - GitHub runs it as if it came from a fork - so no App token can be
minted in that context, and an arming made with `GITHUB_TOKEN` produces a merge that raises no
`push` event. `pull_request_target` runs in the base repository's context, WITH its secrets, for
every pull request, which is what makes one file enough. It is safe on that trigger for one specific
reason: **it never checks the pull request out.**

**What went with the sweep that DID NOT work.** Its staleness gate refused to merge a head whose
check suite described gates `main` no longer carried, and the only way to lift that refusal was to
rebuild the branch - which no identity a workflow can mint may do. `PUT /pulls/{n}/update-branch`
writes a merge commit authored by `github-actions[bot]`, which parks the re-triggered run in
`action_required` and makes Dependabot refuse the branch for good; and `@dependabot recreate` is
answered _"Sorry, only users with push access can use that command"_ - **including when the caller
is a GitHub App**, measured ten times out of ten on emse-students/canari. An App INSTALLATION is not
an account with push access. _A gate whose only remedy is unavailable is a stop, not a gate._

The question it was trying to answer is answered elsewhere and better: `ci.yml` runs on `push: main`
as well as on `pull_request`, so a merge that breaks the trunk turns `CI passed` red ON `main`, where
somebody looking at the repository sees it. That verdict is also what the release gate reads.

## Nothing deploys on a push - the release does

**Since 2026-09-04, and in every repository of the ecosystem** (user: _"Pour tous les repos, le push
sur main ne doit rien deployer, c'est la release qui le fait."_). A merge to `main` runs the CI and
stops there. The human gesture that ships is publishing a GitHub release:

```sh
gh release create v1.2.3 --generate-notes
```

`release.yml` then asks three questions, all of them in `.github/scripts/release-preflight.sh` so
they can be tested without a run - and they are, on both sides of every gate:

1. **Is the version a version?** A typo becomes a deployed image tag nobody can find again.
2. **Is the released commit on `main`?** Everything downstream reads the trunk.
3. **Did `CI passed` go green ON that commit?** Not "run the tests again" - `cd.yml`'s `run-ci` job
   did exactly that, and a second run is a second opinion about the same tree, the one that ships.
   **An absent check is refused too**: that is not a failure, it means nothing ever asked.

**A value reaches a workflow script through `env:`, never written into its text.** A `${{ }}`
expression inside a `run:` is substituted before the shell reads the script, so its value is read
as code; passed through `env:` it is data, and the script reads the variable. A tag name, an
event name, a login and a token all travel that way.
`.github/scripts/tests/workflow-expressions.test.sh` reads every workflow in CI and fails on an
expression found in a script; it first plants two in a sample, so its silence means something.

Only then does it call `deploy.yml` - which is `cd.yml`'s two jobs, now a **library with no trigger
of its own**. The image carries a `v<version>` tag alongside `latest`, so a running container is
traceable to a release rather than to a commit nobody remembers publishing. A second job packages
the tarball and attaches it to the release; it neither gates the deploy nor is gated by it.

**So a merged fix is not a shipped fix**, and that is the deliberate cost. Dependency updates merge
themselves and then WAIT; what they wait for is somebody deciding this is the tree that ships.

### The security pass can now block a merge

`code-analysis.yml` is a `workflow_call` library with no triggers of its own. CodeQL, the TruffleHog
secret scan, the oxlint/SonarCloud pass and the vulnerability audit ran on every pull request and
**could not block one**, because nothing required them - _a red tick nothing enforces is worse than
no tick, because it looks enforced._ `ci.yml` calls it as its `security` job and aggregates
everything into `CI passed`; `scheduled.yml` calls the same file nightly, which is the half a pull
request cannot see: a new advisory landing against code nobody touched.

**The lockfile stays at `lockfileVersion: 1`** - Dependabot cannot read v2, and the symptom of a v2
lockfile is an ABSENCE of pull requests, which nobody notices.

## Backups

A root cron runs `scripts/backup-offsite.sh` at 05:00 (after Immich's 02:00
dump), encrypting the MiGallery SQLite DB and the newest Immich dump and rsyncing them offsite to
`OFFSITE_HOST` (under `OFFSITE_PATH`, default `migallery-offsite/` in that account's home).
Restore with `scripts/restore-offsite.sh --yes` (the encrypted copy needs `RESTORE_GPG_KEY_FILE`). Both scripts read `OFFSITE_HOST` and
`IMMICH_BACKUP_DIR` from `scripts/backup.env`, which the deploy writes from the repository secrets
of the same names (`scripts/write-backup-env.sh` writes it), and refuse to run without them
(`scripts/backup-config.sh`); the deploy
directory is the one the scripts live in. The
in-app daily backup scheduler (`startBackupScheduler`, kicked off in
`hooks.server.ts`) produces local DB snapshots under `data/`.

**The offsite copies are encrypted (2027-01-01)**, the design of Canari's and Sky's backups: each
dump is gpg-encrypted to a PUBLIC key before the rsync, so the mirror receives `.gpg` only (plain
archives already there age out under the same retention). The host holds the public half
(`scripts/backup-recipient.pub`, written by the deploy from the repository variable
`BACKUP_GPG_RECIPIENT_PUB`; an absolute `BACKUP_GPG_RECIPIENT_FILE` wins), never the private one.
**There is no plain fallback**: a missing, private or malformed key, or a gpg failure, stops the
offsite copy and fails the run, and **a deploy without the variable fails**. After each upload a
checksum dry-run rsync compares the mirror copy with the file sent, so a truncated `.gpg` fails the
night. The local dump is written before anything touches the mirror. gpg runs in a container built on first use from
`scripts/Dockerfile.gpg`; nothing is installed on the host. The plain SQLite dump also stays on the
host, in `<deploy-dir>/backups-local/` (`MIGALLERY_BACKUP_DIR`, 14 days, readable by root only):
the fast restore. The Immich dump is encrypted through the temporary directory, so `TMPDIR` needs
room for it (set it on the cron line when `/tmp` is small).

Restoring: put the private key in a file for the length of the restore and export
`RESTORE_GPG_KEY_FILE` (and `RESTORE_GPG_PASSPHRASE_FILE` if it has a passphrase), then delete it.
An Immich dump fetched from the mirror is decrypted with `gpg --decrypt` on the machine that holds
the key.

### The nightly restore test

`scripts/restore-test.sh` (root cron, after the backup) restores the newest local dump into a
scratch directory (a newest dump older than 26 h is `status=stale`: no backup ran), runs `PRAGMA integrity_check`, requires a non-empty `users` table and a readable
`albums` table, and checks the gzip stream of the newest Immich dump (not loaded into Postgres). It
writes `migallery-restore-test.result` (`epoch`, `archive`, `status`, `detail`) beside the dumps. The
encrypted copy is not opened (its key is off the host). The host action, once:

```cron
30 5 * * * <deploy-dir>/scripts/restore-test.sh >> /var/log/migallery-restore-test.log 2>&1
```

Immich has its own dumps and restore procedure (see the Immich docs); MiGallery
does not manage Immich's data.

`.github/scripts/tests/backup-config.test.sh` (in CI, no network) runs both scripts against fakes
of `ssh`, `rsync` and `sqlite3`: a missing `backup.env`, an unknown key and an empty value each
stop before any ssh, the environment wins over the file, the file is read and never executed, and
no private address is written in the scripts. `.github/scripts/tests/backup.test.sh` covers the
encryption, the decryption and the restore test, with a throwaway gpg key.

### The last restore test

**2026-10-31, read-only, on the MiGallery host**: the newest `migallery-*.db.gz` fetched from the
offsite target into a scratch directory, `gunzip -t` OK, `PRAGMA integrity_check` `ok`, the
`users` table counted (non-zero), the scratch copy deleted. The offsite side held 15 MiGallery
archives (the 14-day retention) and the newest Immich dump passed `gzip -t` over its whole 2 GB.
The archive holds personal data, so a restore test runs on the host or on the offsite target,
**never on a workstation**. Repeat it before any change of target and before the old target goes.

### Moving the offsite to another server (WP-MIGALLERY-OFFSITE, decided 2026-10-18)

The copy still lands on the old Canari VM, which is to be wound down; the user decided it goes to
the Canari project's own offsite server. The target is the `OFFSITE_HOST` repository secret (and,
optionally, `OFFSITE_PATH`), so the move is secrets and a release, not a code change. The server's name stays in the operators'
private notes. In this order:

1. On the new offsite server: a dedicated account (not Canari's backup account) whose
   `authorized_keys` entry for the MiGallery host's root key is restricted to rsync into one
   directory (`rrsync`, `restrict`), and that directory created.
2. On the MiGallery host: `ssh-keyscan` the new server into root's `known_hosts`, then run
   `OFFSITE_HOST=<account>@<new-host> scripts/backup-offsite.sh` by hand (the environment wins
   over `backup.env`) and read the files arriving on the new side.
3. Set the `OFFSITE_HOST` secret (`account@host`, the dedicated account of step 1) and cut a
   release: the deploy rewrites `scripts/backup.env`, and the next 05:00 run uses it. The directory
   on the new side is the `OFFSITE_PATH` secret when one is set (relative to the account's home),
   else `migallery-offsite` (the scripts' default); the deploy overwrites the file, so a value
   written by hand into it does not survive. Read `/var/log/migallery-backup.log` the morning after.
   `IMMICH_BACKUP_DIR` is unchanged by the move.
4. **A restore test against the new target**, as above. `DB_DEST=/tmp/...` is not enough:
   **`restore-offsite.sh` stops and restarts the live container** whatever `DB_DEST` says, so fetch
   the archive with `rsync` into a scratch directory, `gunzip -t` it and open it with
   `sqlite3 ... 'PRAGMA integrity_check; SELECT count(*) FROM users;'`.
5. Only then: the old VM's `migallery-offsite/` is deleted with the VM, and the terms
   (`cgu_s3_hosting_body`, fr and en: "on the same local network") and their version date change
   if the new server is not on that network ([terms](terms.md)).

## Local development

```bash
bun run dev          # dev server with HMR
bun run build        # production build -> build/
bun run check        # svelte-kit sync + svelte-check
bun run lint         # oxlint + oxvelte
bun run test         # integration suite on a disposable DB, no Immich, never reads .env
```

The Husky pre-commit hook runs `bun run lint && bun run check` - oxlint, oxvelte and
svelte-check; keep all three green rather than bypassing the hook.

## The App token is minted per step, with the permissions that step needs (2026-12-20)

`actions/create-github-app-token@v3` mints a token with EVERY permission the shared
`canari-auto-merge` installation holds unless a `permission-<name>:` input narrows it. Every mint
here therefore names what it needs, and `.github/scripts/tests/app-token-permissions.test.mjs` (a
step of `ci.yml`) fails on a mint that names none, so a new one cannot quietly inherit the whole
installation. The authoritative table, with the reasoning for the `workflows` scope, is in the Canari
wiki (`docs/wiki/cicd.md`, "The App token is minted per step").

| Mint                 | Why it mints                          | Inputs                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `arm-auto-merge.yml` | arms and disarms merges, reads checks | OWNER-ONLY FILE, not narrowed yet: it should get `permission-pull-requests: write`, `permission-contents: write`, `permission-checks: read` (+ `permission-workflows: write` only if merging a pull request that edits `.github/workflows/*` is refused without it; unmeasured). `PENDING_OWNER` in the test names it, and the test fails the day the file is narrowed so the entry is deleted with the fix |

This repository mints nowhere else (no release or scheduled mint).
