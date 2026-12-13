# Responsive and zoom readings - the campaign of 2026-12-05

The owner asked for a full reading of the gallery on a phone and in a browser, the photo zoom
first, and for everything found to be fixed and shipped (2026-12-05). This page is the plan, the
measurements, the cause of each defect and where its fix stands. The viewer's mechanism stays in
[viewer](viewer.md), the grid's in [photo-grid](photo-grid.md); this page only says what was read
and why each change was made.

## The plan

| Axis      | What is read                                                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surfaces  | home, albums list, an album, the viewer (gestures, zoom, info panel, share), Mes photos, Photos CV, Parametres, every admin page, the terms page                        |
| Devices   | the bench Mi 9T (Chrome, 436x887 CSS px, DPR 2.475), the bench iPhone 12 (Safari, 390x844 pt, DPR 3), desktop Chrome at 1440, 1024, 769 and 768 (touch) wide            |
| Networks  | wifi, then Chrome's fixed profiles: fast 4G, slow 4G (150 ms, 1.6 Mbit/s), fast 3G, slow 3G, offline                                                                    |
| Movements | real flings and slow drags through adb (`input swipe`) and WDA, filmed with `screenrecord` and read frame by frame; real two-finger pinches on the iPhone (W3C actions) |
| Races     | a swipe or a close while the original loads, a fling while thumbnails load, two sign-ins at once, the first paint before the data                                       |

**How it was read**, so it can be redone: the state of production was read on
`gallery.mitv.fr` with the owner's account and nothing written (owner, 2026-12-05: no write
during the readings); a fix is read on a local build before its release, and production is read
again after the release. Every screenshot stays outside the repository: they show students.

