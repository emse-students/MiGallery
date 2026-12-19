# The Immich proxy

Immich is the photo backend; MiGallery never holds media itself. Almost all media
traffic goes through one universal handler,
`src/routes/api/immich/[...path]/+server.ts`, which forwards requests to the
Immich REST API with the server-side `IMMICH_API_KEY` after checking access.

## Responsibilities

- **Authorize** the request with `requireScope` (read for GETs, write for
  mutations) before anything is forwarded. The browser never sees the Immich API
  key; MiGallery attaches it server-side.
- **Forward** the path and query to `IMMICH_BASE_URL/api/...`, copying safe
  headers. Header values are passed through `sanitizeHeaderValue`, which strips
  non-Latin-1 characters (special apostrophes etc. otherwise crash `fetch`).
- **Stream binary responses** (images, videos, thumbnails, archives) straight
  back to the client without buffering. Media caching is delegated to HTTP: the
  proxy forwards `etag`/`cache-control`/`last-modified`, so the browser and the
  reverse proxy hold thumbnails, not the Node process. The one exception is an
  answer stripped of its people (below): it leaves without Immich's `etag` and
  `last-modified`, which describe a body the member never received - so the
  browser holds no validator to send back for it.
- **Memoize public-access metadata** with a tiny in-process TTL map, scoped only
  to `checkPublicAssetAccess`. Browsing a public shared album would otherwise
  re-fetch the same asset/album metadata from Immich once per image.

## Only listed routes are forwarded

The proxy speaks to Immich with the server's key, so it forwards an ALLOWLIST of methods and
paths - the ones MiGallery's own pages use - and answers 404 to everything else, whoever asks,
admin keys included (`src/lib/server/immich-proxy-allowlist.ts`). The path is judged as Immich
will route it (`.` segments resolved, case and repeated slashes folded, a decoded `?` or `#`
refused), and ids must be Immich UUIDs. The admin trash routes (`timeline/*`,
`trash/restore/assets`) also require the admin scope. No person, face or search route is on
the list since lot A6, and the refusal below still applies on top of it.

**One path for every decision.** The decoded path is canonicalised ONCE
(`canonicalProxiedPath`): `.` and `%2e` segments resolved as the URL parser resolves them, case
folded, slashes collapsed; a path that keeps a `%` after that (a second level of encoding), carries
its own `?` or `#`, or resolves outside `/api/` is refused (400). That one string is what the
public-asset exception, the list, the face rule, the audit log and the URL sent to
Immich all read.

