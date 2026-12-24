# Data model

MiGallery's local database is a single SQLite file (`DATABASE_PATH`, default
`./data/migallery.db`), accessed synchronously through `bun:sqlite`
(`src/lib/db/database.ts`). The schema is `src/lib/db/schema.sql`.

The local DB stores **only what Immich does not**: identity/roles, album
visibility and permissions, favorites, photo-access consent, the face references
and matches of consenting members, logs and API keys. Media, thumbnails and the
underlying albums/assets live in Immich. IDs in the local DB match the
corresponding Immich UUIDs.

A second SQLite file, `data/faces.db` (`FACE_DATABASE_PATH`,
`src/lib/db/face-database.ts`), holds the face store: one sealed embedding per
detected face of the whole library. It is kept apart so that no backup copies it
([the face tables](#the-face-tables-two-files)). Until lot A8 ran (2026-11-01), Immich
also held its own faces, persons and embeddings; A8 deleted them.

## Tables

### `users`

| Column                            | Notes                                                                                                                                                                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id_user` TEXT PK                 | the OIDC `sub`                                                                                                                                                                                                                           |
| `name`, `first_name`, `last_name` | display identity                                                                                                                                                                                                                         |
| `photos_asset_id` TEXT            | the profile photo, one of the member's own face-matched photos (A6)                                                                                                                                                                      |
| `photos_asset_source` TEXT        | `chosen` (the member; an admin for them before 2026-11-10) or `default` (picked for them: [the default profile photo](face-matching-option-c.md#the-default-profile-photo-hotfix-2026-11-01)); a default may be replaced, a choice never |
| `role` TEXT                       | `admin` \| `user`, default `user` (the `mitviste` label was retired at `user_version` 6)                                                                                                                                                 |
| `promo` INTEGER                   | graduation year, **mirrored from the SSO, nulls included**                                                                                                                                                                               |
| `campus` TEXT                     | `saint-etienne` \| `gardanne`, from MiConnect's `campus` claim at every sign-in, NULL when absent ([governance](governance.md#campus-c1))                                                                                                |
| `formation` TEXT                  | e.g. `InfoCom`, `ICM`, …                                                                                                                                                                                                                 |

### `associations` and `association_members`

The association roster (S3, `PRAGMA user_version` 3): see [governance](governance.md). Written once by the
MiTV seed; read by nothing yet.

### `album_owners`

`album_owners(album_id, association_id, created_at)`, key `(album_id, association_id)` so several owners per
album are possible (S7, built: [co-ownership](governance.md#co-ownership-s7)). Backfilled to `mitv` for every album
at `PRAGMA user_version` 4, written for each new album, changed by `PATCH /api/albums/[id]`; an album never
has zero rows. Read by every access predicate. See [governance](governance.md#s4-every-album-has-an-owning-association).

### `association_audience_defaults` (`user_version` 12)

`association_audience_defaults(association_id PK, formations JSON, promo_back, updated_at)`: an
association's default audience, the formations and the rolling promo window N to N-`promo_back`. Additive,
seeded for MiTV and MiProd, read by the album wizard and editor only
([governance](governance.md#default-audience-of-an-association-owner-decisions-of-2026-12-24)).

### The selection rows (`user_version` 11)

`PRAGMA user_version` 11 rewrites every album's formation and promo rows as `pair` rows (the old cross product, one
pair each), after a backup and behind an assertion that no access answer moved
([governance](governance.md#one-visibility-question-owner-decisions-of-2026-12-23)).

### `album_campuses` (retired)

The campus LABEL of an album (a card caption and a filter) is gone: `PRAGMA user_version` 10 drops the table
after a backup ([governance](governance.md#co-ownership-s7)). The campus GRANT is a different thing and stays
(`album_permissions` kind `campus`).

### `asset_owners`

`asset_owners(asset_id, association_id, created_at)`, key `asset_id`, no foreign key. Written once per upload
by the Immich proxy (S6c); answers only for a photo that sits in no album. **No row means MiTV.** See
[governance](governance.md#s6c-a-photo-in-no-album-has-an-owning-association).

### `albums` and permissions

- `albums(id, name, date, location, visibility, visible, cover_asset_id, cover_asset_type,
  legacy_link_open)` - `visibility` is `private | authenticated | unlisted` (default `private`);
  `visible` toggles listing; `legacy_link_open` is 1 while an unlisted album still answers to its
  bare album id as its link.
- `album_share_tokens(id, album_id, token UNIQUE, created_by, created_at, expires_at, revoked_at)` -
  the share links of an unlisted album (`expires_at` NULL = never); cascades on album delete.
  See [albums-and-permissions](albums-and-permissions.md#share-links).
- `album_permissions(album_id, kind, value)` - unified permissions table,
  `PRIMARY KEY (album_id, kind, value)`. `kind` is one of `user | tag | formation_all
  | promo_all | pair | campus` (plus the LEGACY `formation` and `promo`, read as a cross product until converted) and `value` holds the corresponding id/tag/formation name/promo year
  (promo stored as text) or, for `pair`, `FORMATION|PROMO` (a formation AND a promo, `user_version` 11,
  [one question](albums-and-permissions.md#one-question-who-can-see-this-album-2026-12-23)). `formation_all` and `promo_all`
  rows open the WHOLE formation or promo; the legacy `formation` and `promo` kinds keep their old cross-product meaning and are rewritten as `pair` rows. Replaces four legacy tables
  (`album_user_permissions`, `album_formation_permissions`,
  `album_promo_permissions`, `album_tag_permissions`), which were backfilled into
  this table and dropped by the `database.ts` migration at `PRAGMA user_version 2`.

Cascades on album delete. Access resolution combines this with visibility in
`explainAlbumAccess` (see [albums-and-permissions.md](albums-and-permissions.md)).

### `user_favorites`

`user_favorites(user_id, asset_id, created_at)` - per-user favorite photos, kept
in MiGallery (not pushed to Immich). Managed via `/api/favorites`.

### `photo_access_permissions`

`photo_access_permissions(owner_id, authorized_id, created_at)` - RGPD consent for
the CV directory: `owner_id` lets `authorized_id` view their face-linked photos
(see [photos-cv.md](photos-cv.md)).

### `logs`

`logs(id, timestamp, actor, event_type, target_type, target_id, details, ip)` -
audit trail (uploads, deletes, logins, API-key usage), written by
`logEvent` (`src/lib/server/logs.ts`) and browsable under `/admin/logs`.

**What a row records.** `actor` is the acting account's `id_user` (the real admin
while impersonating). A write that EDITS something records what changed, not the
new state: `details.changes` is `{ field: [from, to] }` for the fields that moved
(`src/lib/server/audit-changes.ts`), and an album edit adds `access: { added,
removed }` for its `album_permissions`; a save that changed nothing writes no row.
The rows by action:

| Row                                                    | `details`                                                                         |
| ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `import asset`                                         | `originalName` (the `x-original-name` header both upload paths send), `duplicate` |
| `update album`, `action: add_assets` / `remove_assets` | `count`, `assetIds` - what Immich actually added or removed                       |
| `update album`, `action: set_cover`                    | `from`, `to` - the cover asset replaced and the new one                           |
| `update album` (edit)                                  | `changes`, `access`                                                               |
| `create album` / `delete album`                        | `name` (kept on delete: the row outlives the album)                               |
| `update user`                                          | `changes`, `faceLinkChanged` (the face link is never copied into the log)         |
| `delete asset`                                         | `count`, `ids` (`target_id` is `bulk`)                                            |

Rows written before 2026-11-26 hold the new state only (`{ name, date, ... }`);
the page shows them as such. **A cover change wrote no row before that date**, so
who changed a cover earlier cannot be read back from this table.

**The page is a feed, not the table** (`src/lib/audit-feed.ts`, pure, pinned by
`tests/audit-feed.test.ts`). Rows fold into entries: an upload (one `import` and
one `add_assets` row per photo) reads as one entry naming its album; consecutive
deletions of one actor are summed. Only CONSECUTIVE rows of the same actor and
the same kind fold, and a pause over 10 minutes starts a new entry - a
presentation rule; nothing stored changes. Names come from `users` and `albums`
at read time (a deleted album from its `create`/`delete` row). A page reads 2000
rows and pages by row id (`?before=`), the last entry deferred to the next page
when it may continue past the window.

**Retention: 90 days.** `purgeOldLogs` deletes older rows; `startLogRetention`
(`hooks.server.ts`) runs it a minute after start, then daily, in-process like the
backup scheduler. Each row's own `timestamp` decides, so a missed day only makes
the next run delete more. Pinned by `tests/logs-retention.test.ts`.

**`ip` comes from ONE trusted source**, SvelteKit's `getClientAddress()`. In
production `docker-compose.prod.yml` sets adapter-bun's
`ADDRESS_HEADER=cf-connecting-ip`: the reverse proxy in front of the app sets that
header to the address it was reached from, overwriting any value the client sent.
`X-Forwarded-For` is never read: its first value is whatever the client chose to
send, and it used to be stored whole. When no address is available
(`getClientAddress()` throws) the row records NULL, never a guess, and the fault
is logged once per process at error level.

**The invariant this rests on: the app must only be reachable through the reverse
proxy.** A header the proxy sets is only evidence if nothing else can reach the
listener. `docker-compose.prod.yml` therefore binds the container's port to
`127.0.0.1` - a property of the file and not of a firewall - and no other service
of this repository calls the container by a network address.

**What reaches what, exactly (since the face store, 2026-10-31).** The container is on two
Docker networks. Its own compose network holds MiGallery alone. `migallery-face-ml` is internal
(no route out) and holds MiGallery and Immich's model service ONLY, which the deploy checks
([MIGRATION](../MIGRATION.md)). So:

- MiGallery reaches the model service (`immich-machine-learning:3003`) and nothing else of Immich
  by network: not its database, not its server (that one only through `IMMICH_BASE_URL`, as before).
- **The model service can reach MiGallery's listener directly**, without the proxy, and so could
  send any `cf-connecting-ip` it likes. That is the one exception to the invariant above: it
  trusts Immich's model container as much as Immich itself is trusted. Nothing else can.

`avatar_revocations(id_user, salt, revoked_at)` holds the salt of a user whose signed avatar links were
revoked. It is keyed by id_user with no foreign key ON PURPOSE: it survives the deletion of the account,
so a user recreated at their next sign-in does not re-validate old URLs. Account deletion rotates the salt in its own transaction; the pseudonymous id then stays here as a tombstone (an id and a random salt, no personal data) while the audit-log scrub removes it everywhere else
([api-reference.md](api-reference.md#the-signed-avatar-url)).

### `face_consents`

`face_consents(id, user_id, created_at, version, source, withdrawn_at)` - the record that a
member agreed to link their face: when, under which terms version (`src/lib/legal.ts`
`TERMS_VERSION`) and how (`selfie`, `admin`, or `legacy` for a link that predates the table,
backfilled at start; its `created_at` is the backfill date, not the consent date - the owner holds
that proof). A withdrawal sets `withdrawn_at`; an account deletion cascades. See
[photos-cv.md](photos-cv.md#consent-record).

### The face tables, two files

The face store of option C ([face-matching-option-c](face-matching-option-c.md), the reference
for the mechanism). Every embedding is a float16 512-d vector sealed with AES-256-GCM under
`FACE_STORE_KEY`, bound to its member (a reference) or to its asset and face index (a detected
face), and tagged with its model.

| Table                      | File           | Holds                                                                                                                                                                                                                 | Whose                                      | Written by                                                                       | Backed up |
| -------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------- | --------- |
| `face_embeddings`          | `faces.db`     | one sealed embedding per detected face, its box and image size, the detector score (NULL when seeded)                                                                                                                 | **everyone photographed, non-members too** | ingestion (A3), the seed (A7); its rows go with their asset (`removeAssetFaces`) | **no**    |
| `face_assets`              | `faces.db`     | per asset: `pending` / `done` / `failed`, attempts, last error, absent listings                                                                                                                                       | assets                                     | ingestion (A3), the seed (A7)                                                    | **no**    |
| `face_store_state`         | `faces.db`     | `last_counted_listing_at` (`seeded_at` is a leftover of the deleted A7 seed, no longer read)                                                                                                                          | -                                          | the seed (A7), ingestion (A3)                                                    | **no**    |
| `face_references`          | `migallery.db` | up to 15 sealed reference embeddings per member and model (`selfie`, `photo`, `matched`, `admin`, `seed`), with the face and capture date each came from (v2), a trigger holding the cap; never returned by any route | consenting members                         | enrolment and a confirmed answer (A5), the seed's carry-over of the links (A7)   | yes       |
| `face_matches`             | `migallery.db` | which member a face was given to (`auto` at a distance <= 0.5, `suggested` up to 0.62), the distance and runner-up, the member's answer (`pending` / `confirmed` / `rejected`)                                        | consenting members                         | the match engine only (A4), `claimFace` for the seed's profile photos (A7)       | yes       |
| `face_negatives`           | `migallery.db` | faces v2: up to 30 sealed "Pas moi" embeddings per member and model, withholding their lookalikes from that member only; never returned by any route                                                                  | consenting members                         | a rejection (A5, v2)                                                             | yes       |
| `face_reference_selection` | `migallery.db` | faces v2: which selection version last chose a member's references (the background re-selection's durable marker)                                                                                                     | consenting members                         | `face-reference-upgrade.ts`                                                      | yes       |
| `face_consents`            | `migallery.db` | see above                                                                                                                                                                                                             | members                                    | enrolment (A5), an admin link, the legacy backfill                               | yes       |

**Erasure.** A member's withdrawal, an unlink and an account deletion run `eraseLocalFaceData`
(`src/lib/server/face-erasure.ts`): their references and matches go and their consent closes in
ONE transaction, their crops (`data/cache/faces/members/<hash>/`, not in any backup) right after
the commit ([photos-cv](photos-cv.md#erasure)). `face_references` and `face_matches` also cascade
on the account row. The rows of `faces.db` are never part of a member's erasure: they carry no
member, and go with their asset. **The whole store is erased by deleting `faces.db` or rotating
`FACE_STORE_KEY`.**

**The A1 table in `migallery.db`.** A1 created `face_embeddings` there; no code path ever wrote it,
and A3 drops it at start when it is empty (a non-empty one is left and reported).

### `face_crop_erasures`

`face_crop_erasures(id, user_id, requested_at)`: a member's crop directory owed for deletion,
written in the transaction that erases their face data (`eraseLocalFaceData`) and deleted once the
directory is gone (`src/lib/server/face-erasure.ts`). No foreign key: the account is usually
deleted in that same transaction. See [photos-cv](photos-cv.md#erasure).

### `face_erasures` (retired)

Dropped at `user_version` 8 (2026-12-19) with `users.photos_id`: its only job was clearing an Immich
person's name, and Immich's persons were deleted on 2026-11-01 (lot A8). A face erasure is now
complete inside MiGallery ([photos-cv.md](photos-cv.md#erasure)).

### `sessions`

`sessions(token, id_user, impersonated_id_user, created_at, expires_at)` - the
server-side half of the login cookie, which carries the opaque `token` and
nothing else. Deleting a row logs that session out everywhere; both foreign keys
cascade, so deleting a user removes their sessions and ends any impersonation of
them. See [authentication.md](authentication.md).

### `api_keys`

`api_keys(id, key_hash, label, scopes, revoked, created_at, owner_id, expires_at, album_scope)` -
hashed external API keys with scopes, an owner (the admin who made it), an expiry and an album scope
(NULL = unscoped); `api_key_albums(key_id, album_id)` holds the albums of a `list` scope. See
[authentication.md](authentication.md#api-keys).

## Backups

The DB is backed up daily (scheduler started in `hooks.server.ts`, `src/lib/server/backup.ts`,
the last 10 copies kept under `data/backups/`) and pushed offsite (`scripts/backup-offsite.sh`,
about 14 days; see [deployment.md](deployment.md)). Both copy `migallery.db` only, so the face
references, matches and consents are in the backups and **`data/faces.db` is in none**: a lost
store is seeded or recomputed from the photographs ([face-matching-option-c](face-matching-option-c.md#1-what-is-decided),
about 22 hours of the model service once Immich no longer holds the vectors). The face crops under
`data/cache/` are not backed up either. Media is not backed up here - it lives in Immich on the
RAID and is handled by Immich's own backup; the offsite Immich database dumps (about 7 days) held
Immich's own faces, persons and embeddings until lot A8 deleted them on 2026-11-01 (the last dump
holding them is gone offsite on 2026-11-09 and on the host on 2026-11-15; an encrypted copy of what
A8 deleted is deleted on 2026-12-01).

## Connections to the database file

`openSqliteFile` (`src/lib/db/database.ts`) opens every SQLite file the app uses with `foreign_keys = ON`, `secure_delete = ON` and a 5-second `busy_timeout`. The last one is for the day another connection to the same file (the server and the test suite, a backup, a second process) holds the write lock: the write waits for it instead of failing at once with "database is locked". The test helper that opens the run database (`openTestDatabase`) sets the same wait; `tests/sqlite-busy-timeout.test.ts` pins both.