**The local build reads production's data through a read-only relay.** A local server has no
MiConnect (the production client refuses a `localhost` redirect), no Immich (behind Cloudflare
Access) and an empty database, so a fix could not be read on real photos. The relay, a small
`Bun.serve` outside the repository, answers pages and scripts from the local build
(`bun run build --mode test`, a disposable database holding only the reader's user row) and sends
every DATA request - `/api/*` and SvelteKit's `__data.json` - to `gallery.mitv.fr` with the owner's
session cookie, GET and HEAD only: any other method is refused with a 405 in the relay itself, so
nothing can be written to production through it. The local session comes from the test build's
`/dev/login-as`. Two traps: a FULL page load renders against the empty local database, so a page is
reached by a client-side navigation (whose `__data.json` goes to production); and the iPhone
reaches the relay over plain http on the LAN, where Safari drops the local session cookie's
`Secure` flag, which the relay strips from local answers only. The Mi 9T reaches it through
`adb reverse tcp:5180`. A double tap through WDA's action chain arrives as two overlapping
fingers on iOS; `/wda/doubleTap` sends a clean one.

## What was found, and the cause

| #   | Sev | Where                     | Finding (measured)                                                                                                                                                                                                                    | Cause                                                                                                                                                                                                                                                                                                                                      |
| --- | --- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | P1  | viewer, iPhone            | The zoomed photo is **always blurred** on Safari, the original loaded or not (`naturalWidth` 6240, `complete`): removing `will-change` live made the same frame sharp                                                                 | `will-change: transform` on the `<img>` makes WebKit rasterise it once at scale 1 and stretch that texture; it never re-rasterises at the new scale                                                                                                                                                                                        |
| R2  | P1  | album, Chrome             | On a fling, the action bar lifts by the height of Chrome's toolbar with a white band under it for ~300 ms, then drops back (filmed 3 times out of 3); the albums list's bar does not                                                  | The bottom-fixed bar has no compositing layer of its own and is drawn with the album's fixed cover backdrop, which overflows the viewport (`inset: -10vmax`); Chrome then cannot glue it to the moving toolbar. Hiding the backdrop, or `will-change: transform` on the bar alone, glued it in every frame; removing only the blur did not |
| R3  | P1  | grid, slow link           | After a few flings on Mes photos (705 photos), the 13 visible thumbnails took **~17 s** on slow 4G; 96 thumbnails had been fetched, ~80 of them for rows already left                                                                 | A tile that leaves the window is unmounted but its request is not aborted: the abandoned ones keep the link and the visible ones queue behind them                                                                                                                                                                                         |
| R4  | P2  | grid, any link            | During a fling the tiles are white rectangles, even for thumbnails already in the HTTP cache                                                                                                                                          | Every remounted tile waits for its own IntersectionObserver, then fades in over 300 ms from `opacity: 0`, whether or not its image was already decoded once                                                                                                                                                                                |
| R5  | P2  | album, first paint        | Opened from a link (iPhone, after the sign-in round trip) the album shows **"0 photos" and "This album is empty for now"** without its title until the stream answers                                                                 | The server render has no load running (`$effect` does not run in SSR), so `loading` is `false` with no asset: the empty state is the SSR's first paint                                                                                                                                                                                     |
| R6  | P2  | viewer, phones            | Zooming past 1.3x replaces the preview (2160 px, ~300 kB) by the original (6240 px, 4-6 MB): **28 s on slow 4G**; on the Mi 9T a pinch dropped a 50 ms frame at the switch and a **133 ms** one when the original arrived mid-gesture | A fixed 1.3x threshold, although the preview stays sharp up to ~2x on a phone (2160 px for 1079 device px); the new `src` is set on the live element, so its decode lands inside the gesture; a swipe away does not abort it                                                                                                               |
| R7  | P2  | viewer, desktop           | Ten wheel events of 4 px (a light trackpad stroke, 40 px in all) zoom to **3x**                                                                                                                                                       | The wheel handler adds a fixed 0.2 per event whatever its `deltaY`; a trackpad sends many small events                                                                                                                                                                                                                                     |
| R8  | P2  | sign-in                   | A tab ended on a bare **"State validation failed"** page: two sign-ins were started at once (two tabs), and the first to come back found the other's state                                                                            | One `__oidc_state` cookie for every flow in flight: the second login overwrites the first's state                                                                                                                                                                                                                                          |
| R9  | P3  | viewer, Android           | With the info panel open, the system back closes the whole viewer                                                                                                                                                                     | The panel holds no history entry of its own                                                                                                                                                                                                                                                                                                |
| R10 | P3  | admin, phone              | The admin tab strip scrolls sideways with no hint, and the **active tab is off screen** (Utilisateurs, Medias...)                                                                                                                     | The strip is never scrolled to its active tab                                                                                                                                                                                                                                                                                              |
| R11 | P3  | viewer, any               | A zoomed photo cannot be left by a swipe: the drag stops at the edge, and the photo must be unzoomed first                                                                                                                            | The pan clamp swallowed what the finger asked beyond the frame                                                                                                                                                                                                                                                                             |
| R12 | P3  | every page, server render | A full page load posts a `script-src-attr` report to `/api/csp-report` (the header avatar), and the policy would block it once enforced                                                                                               | Svelte writes an `onerror` / `onload` handler of a server-rendered `<img>` as an inline attribute (`onerror="this.__e=event"`) to replay it after hydration                                                                                                                                                                                |
| R13 | P3  | admin, phone              | The database size ("104.23 MB") breaks between number and unit                                                                                                                                                                        | No `nowrap` on the stat; four byte formatters disagreed on units (`MB` and `Mo`, 1000 and 1024)                                                                                                                                                                                                                                            |

Read and found right: the viewer's swipe, swipe-down and Android back (no ghost history entry),
the pan clamps at 3x, the grid's pinch density (4 -> 5 -> 2 a row), the desktop and tablet frames
of the viewer, every page's layout at rest on both phones, Safari's bottom bar following its
collapsing toolbar, and no long task during a fling on the Mi 9T.

## The fixes, by release

| Lot             | Findings                      | State                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 - the viewer  | R1, R6, R7, R9, R11           | shipped in v2.28.0 (2026-12-05)                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2 - grid, pages | R2, R3, R4, R5, R10, R12, R13 | shipped in v2.29.0 (2026-12-05); read again in production on the Mi 9T (bar glued in every frame of a filmed fling) and desktop (no CSP report, no "0 photos" first paint, one stream request)                                                                                                                                                                                                                                       |
| 3 - sign-in     | R8                            | one cookie per flow (`src/lib/auth-flow.ts`); two flows side by side pinned against the built server by `tests/auth-routes.test.ts` (MiConnect refuses a local callback, so no hand reading); shipped in v2.30.0 (2026-12-05), production sets `__oidc_flow_<state>` scoped to the callback. The ID token's nonce is checked against the flow since (see [authentication](authentication.md#one-cookie-per-sign-in-flow-2026-12-05)) |

### Lot 2, as read on the local build (2026-12-05)

- **R2**: three flings each way on the album page, then four down and three up on Mes photos,
  filmed on the Mi 9T while Chrome's toolbar collapsed and came back: the bar sits on the screen's
  edge in every frame (134 and 150 frames at 15 fps). The fix is one rule, `.bottom-bar-layer`
  (`src/app.css`), on the tab bar, the album's action bar and the selection bar.
- **R3**: four flings on Mes photos on slow 4G, then the 23 visible tiles loaded in **7.6 s** (17 s
  for 13 before); 10 abandoned thumbnails were cut after their headers.
- **R4**: flinging back over rows already seen shows no blank tile (0 of 17 and 0 of 24); a row
  whose load was cut on the way down loads again, which is what it should do.
- **R5**: the server render of an album carries its title and date and the loading state, with no
  "0 photo"; Mes photos shows its loading state, and the grid's "empty" waits for a settled load
  (`photosView`, pinned by `tests/photos-view.test.ts`).
- **R10**: Médias, Corbeille and Utilisateurs open with their tab centred (or at the end of the
  row for the last one).
- **R12**: no CSP report on a full load of `/albums`, an album or `/admin/logs`; the seven image
  error handlers are one attachment, `onImageError` (`src/lib/image-error.ts`).

**A defect the reading caught before it shipped**: the first version of `hasLoaded` read the old
`loading` inside its setter. The album page starts its load from an effect, so the effect began to
depend on `loading`, and every settle restarted the load: about 180 stream requests in 8 seconds,
the spinner restarting every few frames (seen by the owner). The setter reads it untracked, and the
effect calls the load under `untrack`, so it follows the album and nothing else.
