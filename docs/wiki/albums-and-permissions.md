# Albums and permissions

An album exists in Immich (the assets) and in MiGallery's local `albums` table
(its visibility and access rules). MiGallery decides who may see an album; Immich
serves its photos.

## Album metadata (local)

The `albums` row (keyed by the Immich album UUID) holds:

- `name`, `date`, `location`
- `visibility`: `private | authenticated | unlisted`
- `visible`: whether to show the album in public listings (1) or hide it (0)

## Permission dimensions

One unified table, `album_permissions(album_id, kind, value)`, grants access to
an album, in addition to its visibility. `kind` selects the dimension:

- `user` - specific users (`value` = `id_user`).
- `formation` - by formation (ICM, ISMIN, FISA, Master, …).
- `promo` - by graduation year (`value` = promo year, stored as text).
- `tag` - free-form tags (e.g. "Promo 2024") for labeling.

(Four separate tables existed historically, one per dimension; they were
backfilled into `album_permissions` and dropped - see
[data-model.md](data-model.md).)

## Access resolution

`explainAlbumAccess(viewer, album, credential?)` in `src/lib/albums.ts` is the ONE rule, and it
answers `{ allowed, rule }`: every `true` names the rule that granted it and every `false` the last one
that refused, so a log line or an audit screen can say why. `checkAlbumAccess` is
`explainAlbumAccess(...).allowed`. The album pages, the listing (`/albums`, `GET /api/albums`), the
album routes, the photo routes and the Immich proxy all ask it, so they cannot disagree. The staff
test is `isStaffRole` (`src/lib/roles.ts`), server and client; `tests/staff-role-single-test.test.ts`
fails on a copy of it.

It evaluates, in order:

