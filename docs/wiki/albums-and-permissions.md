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
- `formation_all` - the WHOLE formation (ICM, ISMIN, FISA, Master, ...), every promo.
- `promo_all` - the WHOLE promo (`value` = promo year, stored as text), every formation.
- `formation` and `promo` - LEGACY (before `user_version` 11): a formation row opens nobody alone, a formation row AND a
  promo row together open the cross product. A kind never changes meaning, so these keep it; the migration rewrites
  them as `pair` rows, and the rule still reads any it meets (a file not converted yet, an old editor's write).
- `pair` - a formation AND a promo (`value` = `FORMATION|PROMO`, for example `ISMIN|2027`): the people of that
  formation who are also of that promo. The only AND of the model.
- `tag` - free-form tags (e.g. "Promo 2024") for labeling.
- `campus` - everyone of a campus (`value` = `saint-etienne` or `gardanne`, from MiConnect): an ADDITIONAL
  opening, never set by a migration; needs `publish_outside` to add
  ([governance](governance.md#campus-c1)). The campus LABEL of an album (`album_campuses`) that
  once sat beside it was retired at `user_version` 10: the association filter replaced it.

The five kinds `user`, `campus`, `formation`, `promo` and `pair` are the album's **selection** (see "One
question" below); `tag` rows are labels beside it.

(Four separate tables existed historically, one per dimension; they were
backfilled into `album_permissions` and dropped - see
[data-model.md](data-model.md).)

## Access resolution

`explainAlbumAccess(viewer, album, credential?)` in `src/lib/albums.ts` is the ONE rule, and it
answers `{ allowed, rule }`: every `true` names the rule that granted it and every `false` the last one
that refused, so a log line or an audit screen can say why. `checkAlbumAccess` is
`explainAlbumAccess(...).allowed`. The album pages, the listing (`/albums`, `GET /api/albums`), the
album routes, the photo routes and the Immich proxy all ask it, so they cannot disagree. Since S5 the
staff question is a MEMBERSHIP question ([governance](governance.md#s5-the-predicates-read-memberships)):
`mayActOnAlbum(user, albumId, right)` and `memberHasRight(user, right)` in `src/lib/db/memberships.ts`,
client side the `rights` list the layout sends (`#lib/rights.ts`). `tests/staff-role-single-test.test.ts`
fails on a return of `isStaffRole` or of a comparison with the role `mitviste`.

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
4. **the platform `admin`, or a member of an association that OWNS the album with the `see_all` right**
   -> `staff` (the rule keeps its name; it was the `mitviste` role until S5; the label itself was retired at S5b).
5. **Explicit user permission** (`kind = 'user'`, `value = id_user`) -> `user_grant`.
6. **A `pair` row** (`FORMATION|PROMO`) matching BOTH the viewer's formation and their promo year ->
   `formation_and_promo`. A LEGACY `formation` row AND `promo` row matching both is the same answer (`formation_and_promo`).
   Then a **`formation_all` row** matching the formation (`formation_grant`, the whole formation) or a
   **`promo_all` row** matching the promo year (`promo_grant`, the whole promo). A viewer with no
   formation (or no promo) matches none of these. The formation is compared lower-cased, ASCII letters only.
7. **A campus grant** (`kind = 'campus'`) equal to the viewer's campus -> `campus_grant`. A viewer with no
   campus (NULL, absent) never matches.
8. **`authenticated`** visibility -> any signed-in viewer (`authenticated`).
9. Otherwise denied (`denied_no_grant`).

`kind = 'tag'` rows are labels shown in the album editor; the rule never reads them.

**Grants on a non-private album.** The grants (`user`, `formation`, `promo`, `pair`, `campus`) are read for every visibility, so
a stored grant on an `authenticated` or `unlisted` album is harmless but inert in practice. Creation refuses them there
(`grants_need_private`); the edit route does NOT refuse existing selection rows on a non-private
album, because the editor sends the stored lists back whatever the visibility and refusing would break a plain save. A
`campus` grant follows the creation rule more tightly: `PATCH` refuses ADDING one to an album that is, or becomes,
non-private (400 `grants_need_private`), while re-saving the stored list and removing stay accepted.

**One default for a missing visibility: `private`** (`DEFAULT_VISIBILITY`, `effectiveVisibility`).
Before 2026-12 the pages and the listing read a missing value as `authenticated` while the photo
routes and the API read it as `private`. The migration `upgradeAlbumAccess` writes `authenticated`
into every row that stated none (the answer the pages gave it), so no existing album changed; a NEW
album that states none is private. `albums.visibility` now defaults to `private` in `schema.sql` - **for a new database only**: SQLite
cannot change a column default, so an OLD database keeps the default `authenticated`, and any INSERT
into `albums` must therefore state `visibility` itself (`tests/album-insert-states-visibility.test.ts`
fails on one that does not). The three writers (`POST /api/albums`, `PATCH /api/albums/[id]`, `PUT /api/albums/[id]/metadata`)
refuse a value that is not one of the three (400).

`tests/album-access-matrix.test.ts` pins the whole matrix - every kind of viewer against every
visibility and grant set, with the rule each answer gives - and was written before the refactor.

## One question: who can see this album (2026-12-23)

The wizard and the editor ask ONE question, "Qui peut voir cet album ?", with three answers
([governance](governance.md#one-visibility-question-owner-decisions-of-2026-12-23)):

| Answer                       | Stored as                                  |
| ---------------------------- | ------------------------------------------ |
| Tous les connectés           | `visibility = authenticated`               |
| Toute personne ayant le lien | `visibility = unlisted` (the share link)   |
| Une sélection                | `visibility = private` plus selection rows |

**A selection is rows, and each row opens the album on its own** (OR between rows): a campus, a whole formation, a whole
promo, a formation + promo pair, a named person. A pair is the one AND (the ISMIN of promo 2027); a formation alone
opens the whole formation, a promo alone the whole promo. An EMPTY selection opens it to nobody but the owning
associations' members who see everything, and the platform admin (they always do): it is the private album, and it is
the DEFAULT of a new album. The "shown in the gallery" toggle (`albums.visible`) is a separate choice that never
changes who may open it. Pure code: `src/lib/album-selection.ts` (rows, parsing, add and remove);
the rule: `grantRule` in `src/lib/album-rule.ts`; the screens: `AlbumAudience.svelte`, used by both.

Who may set what did not change: any row except a campus is free for whoever manages the album; ADDING a campus
row, and the two wider answers, need `publish_outside`.

## Share links

An unlisted album is opened by its link. The link is the album page with `?k=<token>`:

- **`album_share_tokens(album_id, token_hash, created_by, created_at, expires_at, revoked_at)`**: the
  token is 32 random bytes (43 URL-safe characters), bound to ONE album, valid until it expires or is
  revoked. `expires_at` is NULL for a link that never expires. **Only the SHA-256 of a token is stored**,
  like an API key: a copy of the database holds no usable link, and the link is shown ONCE, when it is
  made or rotated ("copy now"; `GET .../share-link` never returns a token). A lost link is replaced
  by a new one (which closes the old ones if asked).
- **From the album editor** (`ShareLinkPanel`, `GET/POST/DELETE /api/albums/[id]/share-link`, staff
  only): copy the link when it is made, mint a new one with a validity of 7, 30 or 90 days or none (`POST` with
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

**How fresh "what an album holds" is.** Which photos an album holds, and which albums hold a photo,
are asked of Immich and cached 60 seconds each (`album-asset-access.ts`, `asset-access.ts`). When
MiGallery ITSELF adds photos to an album or removes them (`mutateAlbumAssets`, through
`membership-invalidation.ts`) the two caches forget at once, so a removed photo stops being served
through the album on the next request. A change made in Immich directly waits for the window: up to 60
seconds of lag on a removal.

## Managing albums

- **Create/update**: `POST`/`PATCH /api/albums` and `/api/albums/[id]` write the
  `albums` row and replace the selection rows (kinds user/campus/formation/promo/pair, from the request's
  `selection`; the older `formations`, `promos`, `allowedUsers` and `campusAccess` fields still work, see the
  [API reference](api-reference.md#album-selection)) and the tag rows. Album creation is logged
  (`logEvent`); a change of visibility also moves the album's share links (above). A NEW album
  is created through the wizard, which posts `associationIds` (the owning associations, all equal;
  `associationId` is the old single spelling, [governance](governance.md#the-album-creation-wizard-s6b));
  editing stays in the editor, which changes the owners with `ownersAdd` / `ownersRemove`
  ([co-ownership](governance.md#co-ownership-s7)).
- **Options**: `GET /api/albums/permissions/options` returns the selectable
  formations, promos, tags and users for the permission editor, the `associations` the
  creator manages albums in (with their publish and see-all rights there) and `allAssociations`,
  every association, for the owner field. The endpoint
  lists every account to any `manage_albums` holder (governance, "the options endpoint lists every account").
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
  **Both image endpoints go through `requireCoverAccess`** (2026-12), under one constraint: **link
  previews must never break**, and an external unfurler (WhatsApp, Slack, Discord, iMessage, ...) fetches
  the image with no cookie and no key. So: an **`authenticated`** album's cover stays open to anonymous
  callers (the cover is one photo the whole school may see; the photos stay gated). An **unlisted**
  album's cover needs its link: the page's `og:image` is `og-cover?k=<token>` (or the bare URL while
  `legacy_link_open`), exactly the URL an unfurler then fetches; without the link it needs a session
  that may open the album, a key whose scope reaches it (a `preview` key reads every cover) or a signed
  URL. A **private** album's cover **also stays open to anonymous callers, as a KNOWN, accepted
  exception** with an exit plan in [legacy-compatibility](legacy-compatibility.md#the-open-cover-of-a-private-album).
  A signed URL (`?sig=`, `cover-signature.ts`, HMAC under `AVATAR_SIGNING_KEY`, bound to the album) is
  returned as `coverUrl` by `GET /api/albums/[id]/preview` to a key, so Canari can migrate. Answers are
  `Cache-Control: private`. `/og-preview` still refuses private albums.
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