**The public exception** serves an anonymous read of exactly
`assets/<id>/(thumbnail|original|video/playback)` of an asset in an unlisted album, nothing longer,
and only to a request carrying that album's share link (`?album=<id>&k=<token>`): see
[Public (unlisted) assets](#public-unlisted-assets). A bare asset id is not a credential.

**Deleting assets** (`DELETE assets`) is allowed to a session of the platform admin or of a member holding `moderate`, and to an admin
API key; a member may delete only assets they uploaded themselves as new files (the proxy's own
`import` audit row, `src/lib/server/asset-uploads.ts`; a duplicate upload does not count).

**Who uploaded an asset is read from the audit log, so the log's rules are its rules:**

- **The latest row wins.** `uploadOf` reads the most recent `import` row for that asset and that
  member (`ORDER BY id DESC`). A member who uploads a file and later uploads the same file again
  (Immich answers `duplicate`) is judged on that later row, which does not count: the newest answer
  is the one believed, not the first.
- **Ninety days.** `purgeOldLogs` deletes audit rows older than `LOG_RETENTION_DAYS` (90,
  `src/lib/server/logs.ts`). After that an upload is no longer the member's for this purpose: they
  cannot delete it through the proxy, and an admin or a member holding `moderate` has to.
- **Impersonation.** An audit row names the account that ACTED, so an upload made while an admin
  impersonates a member is recorded under the admin. Acting as the member, that upload is not
  theirs: deleting it answers 403.
- **A lost row is an error.** The `import` row is authorisation state, so a failed write of it is
  logged at error, not swallowed as a warning (`AUTHORISING_EVENTS` in `logs.ts`), and so is an
  upload answer the proxy could not read to record.

A page that needs another Immich route adds it to the list, with the page that uses it and a case
in `tests/immich-proxy-allowlist.test.ts`; anything MiGallery has to join with its own state
belongs in a dedicated route instead.

## No person, no face - for anyone (lot A6)

The proxy refuses (403), BEFORE anything is forwarded and whoever asks, admins and API keys
included, every call Immich would answer from its face recognition: any `people/...`,
`faces/...` or `search/person` path, and any query or JSON body key starting with `personId` or
`withPeople` (any spelling, any value, empty included, at any depth of the body: Immich v3 nests
its search conditions under `filter`). One function decides it,
`assertNoProxiedFaceCall` in `src/lib/server/face-access.ts`; it judges the path Immich will
route (`.` segments resolved, slashes collapsed, case folded) and refuses a path carrying its own
`?` or `#` (400). On the way back, a JSON answer of any other call loses its `people` and
`unassignedFaces` fields (`stripFaceFields`, an asset's detail is the case that carries them); a
JSON answer that names them and cannot be parsed is refused (502) rather than forwarded. A
member's photos come from MiGallery's own matches instead
([face-matching-option-c.md](face-matching-option-c.md#a6---the-read-side)). Pinned by
`tests/face-access.test.ts` (the rule) and `tests/immich-proxy-faces.test.ts` (the handler, an admin
session and an API key refused, Immich never asked).

## Public (unlisted) assets

Albums can be `unlisted` (shared by link, see
[albums-and-permissions.md](albums-and-permissions.md#share-links)). For those, individual
assets must be reachable without a session - but only through the album's link. The page appends
`?album=<album id>&k=<share token>` to the photo URLs it asks the proxy for
(`src/lib/share-link.ts`); `shareContextOf` reads them, `isSharedLinkPhoto` asks Immich which albums
hold the asset and allows the request only when the album the LINK names is one of them and opens to
that link (a live token, or the bare id of an album made before tokens, which is logged at warn:
[legacy-compatibility](legacy-compatibility.md)). A photo that is also in a private album is therefore
not served by its id to someone who holds no link, and the link of one album never opens another
album that holds the same photo. The two parameters are removed before the query reaches Immich
(`forwardedSearch`). Only a 401 from the session layer ("nobody is signed in") falls to this
exception; a 403, 429 or 500 is the answer itself. This is how a public album link renders its photos to a signed-out visitor while
everything else stays gated. Pinned by `tests/immich-proxy-handler.test.ts` and
`tests/asset-read-access.test.ts`.

## Chunked uploads

Uploads are streamed to disk, never buffered in memory - no `Buffer.alloc` on the
upload path, pinned by `tests/memory-invariants.test.ts`:

- **Small files (< 10 MB)**: a simple `POST /api/immich/assets` with `FormData`.
- **Large files (>= 10 MB)**: 5 MB chunks with resume support and a per-chunk
  SHA-256. The server streams each chunk to disk under `data/chunk-uploads/`
  (`fs.createWriteStream`, zero RAM). Concurrency is guarded by a per-file lock
  (`fs.openSync(lockPath, 'wx')`). On completion the assembled file is streamed to
  Immich via `fs.createReadStream` inside a `form-data` body.

Do not reintroduce `Buffer.alloc` or chunk accumulation for anything larger than
a few MB - it defeats the streaming design and blows up memory on big videos.

### The lock: release-on-error, and a stale one takes over rather than wedging

Found live 2026-09-28: an error thrown while the lock was held (an aborted
request body, a write failure) used to skip the release and fall into the
outer catch, which cleaned up the `.part` file but never `lockPath`. `fileId`
is deterministic (name+size+mtime, on purpose, for resume), so the orphan
made every future retry of that exact file - including after reconnecting -
fail forever with `409 File currently locked, retry`. The outer catch now
releases the lock too.

That closes the leak going forward, but three months of orphaned `.lock`
files (from 2026-07-08, never cleaned) were found sitting in
`data/chunk-uploads/` on the production host on the same day - proof this had been
happening silently long before it was noticed. There is no cron for this
directory (`scheduled.yml` only runs the nightly security pass), and adding
one would need prod SSH from CI for a problem the request handler already
sees on every call. Instead, the handler self-heals: acquiring a lock that is
already held checks its age first - a real chunk write completes in well
under a minute even on a slow link (see [bandwidth](bandwidth.md)), so a lock
older than `STALE_LOCK_MS` (10 min) cannot belong to anything legitimate, and
the next request takes it over instead of answering 409 forever. Chunk 0 of
every new upload also opportunistically sweeps `.part`/`.lock`/`.complete`
files untouched for `STALE_UPLOAD_MS` (48 h) - genuinely abandoned uploads,
not a schedule to keep alive.

### Resume and integrity: the chunk ledger and the manifest

The upload id (`x-file-id`) is `sha256(name-size-lastModified)`, so a MODIFIED file with the same
name, size and date used to resume an interrupted session: the server assembled the old first chunks
and the new later chunks into a coherent-looking wrong file and sent it to Immich. Resuming on
`receivedBytes` alone is gone. The protocol now is:

- **Ledger.** Beside each part file the server keeps `<part>.hashes`: one lowercase hex SHA-256 per
  line, one per chunk appended, computed from the received BYTES (never copied from a header).
  Chunk 0 resets it; it is swept and deleted with the part file. The ledger line is written BEFORE
  the part append, so a crash between the two leaves a ledger longer than the part, which is visible
  (status: `receivedBytes != chunkHashes.length * 5 MiB`, the client restarts) and refused, never
  healed. A chunk must directly follow the ledger (`x-chunk-index` = number of hashes held, except
  chunk 0) AND the part file must hold exactly `x-chunk-index * 5 MiB` bytes, otherwise 409 and the
  part, ledger and total are deleted. The final size must be exactly `(total-1) * 5 MiB` plus the
  last chunk's length.
- **Per-chunk hash.** `x-chunk-sha256` (optional) is verified BEFORE the chunk is appended; a mismatch
  is a 400 and nothing is written.
- **Status.** `GET /api/immich/assets?chunk-status=1` (header `x-file-id`) answers
  `{ exists, receivedBytes, chunkHashes: string[] }`.
- **Client resume.** The browser resumes only when `receivedBytes === chunkHashes.length * 5 MiB`,
  fewer than `x-chunk-total` hashes, and every hash equals the SHA-256 of its own chunk of the file;
  any difference restarts from chunk 0.
- **The manifest is never built from the status answer.** The client rehashes its OWN bytes for every
  resumed chunk (and only resumes if they equal the ledger), so the manifest covers the client's own
  file and the server alone catches a mixed file, even from a script that resumes blindly.
- **Manifest, on the FINAL chunk only.** Header `x-chunk-manifest-sha256` = lowercase hex SHA-256 of
  the ASCII concatenation of the lowercase hex chunk hashes, chunk 0 first, no separator, no newline
  (`chunkManifestSha256` in `src/lib/chunk-manifest.ts`, the one implementation both sides call). The
  server recomputes it from its ledger. Missing: 400. Mismatch (or ledger length != total): 409. In
  both cases the part files are deleted, nothing is sent to Immich, and it is logged at error with the
  file id. A manifest was chosen over a full-file hash because a browser cannot stream SubtleCrypto
  over a 2 GB file, while every client already hashes each chunk.

**Breaking change:** a chunked upload whose final chunk carries no `x-chunk-manifest-sha256` is
refused with 400 and an error starting `manifest-required` (logged at warn). An old cached browser
tab uploads every chunk and then hits this at the last one: reloading the page loads the current
client and fixes it. The external import script must hash each chunk (`x-chunk-sha256`) and send the manifest on
its last chunk. Pinned by `tests/chunk-resume-integrity.test.ts` (client and proxy run against each
other with a local HTTP server standing in for Immich).

## Why a universal handler

Routing everything through one `[...path]` handler keeps a single place for the
scope check, the API-key injection, the header sanitation, the public-asset
exception, and the binary passthrough. Endpoints outside this handler (under
`/api/albums`, `/api/people`, `/api/users`, …) exist when MiGallery needs to join
Immich data with its own SQLite state (permissions, favorites, roles) rather than
a pure passthrough.

## The Immich version, and what v5 will owe

**Immich runs v4.0.0 since 2026-12-19** (Postgres 14 -> 19, upgraded by its own session). MiGallery needed no
code change for it: the reads, thumbnails, video ranges, search, album writes and face prediction were checked
live with MiGallery's key that day. Three things were found and fixed (2026-12-19), all with tests that fail on
the old code:

- **The structured search includes trashed assets.** `POST /api/search/metadata` with a `filter` returns assets
  in the bin unless a branch says `trashedAt: { eq: null }`; the flat form excluded them (measured live: an `or`
  of a live and a trashed id answers both). `searchAssetsByIds` puts it in every branch, so a photo in the bin no
  longer shows on the face-matched pages nor stays chosen as a profile photo. Any new structured search must
  decide this explicitly.
- **The orphan clean-up after an album deletion is gone.** It meant to trash the photos no other album held,
  but read an `albums` field of `GET /api/assets/{id}` that Immich never returns (v3 nor v4), so it never
  deleted anything. Reviving it (asking `GET /api/albums?assetId=`) was written, reviewed and REFUSED: the
  delete dialog promises "the photos stay in the global library", a photo in no album keeps its owning
  association (S6c, owner decision 2026-12-18), and deleting an album needs only `manage_albums` while deleting
  a photo needs `moderate`. So it was deleted, with the never-shown "N photos deleted" line of the activity log,
  and `tests/campus-writes.test.ts` asserts that deleting an album sends no `DELETE /api/assets` even when Immich
  says no other album holds its photos. Measured that day: 2 Immich accounts, every photo owned by MiGallery's
  account, no album shared, no partner sharing (v4 albums carry no `ownerId`; ownership is in `albumUsers`).
- **Erasing a face identity sends `name: null`**, which v4 accepts and stores as `""` and v5 returns as `null`.
- **Visibility in the structured search, measured:** no archived nor hidden asset exists today, and a LOCKED one
  is out of reach of MiGallery's key whatever the query (`visibility: { eq: 'locked' }` answers 401, elevated
  permission required). Whether the structured `filter` returns archived or hidden assets is therefore unmeasured;
  measure it before relying on either.

**Migrated to the structured body (2026-12-19)**: every search this server sends is now
`{ filter, cursor, size }` (`orderBy` is never sent), paged by `assets.nextCursor`, with no `total` and no `page`.
`searchAssetPage(fetchFn, filter, cursor, size)` in `src/lib/server/immich-search.ts` is the one helper and takes the
`filter` object only; `album-assets.ts` and `face-ingest.ts` send the same body by hand. Equivalents used:

| Was (flat)           | Is (`filter`)                                         | Where                                                                 |
| -------------------- | ----------------------------------------------------- | --------------------------------------------------------------------- |
| `albumIds: [x]`      | `albumIds: { any: [x] }`, `trashedAt: { eq: null }`   | `album-assets.ts`, `album-cover.ts`, `media-anomalies.ts` (deep scan) |
| `isNotInAlbum: true` | `hasAlbums: { eq: false }`, `trashedAt: { eq: null }` | `media-anomalies.ts` (orphans)                                        |
| `createdAfter: t`    | `createdAt: { gte: t }`, `trashedAt: { eq: null }`    | `face-ingest.ts` (discovery)                                          |
| `withDeleted: true`  | no `trashedAt` clause (the bin is in by default)      | `face-ingest.ts` (reconcile, `{}`), `face-erasure.ts`                 |
| `personIds: [p]`     | `personIds: { any: [p] }`                             | `face-erasure.ts`                                                     |

**Measured on the live Immich v4 (read-only, 2026-12-19)**: `createdAt.gte`, `albumIds.any`, `hasAlbums.eq`,
`personIds.any` and an empty `filter` (`{}`) are all accepted (200). `personIds.any` needs v4-pattern uuids, which is what
Immich issues today. `orderBy` is optional, an object with `field` (default `fileCreatedAt`) and `direction` (default
`desc`); this server never sends it and relies on the default order with the cursor. A refusal would be a 400 that the
callers log and throw (a 502 for the helper, `ImmichUnavailableError` for the face listing), never a silent empty list.

The tests' Immich fakes (`tests/immich-structured-search.test.ts`, `tests/face-engine.test.ts`) answer 400 to any flat
field, so a caller going back to the deprecated form fails them. The media anomalies page no longer numbers its
orphan pages: it asks one page of 100 by cursor (`GET /api/admin/medias/orphans?cursor=`), shows "previous / next",
and the scan's multi-album list is searched and paged by the page's own load (`?q=`, `?page=`).