1. **`unlisted`** visibility -> opens to whoever holds the album's LINK: a live share token (`rule:
   share_token`) or, for an album made before tokens and until its staff rotate the link, the bare
   album id the request names (`legacy_link`, see "Share links" below and
   [legacy-compatibility](legacy-compatibility.md)). An unlisted album without its link is a
   `private` album for everyone else: a bare photo id, a member who was handed no link and a viewer
   who only saw the album id do not open it (`denied_link_required`).
2. **Listing only** (`credential.listing`): an old unlisted album is also LISTED to any signed-in
   viewer (`legacy_listed`), as it always was. A tokened album is a secret link and is listed to
   nobody who holds no grant.
3. **No viewer** -> denied (`denied_anonymous`).
4. **`mitviste` or `admin`** -> `staff`.
5. **Explicit user permission** (`kind = 'user'`, `value = id_user`) -> `user_grant`.
6. **Formation AND promo** both matching the viewer -> `formation_and_promo`: the viewer needs BOTH
   a `kind = 'formation'` row matching their formation AND a `kind = 'promo'` row matching their
   promo year, on the same album - not either alone.
7. **`authenticated`** visibility -> any signed-in viewer (`authenticated`).
8. Otherwise denied (`denied_no_grant`).

`kind = 'tag'` rows are labels shown in the album editor; the rule never reads them.

**One default for a missing visibility: `private`** (`DEFAULT_VISIBILITY`, `effectiveVisibility`).
Before 2026-12 the pages and the listing read a missing value as `authenticated` while the photo
routes and the API read it as `private`. The migration `upgradeAlbumAccess` writes `authenticated`
into every row that stated none (the answer the pages gave it), so no existing album changed; a NEW
album that states none is private. `albums.visibility` now defaults to `private` in `schema.sql`, and
the three writers (`POST /api/albums`, `PATCH /api/albums/[id]`, `PUT /api/albums/[id]/metadata`)
refuse a value that is not one of the three (400).

`tests/album-access-matrix.test.ts` pins the whole matrix - every kind of viewer against every
visibility and grant set, with the rule each answer gives - and was written before the refactor.

## Share links

An unlisted album is opened by its link. The link is the album page with `?k=<token>`:

- **`album_share_tokens(album_id, token, created_by, created_at, expires_at, revoked_at)`**: the
  token is 32 random bytes (43 URL-safe characters), bound to ONE album, valid until it expires or is
  revoked. `expires_at` is NULL for a link that never expires.
- **From the album editor** (`ShareLinkPanel`, `GET/POST/DELETE /api/albums/[id]/share-link`, staff
  only): copy the link, mint a new one with a validity of 7, 30 or 90 days or none (`POST` with
  `rotate: true` revokes every earlier link at once), close every link. An album that BECOMES
  unlisted is given its first token in the same request; one that STOPS being unlisted loses every
  link, so coming back starts clean.
- **What the link opens**: the album page, its photo list (`assets-stream`, `assets-simple`) and ITS
  photos (`asset-original`, `asset-thumbnail`) - the photo must be a member of the album, checked
  against Immich. Everything the page loads presents the token (`src/lib/share-link.ts`):
  `?k=` on the album routes, `?album=<id>&k=<token>` on the generic photo proxy, which removes both
  before forwarding to Immich.
- **A bare photo id never opens a photo through an unlisted album**: a photo that also sits in a
  private album is not served by its id to someone holding no link, and a link opens the album it
  names only, never another album that holds the same photo (`requireAssetRead`,
  `isSharedLinkPhoto`). Members with a grant (or staff) read it as before.

The old links (the album UUID, no expiry) are the legacy case: [legacy-compatibility](legacy-compatibility.md).

## Managing albums

- **Create/update**: `POST`/`PATCH /api/albums` and `/api/albums/[id]` write the
  `albums` row and replace the `album_permissions` rows (kinds
  user/formation/promo/tag) from the request. Album creation is logged
  (`logEvent`); a change of visibility also moves the album's share links (above).
- **Options**: `GET /api/albums/permissions/options` returns the selectable
  formations, promos, tags and users for the permission editor.
- **Covers and OG**: which asset is an album's cover is persisted in
  `albums.cover_asset_id`, resolved once from the media backend and then read
  from SQLite, so listing albums never costs a round trip per album.
  `GET /api/albums/[id]/cover` serves the square 400x400 WebP from
  `data/cache/covers/<assetId>.webp` (append `?v=<assetId>` for an immutable
  URL); `/og-cover` serves the wide 1200x630 variant for link unfurling and
  `/og-preview` returns both URLs as JSON. `PUT /api/albums/[id]/cover` pins a
  new cover (staff) and writes an `update album` audit row with `action:
  set_cover`, `from` and `to` - before 2026-11-26 it wrote none, so earlier cover
  changes cannot be attributed ([data-model](data-model.md#logs)).
  Both image endpoints are public for every album, whatever its visibility:
  external sites embed them from an `<img>` tag, which carries no key. Only the
  cover is exposed that way - `/og-preview` still refuses private albums and the
  album's contents stay gated by `explainAlbumAccess`.
  A link-preview card for ANY album, private included, is
  `GET /api/albums/[id]/preview`: name, date, location and visibility, read with a
  `read`-scoped key (Canari's link-preview service holds one, which should be a `preview`-scoped key,
  see [authentication](authentication.md#api-keys)) or a session that may open
  the album. It was added on 2026-11-27 because Canari read `/info`, which returns the
  grant lists too and became the staff's in v2.23.1: Canari's read key got a 403 and every
  album link there lost its card. A card needs no grant list, so it gets none.
  A cached image is deleted only once nothing points at it any more - the cover
  changed, or the album was deleted. Files are named after the ASSET, so two
  albums sharing a cover share one file. `POST /api/admin/covers-prune` (admin)
  resolves any album whose cover was never resolved, then sweeps both cover
  directories for unreferenced files; it is wired to the "Couvertures
  orphelines" button on the admin database page.
- **Assets**: `/api/albums/[id]/assets`, `/assets-simple`, `/assets-stream`,
  `/asset-original`, `/asset-thumbnail` serve album contents (streamed from
  Immich through the proxy, gated by `explainAlbumAccess`).

## An unlisted album serves its own photos, and nothing else (2026-10-16)

The album routes (`asset-original`, `asset-thumbnail`, `thumbnail`, `assets-stream`) authorise through
`src/lib/server/album-asset-access.ts`. An `unlisted` album is a secret link: its OWN photos are served
without a session to a request that presents the link, so the photo must be a member of the album
named in the URL (checked against Immich, cached 60 s). The visibility comes from the local DB only; a
`visibility` query parameter is ignored. Everything else needs a `read` session or key. Pinned by
`tests/album-asset-access.test.ts`.

## Faces are not an album permission

Who appears in a photo is never part of the album model. A member's own photos ("Mes photos")
are read from MiGallery's face matches under the photo-access consent rule
([photos-cv.md](photos-cv.md)), and since lot A6 an asset's detail reaches the client without the
`people` Immich found in it: the proxy strips them, and refuses every person and face call
([immich-proxy.md](immich-proxy.md#no-person-no-face---for-anyone-lot-a6)).
