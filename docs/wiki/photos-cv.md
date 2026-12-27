# Photos CV and photo-access consent

MiGallery shows each member the photos their face is in ("Mes photos") and their PhotoCV
portraits, guarded by an explicit, RGPD-conscious consent model. Since lot A6
([face-matching-option-c.md](face-matching-option-c.md#a6---the-read-side)) every one of those
reads comes from MiGallery's own `face_matches` table, keyed on the member's USER id. Nothing
reads an Immich person or face any more, and the proxy refuses every such call.

## There is no people directory

There is no trombinoscope page and, since A6, no endpoint listing Immich's people: the
`/api/people/people/**`, `/api/people/person/**` and `/api/faces/**` routes are deleted. The
CV-specific logic lives in `src/lib/photos-cv/` (the PhotoCV album) and
`src/lib/server/face-photos.ts` (a member's photos).

## "My photos" (mes-photos)

`/mes-photos` shows the photos in which the signed-in member's face appears: the faces they hold
in `face_matches` that are `auto`, or `suggested` and confirmed by them (`VISIBLE_MATCH_SQL`, the
one spelling). A face waiting for their answer is not one of their photos yet; the page links to
`/mes-photos/confirmer` when some wait. The assets are fetched from Immich BY ID, in batches
(`searchAssetsByIds`), and the answer is checked: an asset that was not asked for, or a next
page, fails the request (500) rather than show photos that are not theirs.

- `GET /api/users/[userId]/photos-stream?in_album=true|false` - a member's photos as NDJSON;
  `false` leaves out the PhotoCV album ("Mes photos"), `true` keeps only it ("Mes photos CV"), no
  value gives every photo (the profile photo picker). Images only, newest first.
- `GET /api/users/me/face/matches` - the faces waiting for the member's answer, as
  `{ asset_id, face_index }` and nothing else; `POST` (A5) answers one.
- `GET /api/users/me/face/crops/[assetId]/[faceIndex]` - the picture of one face the member
  holds now, cut server-side from the box in `faces.db`, cached in the member's own directory
  (`data/cache/faces/members/<hash of the id>/`), `private, no-store`. 404 for any face they do
  not hold, whoever holds it; 403 to an impersonated session; an API key holds no face (401).
- `PUT /api/users/me/profile-photo` - `{ asset_id }`: the profile photo, among the member's own
  photos only (404 otherwise), its face confirmed; a `user_id` naming anyone else is a 403, admins
  included (2026-11-10).
- `GET /api/users/[username]/avatar` - cut around the member's own face in that photo; 404 when
  they chose none or the photo is no longer one of theirs.

## Photo-access consent (RGPD)

Face-matched photos are biometric-adjacent personal data, so seeing someone else's
"my photos" requires that person's **explicit consent**. This is the
`photo_access_permissions` table:

```
photo_access_permissions(owner_id, authorized_id, created_at)
```

`owner_id` grants `authorized_id` the right to view the owner's face-matched
photos. Access is per-user and opt-in; there is no blanket sharing.

Endpoints:

- `GET/POST/DELETE /api/users/me/photo-access` - manage who I grant access to.
- `GET /api/users/me/photo-access/options` - candidate users to grant.
- `GET /api/users/me/photo-access/shared-with-me` - owners who granted me access.
- `GET /api/users/[userId]/photo-access` - a user's grants (admin/self).

## Who may read a member's photos - enforced on the server

The rule is ONE function, `faceAccessReason` in `src/lib/server/face-access.ts`, keyed on the
owner's USER id, and every route below calls it; the UI's own pre-check
(`GET /api/users/[userId]/photo-access`) answers from the same function, so what the UI says and
what the server serves cannot disagree.

| Caller                                        | A member's photos | A face's picture (crop)  | Any Immich person or face |
| --------------------------------------------- | ----------------- | ------------------------ | ------------------------- |
| the owner                                     | read              | only the faces they hold | no (403)                  |
| a member the owner authorised                 | read              | no                       | no (403)                  |
| any other member, `moderate` holders included | no (403)          | no                       | no (403)                  |
| an admin session                              | read              | only the faces THEY hold | no (403)                  |
| an API key                                    | read              | no (no member, 401)      | no (403)                  |

API keys keep their read: they are machine credentials issued by an admin
(`/admin/api-keys`), carry no user, and are what the external callers of these
routes use. The PhotoCV album AS A WHOLE (every member's CV portrait) is read and
changed by `admin`, members holding `moderate` in an association that owns the album (MiTV and MiProd since 2026-12-25) and API keys; a member reads their own CV portraits
through the member rule (`in_album=true`).

**PhotoCV is a system album, never an ordinary album** (reported 2026-12-27: it opened at `/albums/<id>`). It keeps its `albums` and `album_owners` rows (governance reads them) but its id is in `system_albums`, and `src/lib/server/system-album-guard.ts` is the one place that says so: `ordinaryAlbumSql` leaves it out of every album list (albums page, `GET /api/albums`, admin visibility and view-as, "Mon association", the association album count, the API key album scope), `isAlbumListed` refuses it, the album page sends whoever may use PhotoCV (`mayUsePhotoCvPage`, the same predicate as the `/photos-cv` gate) to `/photos-cv` and everyone else to `/albums`, as for an unknown album; no share link, legacy open link or key scope ever opens its photos (`asset-access`); and the moderation scope of the album is found through `system_albums`, never its name, and the `systemAlbumHandler` hook answers 404 to every `/api/albums/<id>/...` route (edit, delete, visibility, permissions, share link, photos). `/photos-cv` itself talks to Immich through `withSystemAlbum` and is unaffected.

| Route                                                                               | Guard                                   |
| ----------------------------------------------------------------------------------- | --------------------------------------- |
| `GET /api/users/[userId]/photos-stream`                                             | member rule                             |
| `GET /api/users/me/face/matches`, `/face/crops/...`                                 | the member themself, never impersonated |
| `PUT /api/users/me/profile-photo`                                                   | the member only (2026-11-10)            |
| `GET /api/people?action=all-album-photos` or `album-info`, `POST /api/people`       | PhotoCV manager                         |
| `/api/people/album`, `/album/info`, `/album/assets`, `/album/[albumId]/assets`      | PhotoCV manager                         |
| `/api/immich/people...`, `/api/immich/faces...`, `/api/immich/search/person`        | refused to everyone (403), admins too   |
| any proxied call with a `personId(s)` or `withPeople` key in its query or JSON body | refused to everyone (403), admins too   |

The proxy judges the path Immich will actually route: `.` segments resolved,
repeated slashes collapsed, case folded (Immich's router is case-insensitive), and
a path that carries its own `?` or `#` (the path parameter arrives decoded) is
refused. A mutation's body must be of a type the proxy can judge
(`classifyProxiedBody`): JSON, read once, judged and forwarded as that same text;
the multipart upload of `POST assets`; an `application/octet-stream` upload
chunk. Anything else (urlencoded included, which Immich would parse) gets a 415.
A JSON answer has its `people` and `unassignedFaces` fields removed before it reaches the client
(`stripFaceFields`); one that names them and cannot be parsed is refused (502), never forwarded.

**The legacy link (`users.photos_id`) is retired (2026-12-19).** A6 stopped reading it and A8
deleted the Immich persons it named (2026-11-01); the owner then decided to remove it. The column,
its unique index and the `face_erasures` journal are dropped at `user_version` 8
(`src/lib/db/photos-id-retirement-migration.ts`), there is no admin link (`PATCH
/api/users/me/face` answers 400 `person_link_retired` to anyone sending a person, `POST /api/users`
and `PUT /api/users/[id]` take no `photos_id`), and nothing reads or writes a person id. Withdrawal
(`person_id: null`) works for everyone, admins on a member's behalf included.

**Retired with A6**: `selfieProves` (the "selfie check" that let a member link a new Immich
person from a recent upload) and the member branch of the person link are deleted. Enrolment is
the A5 selfie, read in memory and never stored, and a member's photos come from the matches.

Pinned by `tests/face-access.test.ts` (the rule and the proxy refusal) and
`tests/face-read-routes.test.ts` (the routes above, as handlers).

What this does NOT cover: the asset routes (`/api/immich/assets/{id}/...`), which follow the album
permission model ([albums-and-permissions.md](albums-and-permissions.md)); an asset's detail
reaches the client without its `people`. The avatar route (`/api/users/[username]/avatar`) shows
each member's profile face to any session by design: it is the avatar, not the set.

## Consent record

`face_consents` (see [data-model.md](data-model.md)) holds one row per consent: who, when, the
terms version (`TERMS_VERSION`, the one value the `/cgu` page also shows) and the source.
The A5 enrolment writes it (`selfie`); `PATCH /api/users/me/face` writes it when an admin links
a person (`admin`, also through `POST /api/users` and `PUT /api/users/[id]`); a changed or cleared link closes the previous row; `ensureSchema` backfills `legacy` rows for every link that
exists without one, idempotently. Withdrawal closes the row (`withdrawn_at`) and keeps it. The
settings screen asks for the agreement explicitly: a box, linking `/cgu#biometrie`, ticked before
the camera opens, and the enrolment request refused (400) without it. A new `TERMS_VERSION` only labels
the consents recorded after it: an open consent row is never rewritten (`recordFaceConsent` skips
it) and nothing asks a member to accept again.

## Erasure

**The contract (owner decision 2026-10-16, extended by option C).** What ties a face to a human
is only what MiGallery writes: the member's sealed references (`face_references`) and negatives, the
faces given to them (`face_matches`), their consent record, their crops and the profile photo
pointer (`users.photos_asset_id`). When a member withdraws consent (or an admin withdraws it for
them), or deletes their account, all of it goes. The face store (`data/faces.db`, one sealed
embedding per detected face, everyone's) is not part of a member's erasure: its rows carry no
member, are tied to nobody once the references are gone, and go with their photograph. Until lot A8
ran (2026-11-01) a legacy Immich person link (`users.photos_id`) and that person's name in Immich
were part of it too; Immich's persons, faces and embeddings were deleted then
([face-matching-option-c](face-matching-option-c.md#3-the-lots)) and the link and its journal were
retired on 2026-12-19, so **there is no remote half any more**: an erasure is complete inside
MiGallery.

Every erasure runs `eraseLocalFaceData` (`src/lib/server/face-erasure.ts`): a member withdrawing
(`PATCH /api/users/me/face` with `person_id: null`, reason `withdrawal`), an admin withdrawing a
member (the same `PATCH` with `user_id`, reason `admin_withdrawal`), and an account deletion
(`DELETE /api/users/me`, an admin's `DELETE /api/users/[id]`, the Alumni merge's erasure). Pinned
by `tests/face-erasure.test.ts` and, at handler level, `tests/face-routes.test.ts` (which proves an
admin withdrawal still erases the member's OWN data). Deleting an account also scrubs its id from the
audit log by exact match of the quoted id, never a substring.

**Nothing of this may be done by an admin impersonating the member:** a link, a withdrawal, a
profile photo, an account deletion and a photo-access grant or revocation get a 403 in an
impersonated session (they are the member's own acts and consents).

**In the request, in one SQLite transaction:**

- `photos_asset_id` and `photos_asset_source` set to NULL (the gallery photo chosen as profile
  picture, an archive photo: it is unlinked, never deleted);
- every `photo_access_permissions` row the member GAVE (grants on their own face photos). Grants others
  gave the member concern other people's faces and stay on a withdrawal; an account deletion
  takes them by cascade;
- the member's open consent row is closed (`withdrawn_at`);
- the member's sealed references (`face_references`), negatives and every `face_matches` row naming
  them - the faces they held, answered or not, and the ones they rejected; those faces are
  re-decided after the commit and may go to the next member;
- account deletion only: the member's id in `logs` becomes `[deleted]` (as actor, with the row's
  `ip` cleared, and as target of a `user` event, whose details are cleared; any other row whose
  `details` contains the member's id also loses its details), their `album_permissions` rows of
  kind `user` (no foreign key, so no cascade) go, then the `users` row goes and its foreign keys
  take sessions and favorites;
- a `face_crop_erasures` row naming the member, the debt of their crop directory: deleted once the
  directory is gone, right after the commit (`finishLocalErasure`), or by the next pass
  (`drainCropErasures`, the worker's first tick after a restart, then every 15 minutes) when the
  process died in between. A crop is a cache cut again on a miss, so finishing late is always safe;
  a row still owed after 24 hours is logged at error.

The member's own crop directory (`data/cache/faces/members/<hash>/`, the A6 confirmation pictures
and avatar) is deleted after the commit of every withdrawal and account deletion
(`deleteMemberFaceCrops`, never throws); a "not me" answer deletes that one face's crop. The older
A1 crops keyed by an Immich person (`data/cache/faces/<asset>_<personId>.webp`) can no longer be
found by member once the link is gone, so `purgeLegacyPersonCrops` deletes every one of them at the
worker's first tick (idempotent, a failure is logged per file and never throws).

The A5 selfie is read in memory and never stored, in Immich or anywhere else.

### Does a screen read the Immich person `name`?

Not since A6: no screen and no MiGallery route reads an Immich person (the proxy refuses them
all), so clearing every name changes nothing a member sees. MiGallery never writes a person name.

### Removing every existing person name in Immich (admin procedure, NOT run)

`scripts/immich-clear-person-names.mjs`: DRY RUN BY DEFAULT, it only counts the people that carry
a name or a birth date (never prints the names). Run it after a dump of the Immich database:

```sh
IMMICH_BASE_URL=https://... IMMICH_API_KEY=... bun scripts/immich-clear-person-names.mjs          # dry run
IMMICH_BASE_URL=https://... IMMICH_API_KEY=... bun scripts/immich-clear-person-names.mjs --apply  # writes
```

The listing is paged until Immich returns an EMPTY page and the count seen must equal the total it reports
(else nothing is written); the page count is printed; an Immich error body is never printed (it can echo a
name). `--apply` sends `PUT /api/people/{id}` `{ "name": "", "birthDate": null }` for each such person
and re-reads it. The Immich key needs the `person.read` and `person.update` permissions. Hidden
people are included. Re-running is safe (a cleared person is skipped).

**What erasure does not reach**, and the terms say so (`/cgu`, section 4):

- **The face store.** `data/faces.db` keeps one sealed embedding per face of every photograph,
  the member's own included: no member, no name, tied to nobody without a reference. It goes with
  the photograph, or as a whole (delete the file or rotate `FACE_STORE_KEY`).
- **The cluster itself, until A8 ran on 2026-11-01.** Immich kept the anonymous cluster, its faces
  and their embeddings, unnamed and linked to nobody; only an Immich admin could see them, and A8
  deleted them all (recognition is off, and every face, embedding, person, person group and
  thumbnail is gone).
- **Immich's featured-face pointer.** `featureFaceAssetId` (the thumbnail MiGallery sets when a
  member picks a profile photo) cannot be unset through Immich's API; the thumbnail stays on the
  anonymous person. MiGallery's own pointer (`photos_asset_id`) is nulled.
- **Backups.** The local snapshots under `data/backups/` (the last 10 kept,
  daily), the pre-migration snapshots next to them (`migallery_pre_<name>_<ISO>.db`, full copies
  taken by `backupBeforeMigration`; pruned by the same daily rotation once older than 10 days,
  by an exact-name allowlist, `src/lib/db/migration-snapshot-retention.ts`; hand-made files in
  the folder are never touched) and the off-site MiGallery copies (about 14 days) keep the
  references and matches until they rotate out; the off-site Immich database dumps (about 7 days,
  `scripts/backup-offsite.sh`, pruned by file age) held Immich's clusters until
  they rotated out after A8 ran (2026-11-01): the last dump holding them is gone offsite on
  2026-11-09 and on the host on 2026-11-15, and A8's encrypted copy of what it deleted is deleted
  on 2026-12-01. `data/faces.db` is in no backup. Immich's own local dump retention is an
  Immich setting, not read from here.
- **A person merged away in Immich.** Its id stops existing and its faces live on
  in the person it was merged into, which this erasure never names; a name given to
  that other person is not reached.
- **Photos.** The member's appearances in event photos stay in the archive.
- **The Immich API key's rights.** The calls need the key to hold `person.update`; a refusal
  shows as a failed attempt, then OVERDUE.

## Why this design

Immich detects faces globally, but MiGallery must not leak "all photos of person
X" to anyone. The consent table turns that into an opt-in graph: the face-linked
photo sets are visible
only to the owner and the users they explicitly authorized (staff/admin aside,
per role). When changing anything under `/api/users/[userId]/photos-stream`, the proxy or
`/mes-photos`, go through `face-access.ts` and `face-photos.ts` - never re-derive the check inline.
