# API reference

MiGallery's endpoints live under `src/routes/api/`. Access is enforced per handler
via `requireScope` / `requireSession` / `requireAdminSession` (see
[authentication.md](authentication.md)); there is no global gate. "Auth" below is
the effective minimum.

## Album selection

Who may open a PRIVATE album is its **selection**, one row each, OR between rows ([one question](albums-and-permissions.md#one-question-who-can-see-this-album-2026-12-23)).
`POST /api/albums` and `PATCH /api/albums/[id]` take it as one object, and it REPLACES the whole selection:

```json
{
  "selection": {
    "campuses": ["gardanne"],
    "formations": ["ICM"],
    "promos": [2024],
    "pairs": [{ "formation": "ISMIN", "promo": 2027 }],
    "users": ["<id_user>"]
  }
}
```

`formations` opens the WHOLE formation, `promos` the whole promo, a `pairs` entry only the people of that formation AND
that promo. Every list is optional; `{}` is the empty selection (only the owners). Refusals: `selection_invalid`,
`campus_invalid` (400), `grants_need_private` (400, rows on a non-private album), `campus_needs_publish` (403).
`GET /api/albums/[id]/info` returns the same object as `selection` (plus `users`, `formations`, `promos` and `campusAccess`).
There `formations` and `promos` are the legacy view: the cross product of the stored pairs, and EMPTY lists when the
pairs are not exactly one (the whole-group rows and custom pairs are only in `selection`).

**Backward compatible (import scripts, API keys).** The older top-level fields keep their meaning when `selection` is
absent: `formations` and `promos` together are the CROSS PRODUCT, stored as pair rows (the album API always meant a
formation AND a promo), `allowedUsers` the named people, `campusAccess` the campuses, and, on CREATION only, `tags` of
the form `Promo 2027` still count as promo years (with formations; alone they grant nothing). On creation a `formations` list with no `promos` (or the reverse) is
refused with `grants_half_pair` (it used to be stored and open nobody). Promo tags alone (no formations) create the album with
no grant from them. On `PATCH` the legacy fields only touch the pair rows: fields equal to the `info` view change nothing;
a different write over a cross product stores the old meaning (formations x promos, so a half pair stores NO pair: it opened
nobody, and the stored pairs close); over pairs the fields cannot describe (not a cross product) a non-empty different write
is refused `409 selection_inexpressible` (send `selection`; `selection: {}` clears) and all-empty lists change nothing; a
promo that is no integer year of 1800-2200 is `400 selection_invalid` on creation and on edit; formations equal to the
`info` view after trimming and ASCII lower-casing are the same row (an echo never rewrites a stored value). A legacy field that is absent leaves its rows
alone. A stored promo is read as a year only when it is the canonical text of an integer (never "2026 " or "02026", which
never matched anybody); the API accepts 1800 to 2200 on input.

## Immich proxy

| Path                    | Auth                                                   | Purpose                                                                                                                  |
| ----------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `/api/immich/[...path]` | read (GET) / write (mutations); unlisted assets public | Proxy to Immich for an allowlist of routes; chunked uploads; binary passthrough (see [immich-proxy.md](immich-proxy.md)) |

## Albums

| Path                                                                         | Auth                             | Purpose                                                        |
| ---------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------- |
| `GET/POST /api/albums`                                                       | read / staff                     | List / create albums                                           |
| `GET/PATCH/DELETE /api/albums/[id]`                                          | per `explainAlbumAccess` / staff | Album detail and edit                                          |
| `PUT/DELETE /api/albums/[id]/assets`                                         | staff                            | Add photos to an album, remove them                            |
| `/api/albums/[id]/assets-simple`, `/assets-stream`                           | album access                     | Album assets                                                   |
| `/api/albums/[id]/asset-original/[assetId]` and `/asset-thumbnail/[assetId]` | album access                     | Single asset / thumbnail                                       |
| `GET/PUT /api/albums/[id]/cover`                                             | album access / staff             | Square cover (see albums for what is gated), pin a cover       |
| `GET /api/albums/[id]/og-cover`                                              | album access                     | Wide cover (1200x630), as the square one                       |
| `GET /api/albums/[id]/og-preview`                                            | public unless private            | Social preview metadata                                        |
| `GET /api/albums/[id]/preview`                                               | album read                       | Link-preview card, every visibility                            |
| `GET /api/albums/[id]/info`                                                  | staff                            | Album info and its selection (`selection`, who may open it)    |
| `GET/POST/DELETE /api/albums/[id]/share-link`                                | staff                            | Share links of an unlisted album: list, mint or rotate, revoke |
| `PUT /api/albums/[id]/metadata`                                              | staff                            | Album metadata                                                 |
| `/api/albums/[id]/permissions/users`, `/tags`                                | staff                            | Edit album permissions                                         |
| `/api/albums/permissions/options`                                            | staff                            | Options for the permission editor                              |

**album access** is `requireAlbumAccess` / `requireAlbumAssetAccess` (`src/lib/server/album-asset-access.ts`): a key, or a
session `explainAlbumAccess` lets in - 403 when it does not, 404 for an album the gallery does not know.
An `unlisted` album opens its photo lists (`assets-stream`, `assets-simple`) and its photos without a
session to a request that presents its link (`?k=<share token>`, or the bare album id for an album made
before tokens, [legacy-compatibility](legacy-compatibility.md)), and nothing else: Immich's record of the album (`GET /api/albums/[id]`) always asks for a
session, and the grant lists (`GET /api/albums/[id]/info`) are the staff's. **album read**
(`GET /api/albums/[id]/preview`) is `requireViewerOfAlbum`: a key with the `read` scope, or a session that may
open the album; it answers the four fields a link card needs (name, date, location, visibility) for every
visibility, private included, and never a grant list - it is what Canari's link-preview service reads. Its
404 for an unknown album carries `code: 'album_not_found'`, which tells a caller that answer from the 404 of a
MiGallery that has no such route. One photo must also be in
the album named (staff and keys excepted), and is answered 503 when Immich does not say - written
once per album and window, a failed request not repeated within it. `GET /api/albums` lists, for a
member, the albums the albums page lists for them. An album or asset id that is not an Immich id is
a 400. The generic proxy forwards no album record.

**photo access** is `requireAssetRead` (`src/lib/server/asset-access.ts`), the rule of a photo asked for by its id
alone - `GET /api/immich/assets/{id}` and its picture, file and video, `GET /api/external/media/{id}`,
`POST /api/download`: a key or the staff; otherwise a face of the photo that is the member's own (shown,
or waiting for their answer), a face shown as a member's who authorised them, or an album they may open.
The face rules are read from the database on every request. Which albums hold a photo is asked of
Immich and kept a minute per photo; 503 when Immich does not say, 403 otherwise - one line per viewer
per minute, with the count and the first photos. A download names at most 200 photos, each judged when
the token is minted (as the album's photos when `albumId` is given); the token carries those ids, the
redemption takes nothing else, and only the caller who minted it redeems it.
A photo reached through an unlisted album needs that album's link: the proxy serves the picture, file or
video to a request carrying `?album=<id>&k=<token>` (`isSharedLinkPhoto`) when Immich lists the photo in
THAT album and the link opens it - 403 when not, 503 when Immich does not say; both parameters are removed
before the query goes to Immich. A bare photo id asked without a session is a 401, and a signed-in member
without a grant gets a 403 through an unlisted album as through a private one. An API key with an album
scope ([authentication](authentication.md#api-keys)) reads a photo only when an album its scope names holds
it, and no other proxied route.

**staff** is a right of an association membership (`src/lib/server/permissions.ts`): `requireAlbumRight(event,
albumId, right)` for a change to ONE album (the member's association must own it) and `requireRight(event,
right)` where no album is involved; the platform `admin` and a key holding the `write` scope always pass.
The rights ([governance](governance.md#s5-the-predicates-read-memberships)): `manage_albums` edits, deletes,
covers, permissions and share-link reads; `upload` adds photos to an album; `publish_outside` makes an
album `authenticated` or `unlisted` and creates its share link; `moderate` manages the PhotoCV album and
deletes any photo through the proxy; `see_all` opens every album of the association.

## People / CV directory

| Path                                                                                             | Auth                                | Purpose                                                                                                                       |
| ------------------------------------------------------------------------------------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `/api/people`, `/api/people/album/*`                                                             | admin, a `moderate` member or a key | CV albums                                                                                                                     |
| `/api/users/[userId]/photos-stream`                                                              | session + consent                   | A member's face-matched photos (A6)                                                                                           |
| `/api/users/me/face/matches`, `/face/crops/[assetId]/[faceIndex]`, `/api/users/me/profile-photo` | the member                          | Faces to confirm, their pictures, the profile photo (A6)                                                                      |
| `/api/users/me/face/enrolment` (GET, POST)                                                       | the member, never impersonated      | GET: `enrolled`, `references`, and for the post-selfie wait `matching`, `photos`, `toConfirm` (counts only). POST: the selfie |
| `/api/users/me/face/rejections` (GET, POST), `/face/rejections/[assetId]/[faceIndex]` (DELETE)   | the member, never impersonated      | "Photos écartées", "Ce n'est pas moi" on a photo, "En fait, c'est moi" (faces v2)                                             |

## Users and photo-access

| Path                                                        | Auth            | Purpose                                                                                                                      |
| ----------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/users`, `/api/users/[id]`                         | admin / self    | User management                                                                                                              |
| `/api/users/me`                                             | session         | Current user                                                                                                                 |
| `/api/users/me/face`                                        | session         | Own reference face                                                                                                           |
| `/api/users/me/photo-access`, `/options`, `/shared-with-me` | session         | RGPD photo-access consent                                                                                                    |
| `/api/users/[userId]/photo-access`                          | admin / self    | A user's grants                                                                                                              |
| `/api/users/[username]/avatar`                              | read, or `?sig` | User avatar (used by Sky, Canari); `?sig=` is the keyless URL MiConnect gives MinoWiki and Archives - see below              |
| `/api/users/avatar-presence?ids=a,b`                        | read            | Which of up to 100 users have a photo, in one query (`{ withPhoto }`) - Canari asks it instead of collecting 404s; see below |
| `POST /api/change-user`                                     | admin           | Impersonation, on the caller's session row (`/admin/login-as` confirms; `userId: null` stops)                                |

## Favorites and download

| Path                             | Auth    | Purpose                                               |
| -------------------------------- | ------- | ----------------------------------------------------- |
| `GET/POST/DELETE /api/favorites` | session | Per-user favorites                                    |
| `POST /api/download`             | session | Create a one-time download token                      |
| `GET /api/download/[token]`      | token   | Stream the archive (see [downloads.md](downloads.md)) |

## Auth

| Path                     | Auth   | Purpose                  |
| ------------------------ | ------ | ------------------------ |
| `GET /api/auth/login`    | public | Start OIDC               |
| `GET /api/auth/callback` | public | OIDC return, set session |
| `GET /api/auth/logout`   | public | Clear session            |

## Internal (Canari, signed token)

| Path                              | Auth                        | Purpose                                                                                                  |
| --------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------- |
| `POST /api/internal/alumni-merge` | `Bearer` `canari-merge+jwt` | Move an Alumni duplicate's account onto the real one, then erase it ([alumni-merge.md](alumni-merge.md)) |

## External (API key)

| Path                       | Auth        | Purpose                                                            |
| -------------------------- | ----------- | ------------------------------------------------------------------ |
| `/api/external/media/[id]` | `x-api-key` | Server-to-server media access (consumed by Sky/Canari for avatars) |
| `/api/health`              | public      | Liveness probe                                                     |

**A server-to-server caller must send a `Content-Type` on every `POST`/`PUT`/`PATCH`/`DELETE`** (SvelteKit 3,
which this app runs since the kit 3 migration): a mutation with no `Origin` header (no browser) and no
`Content-Type` is refused `403` by the framework before `hooks.server.ts` runs, and `csrf.trustedOrigins`
cannot allow a missing origin. `Content-Type: application/json` on a body-less call is enough.

**There is no per-route opt-out**: kit's check (`runtime/server/csrf.js`) runs before any hook, `csrf.trustedOrigins` is matched against the `Origin` header only, and neither the config nor adapter-bun offers a path exception for `/api/external/*`. So the header is a CONTRACT with every client, pinned by `tests/server-env.test.ts`. It binds `DELETE /api/external/media/[id]`, `DELETE /api/admin/api-keys/[id]` and `DELETE /api/albums/[id]` (and every other mutating route) when called with an API key. The 403 body reads `Cross-site DELETE form submissions are forbidden`, which names the cause once you know to look for it. Known clients (Sky, portail-etu, le-cercle, Canari core-service) only GET.

## Admin

All under `requireAdminSession` / admin scope.

| Path                                                                             | Purpose                                                      |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `/api/admin/api-keys`, `/[id]`                                                   | Create/list/revoke API keys                                  |
| `/api/admin/db-export`, `/db-import`, `/db-backup`, `/db-restore`, `/db-inspect` | Database maintenance                                         |
| `POST /api/admin/covers-prune`                                                   | Delete orphan album covers                                   |
| `GET/PUT /api/admin/associations/[id]/audience`                                  | An association's default audience (formations, promo window) |

Admin pages: the hub `/admin` and everything under it, listed in
[admin-area](admin-area.md) (`/admin/api-keys`, `/admin/database`, `/admin/logs`,
`/admin/documentation`...).

## Which users have a photo, asked for a list

`GET /api/users/avatar-presence?ids=<a>,<b>` answers `{ withPhoto: [...] }`: the ids among those
named whose profile photo (`photos_asset_id`) is still one of their own face-matched photos (lot A6) -
exactly the ones `/api/users/<id>/avatar` does not answer 404 for (a photo Immich no longer serves is
the rare exception). At most 100 distinct
ids (`MAX_AVATAR_PRESENCE_IDS`, Canari's profile batch size); a longer or empty list is a 400, never a
short answer. It exists because Canari learned which members have no photo by being refused once per
face - 37 404s in one salon walk on 2026-10-13 - for a fact this table already holds
(`src/lib/server/avatar-presence.ts`, `tests/avatar-presence.test.ts`).

**`versions` (2026-12-17).** The answer is `{ withPhoto, versions: { <id>: <v> } }`, `versions` added BESIDE the list, which
older callers keep reading. `v` is the first 16 hex of a SHA-256 over the CROP key
`<assetId>:<faceIndex>:<x1>,<y1>,<x2>,<y2>,<imgW>,<imgH>` (`avatarCropKey`): the same string the avatar route
now keys its `ETag` on, so a consumer holding the route's ETag derives the SAME version and can prove a
body against it (Canari's core-service does, and serves a proven version as immutable). It changes when the
chosen photo OR the stored face box does (a re-detected face is a new image), and never discloses the asset
id. Both fields come from ONE reading (`avatarPresenceOf`); a member whose box cannot be read stays in the
list with no version, and an unreadable face store leaves every version out. Pinned by
`tests/avatar-presence.test.ts` (the hash vector `asset-a:0:1,2,3,4,100,200` -> `8f53a3be587250eb` is pinned in Canari too).

## The signed avatar URL

`GET /api/users/<id_user>/avatar?sig=<sig>` answers with no session and no API key when
`sig = base64url(HMAC-SHA256(AVATAR_SIGNING_KEY, id_user))`, unpadded
(`src/lib/server/avatar-signature.ts`). It exists because MinoWiki and Archives MINO receive the
avatar URL inside each user's own OIDC claims: that URL used to carry a `read` API key, and a key
here is never scoped to a route, so every user of either app held a key reading every read-scoped
API. A signature opens ONE avatar, and each person only ever receives their own.

MiConnect computes the same value in its `avatar` property mapping, the only other holder of the
key; `tests/avatar-signature.test.ts` pins a vector produced by the PYTHON expression, since the
two sides share no code. No expiry, deliberately (a relying party stores the URL it was given);
rotating the key is the revocation, and it invalidates every URL at once. The response stays
`private`, like every avatar: a shared cache must never hold a face. And no avatar is
`immutable`: a `?v=` URL is fresh for an hour (`private, max-age=3600`), an unbusted one
revalidates every time, and a revalidation gets its 304 only while the face is still the member's
profile face - so a withdrawal reaches the viewers' browsers within the hour.

**Revoking one user's links.** Each revoked user has a salt in `avatar_revocations` (keyed by id_user, surviving the account's
deletion; no row until a revocation). No row signs the bare id, what MiConnect computes today; once set, the signed message is
`<id_user>\n<salt>`, so `DELETE /api/users/me/avatar-link` (the member, session only) and
`DELETE /api/users/<id>/avatar-link` (an admin) kill every URL ever issued for that user and nobody
else's. MiConnect cannot compute a salted signature, so after a revocation that user's avatar stops
showing in MinoWiki and Archives until the mapping learns the salt: it is a hard stop, which is what
a revocation is for. Pinned by `tests/avatar-signature.test.ts` (the salted message, the unsalted
Python vector unchanged) and `tests/avatar-revocation.test.ts`. A relying party may have cached the image server-side (MinoWiki, Archives): a revocation stops
new fetches, not a copy they already hold. Nothing revokes automatically yet
(a face withdrawal does not), and the settings page has no button for it.

**An API key is read from the `x-api-key` header ONLY.** The `?api_key=` query parameter this route
used to accept existed for that URL alone, and it was removed once the mapping switched (2026-09-30):
a key in a URL lands in logs, histories and claims.
