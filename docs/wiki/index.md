# MiGallery technical wiki

MiGallery is MiTV's photo gallery for EMSE. It wraps **Immich** (a self-hosted
photo backend) and adds role-based access control, album management with
fine-grained permissions, SSO via Authentik (MiConnect), a face-recognition
directory (trombinoscope / photos CV), and a Svelte UI. The SvelteKit server acts
mainly as an **authenticated proxy** in front of the Immich REST API: Immich
stores and serves the media, MiGallery decides who may see what.

This wiki is the canonical, English source of truth for how MiGallery works. It
is written against the code; when a page and the code disagree, the code wins and
the page is a bug.

## Stack at a glance

- **Framework**: SvelteKit 3 + Svelte 5 runes (SSR, `adapter-bun`), TypeScript
- **Styling**: Tailwind CSS 4
- **Local database**: SQLite via `bun:sqlite` (synchronous by design)
- **Auth**: Authentik OIDC (MiConnect) + signed session cookies
- **Photo backend**: Immich, proxied through `/api/immich/*`
- **Runtime**: Node.js (production container)

## What MiGallery owns vs delegates

- **Immich owns**: the actual photos/videos, thumbnails, face detection, the
  underlying albums and assets.
- **MiGallery owns** (local SQLite): users and their roles/promo/formation, album
  visibility and the four permission dimensions, per-user favorites, photo-access
  consent for the CV directory, audit logs, and API keys.

## Map of the wiki

| Page                                                   | What it covers                                                                                  |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| [architecture.md](architecture.md)                     | Request lifecycle, hooks, CORS/CSRF, repo layout                                                |
| [admin-area.md](admin-area.md)                         | The admin hub, its registry (one title per page), the shared admin gate, granting admin         |
| [admin-ui.md](admin-ui.md)                             | The one model of every admin section, the person picker and its search endpoint, section status |
| [authentication.md](authentication.md)                 | OIDC login, session cookies, roles, scopes, API keys, impersonation                             |
| [canari-notices.md](canari-notices.md)                 | New-photo notices sent through Canari: batch, ledger, outbox, switch, erasure                   |
| [type-checking.md](type-checking.md)                   | Why `bun run check` must not use `--tsgo` (template identifiers go unchecked)                   |
| [immich-proxy.md](immich-proxy.md)                     | The universal `/api/immich/*` proxy, chunked uploads, public assets, caching                    |
| [albums-and-permissions.md](albums-and-permissions.md) | Album visibility, the four permission dimensions, the one access rule, share links              |
| [governance.md](governance.md)                         | Associations and members: the owner decisions, the tables, the seed, the owners, the rights     |
| [legacy-compatibility.md](legacy-compatibility.md)     | Old shapes still honoured (the album-id link), what logs them and when they end                 |
| [photos-cv.md](photos-cv.md)                           | Trombinoscope, face-based "my photos", RGPD photo-access consent                                |
| [face-matching-option-c.md](face-matching-option-c.md) | Face matching option C: the sealed embedding store, measurements, lots A1-A9                    |
| [terms.md](terms.md)                                   | The /cgu page: one version value, claims the code must back                                     |
| [downloads.md](downloads.md)                           | Token-based archive download (native browser save)                                              |
| [search.md](search.md)                                 | Typo-, accent- and word-order-tolerant search, and how a result is ranked                       |
| [seo.md](seo.md)                                       | Link previews, why there is no SEO, and why the head still matters                              |
| [outbound.md](outbound.md)                             | The 4 s deadline on every call to Immich and Authentik, and the three shapes it takes           |
| [bandwidth.md](bandwidth.md)                           | The lossy prod path, the host tuning for it, and what each surface may load                     |
| [viewer.md](viewer.md)                                 | The photo viewer's touch gestures, their thresholds, and the overflow menu that holds delete    |
| [photo-grid.md](photo-grid.md)                         | The photo grid: justified rows, the tile size each DPR needs, virtualisation, select-a-day      |
| [ui-redesign.md](ui-redesign.md)                       | The Google Photos-shaped redesign: the 2026-09-25 audit, its work list and the decisions owed   |
| [jpegli-recompression.md](jpegli-recompression.md)     | The in-place JPEGLI q80 swap on the Immich host: marker, guard rails, results, the 901 refusals |
| [alumni-merge.md](alumni-merge.md)                     | Canari's Alumni merge call: an Alumni duplicate account moved onto the real one, then erased    |
| [data-model.md](data-model.md)                         | The local SQLite schema                                                                         |
| [api-reference.md](api-reference.md)                   | Endpoint groups, auth and shape                                                                 |
| [deployment.md](deployment.md)                         | Docker, CD, secrets, backups                                                                    |

## Conventions used in MiGallery code

- Code comments and developer-facing strings (logs, thrown errors) are English.
  User-visible text goes through i18n, never inline (see the i18n rollout).
- Server logging goes through the structured logger (`createLogger`), not
  `console.*`; persisted audit events use `logEvent` (see architecture.md).
- Text is ASCII (straight `'` and `"`, hyphen `-`); the ellipsis `…` is the one
  intentional exception.
- Svelte 5 runes only (`$state`, `$derived`, `$effect`), never the legacy `$:`.
- Icons: `@lucide/svelte` only (`lucide-svelte` is the deprecated name and is grepped
  for in CI), and only canonical names - `dist/icons/`, never `dist/aliases/`, which
  still re-exports 254 legacy names that render fine until a major drops them.
- No memory buffering for large media: uploads stream to disk, downloads use a
  native token flow. Never accumulate multi-MB buffers.
