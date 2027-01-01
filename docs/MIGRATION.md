# MiGallery migration / cloning to a new server

MiGallery runs as a Docker container (image published on GHCR by the CD). Almost all
deployment is automated; this document covers manual bootstrap of
a new server and data restoration.

> Media is **not** backed up/migrated (it lives in Immich, on the
> RAID). We migrate the MiGallery database and, if desired, the Immich database.

## Deployment architecture

| Element | Detail                                                                                                      |
| ------- | ----------------------------------------------------------------------------------------------------------- |
| Runtime | `migallery` Docker container (SvelteKit + Node), port 3000                                                  |
| Data    | `data/` mounted as volume (`<deploy-dir>/data`): SQLite + caches                                            |
| Image   | `ghcr.io/emse-students/migallery:latest` (built by CD)                                                      |
| CD      | `.github/workflows/release.yml`: preflight -> `deploy.yml` (build-image -> deploy). A push deploys nothing. |
| Backups | `scripts/backup-offsite.sh` -> offsite rsync to `<backup-host>` (root cron 05h)                             |

## 0. Prerequisites

- Docker Engine + `docker compose` plugin.
- A self-hosted GitHub Actions runner (label `self-hosted`) whose user
  is a member of the `docker` group.
- Immich already installed and reachable (MiGallery is an overlay on top of it).

## 1. Self-hosted runner

GitHub -> repo -> Settings -> Actions -> Runners -> New self-hosted runner, then
install as a service. The runner user must be able to run `docker`
(`sudo usermod -aG docker <user>` then restart the runner service).

## 2. GitHub Secrets

The CD generates `.env` from repo secrets (Settings -> Secrets -> Actions):

| Secret                                            | Role                                                                             |
| ------------------------------------------------- | -------------------------------------------------------------------------------- |
| `IMMICH_API_KEY`                                  | access to the Immich API                                                         |
| `MICONNECT_CLIENT_ID` / `MICONNECT_CLIENT_SECRET` | OIDC Authentik                                                                   |
| `AVATAR_SIGNING_KEY`                              | signed avatar URLs                                                               |
| `FACE_STORE_KEY`                                  | seals the face store, 64 hex (`openssl rand -hex 32`); losing it loses the store |
| `IMMICH_BASE_URL`                                 | `http://<immich-host>:2283`, as reached from the container                       |
| `DEPLOY_DIR`                                      | `<deploy-dir>`, where the runner writes `.env`, the compose file and `scripts/`  |
| `OFFSITE_HOST`                                    | `<backup-account>@<backup-host>`, the offsite backup target                      |
| `IMMICH_BACKUP_DIR`                               | the directory of Immich's own nightly dumps on the host                          |

The deploy refuses to run while any of them is missing. `OFFSITE_HOST` and `IMMICH_BACKUP_DIR`
never reach `.env`: the deploy writes them into `<deploy-dir>/scripts/backup.env`, which both
backup scripts read (`scripts/backup-config.sh`). Non-secret values (MICONNECT_ISSUER, ports...)
have defaults in `docker-compose.prod.yml`, overridable if needed - among them `FACE_ML_URL`, and
`CANARI_HANDOFF_ISSUER` / `CANARI_HANDOFF_JWKS`, the one Canari estate whose sign-in handoff tokens
are accepted and its public keys ([authentication](wiki/authentication.md#signed-in-from-canari-the-sign-in-handoff)).
The Canari new-photo notices are optional and OFF by default: the repository VARIABLES
`CANARI_NOTICES_ENABLED` (`1`) and `CANARI_NOTICES_URL`, and the SECRET `MIGALLERY_NOTICE_KEY` (the
same value as Canari's). With the variable unset none of the three is written; set, the deploy
refuses to run without the other two ([canari-notices](wiki/canari-notices.md#environment)).
After a COMPROMISE of Canari's handoff key (not an ordinary rotation), restart this container right
after Canari's deploy, so the cached old key dies at once rather than within a minute.

**The face model network.** MiGallery reaches Immich's model service, and nothing else of Immich,
over `migallery-face-ml`: an internal Docker network holding those two containers only (owner,
2026-10-31). The deploy creates it when missing and refuses to go on unless it is internal, the
model service is on it, and no other container is - stopped containers included, since a stopped
container keeps its networks and would rejoin on its next start. On the host, Immich's own compose attaches its machine-learning service:

```yaml
services:
  immich-machine-learning:
    networks: [default, migallery-face-ml]
networks:
  migallery-face-ml:
    external: true
```

then `docker compose up -d immich-machine-learning` in Immich's directory
([face-matching-option-c](wiki/face-matching-option-c.md)).

## 3. SSH access for offsite backup

The backup pushes to `<backup-host>` as root, which runs the cron. On the new server, add the
backup host's key to root's `known_hosts`; on the backup host, authorize root@<server>'s public key
for the backup account and create `~/migallery-offsite/` in its home.

The offsite copies are encrypted to a PUBLIC key: set the repository VARIABLE
`BACKUP_GPG_RECIPIENT_PUB` (armored text, the private half stays off the server) before the first
deploy. Without it the deploy fails, and `backup-offsite.sh` never sends a plain copy.

## 4. First deployment

Trigger the CD (push on `main` or Actions -> Run workflow). It builds the image,
pushes it to GHCR, generates `.env`, then `docker compose up -d` on the server.

## 5. Data restoration

### MiGallery (our database)

```bash
# the offsite copy is encrypted: put the private key in a file for the length of the restore
RESTORE_GPG_KEY_FILE=<key-file> ./scripts/restore-offsite.sh --yes   # latest backup from the offsite host
```

### Immich (optional)

Immich produces its own dumps (`library/backups/immich-db-backup-*.sql.gz`),
copied offsite to `~/migallery-offsite/immich/` on the backup host. Restoration follows
the **official Immich procedure** (recreating the database with its vector
extensions):

```bash
# Retrieve the dump from the backup host, then (see Immich docs):
#   docker compose down
#   (recreate the db volume)
#   docker compose up -d database
#   gunzip < immich-db-backup-*.sql.gz | docker exec -i immich_postgres psql -U postgres
#   docker compose up -d
```

See https://immich.app/docs/administration/backup-and-restore for the exact version.

## 6. Recurring backups

Root cron on the server (after the Immich dump at 02h):

```cron
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
0 5 * * * <deploy-dir>/scripts/backup-offsite.sh >> /var/log/migallery-backup.log 2>&1
30 5 * * * <deploy-dir>/scripts/restore-test.sh >> /var/log/migallery-restore-test.log 2>&1
```

**`TMPDIR` needs room for one encrypted Immich dump (about 2 GB)**: `backup-offsite.sh` writes it
there before sending it. If `/tmp` is small or a tmpfs, add `TMPDIR=<dir-with-room>` to the crontab.

## Checklist

- [ ] Docker + compose, self-hosted runner (docker group)
- [ ] GitHub Secrets created
- [ ] SSH server -> backup host for offsite
- [ ] CD green (image + deployment)
- [ ] MiGallery database restored
- [ ] (opt) Immich database restored
- [ ] Backup cron installed
- [ ] Reverse proxy / DNS / TLS to port 3000
