# Legacy compatibility

Old shapes the app still honours so that nothing a person holds breaks silently. Each entry says what
is kept, what signals its use, and what ends it.

## The album-id link of an unlisted album

**Before 2026-12**, the link to an unlisted album was its album page (`/albums/<album id>`): the
Immich album UUID was the whole secret, with no expiry and no way to change it. Share tokens
([albums-and-permissions](albums-and-permissions.md#share-links)) replace it with a link that carries
`?k=<token>`, can expire, and can be rotated or revoked; only its hash is stored.

**Decision (2026-12-06): keep honouring each old link, as a logged signal, until its album's staff
rotate it** - rather than migrating every unlisted album to a token at once. A migration would have
turned every link already shared (in a Canari conversation, a printed flyer, a message) into a dead
page the day it shipped, with no way to tell who was holding which. Keeping them breaks none, and the
log lists exactly the albums still to rotate.

**Final disposition (owner, 2026-12-06): the old unlisted albums keep their legacy UUID links OPEN
for good.** There is no rotation campaign and no date: nobody is asked to rotate, and nothing is
closed on a schedule. The flag still clears when an album's staff rotate or close the link themselves
(or the album stops being `unlisted`), and the warn signal stays as a record, not as a to-do list. The
"Ends" paragraph below therefore describes the only way an entry leaves: its holders act, or never.

How it works:

- the upgrade (`upgradeAlbumAccess`, `src/lib/db/access-migration.ts`) sets `albums.legacy_link_open
  = 1`, ONCE (when the column is added), on every album that is `unlisted` at that moment;
- while the flag is 1, a request that NAMES the album (its page, or any of its photo routes) opens it as
  before, and the generic photo proxy accepts `?album=<id>` with no token. Each album's use is
  logged once per ten minutes at `warn` ("album opened through its legacy id link; its owner should
  rotate the link", with the album id) - a grid asks for hundreds of photos, so the line is per album
  and window, not per photo;
- the flag is cleared when the album's staff mint a token with "New link (closes the old ones)"
  (`POST /api/albums/[id]/share-link` with `rotate: true`), when they close every link, and when the
  album stops being `unlisted`. From then on the bare id opens nothing;
- an album that becomes unlisted AFTER the upgrade is born with a token and never with the flag;
- an old album is also still LISTED to every signed-in viewer (the albums page, `GET /api/albums`), as
  before; a tokened album is not, since it is a secret link.

**Ends**: when no album has the flag set. `SELECT id FROM albums WHERE legacy_link_open = 1` is the list
of what is left; the code path (`legacy_link`, `legacy_listed` in `explainAlbumAccess`, the
`namedInUrl` credential) is removed with the last of them. Nothing here is tied to a date, because the
holder of the link decides when it stops.

## The open cover of a private album

**Known, accepted exception (decision 2026-12-06, applying "link previews never break on external
sites or in Canari").** `GET /api/albums/[id]/cover` and `/og-cover` serve a PRIVATE album's cover to
anyone who asks, with no session and no key. It is one cropped photo; the album's contents stay gated.

**Why it is kept**: Canari builds a keyless `og-cover` URL for every album visibility (private included:
the owner asked on 2026-11-27 that private albums show their preview with its cover), and some of those
URLs already sit in messages that were sent and cannot be rewritten. Gating the cover now would blank them.

**What exists to leave it**: `GET /api/albums/[id]/preview` returns, to a key, an additive `coverUrl`
signed with `?sig=` (`src/lib/server/cover-signature.ts`); `cover` and `og-cover` accept the signature. A
page's own `og:image` is already absent for a private album.

**Exit plan**:

1. Canari switches `fetchMiGalleryPreview` to `coverUrl` and ships it to production.
2. Measure whether keyless private-cover URLs are still requested: every private-cover answer writes ONE
   info line, `private album cover served under the accepted exception`, with `visibility: private` and
   `signed: true|false` and no album id. `signed: false` is the count that matters.
3. Gate the private cover (the one `return` for `private` in `requireCoverAccess`,
   `src/lib/server/album-asset-access.ts`) when the `signed: false` count reaches zero, or after a dated
   window the owner sets. `tests/album-read-routes.test.ts` ("a private cover is still served
   anonymously") becomes the refusal test.
