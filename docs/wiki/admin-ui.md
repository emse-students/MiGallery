# One model for every admin section

Owner decision, 2026-12-19 (mock-up validated). Every admin section reads the same top to bottom, so
a person who knows one knows all of them, and **a person is always picked by typing** (the gallery
has ~700 accounts: a `<select>` of every user, once per association, was the old shape).

## The model

The reference is `src/routes/admin/visibilite/+page.svelte`. Top to bottom:

1. **Header** - `AdminPage`: icon, title and one-sentence subtitle (both from `admin-sections.ts`),
   the primary action on the right (`actions` snippet).
2. **Tiles or tabs with counts** - `AdminTiles` (links: the filter lives in the address).
3. **Toolbar** - `AdminSearch`, filters, and the person picker where one is needed.
4. **Rows** - `PersonRows` > `PersonRow`: avatar, name, two grey info lines (promo · formation ·
   campus, then what the section adds), actions right-aligned. The rights of a member sit between
   identity and actions as `RightPills`.
5. **Pagination** - 50 per page, computed on the server (`paginate` in `#lib/admin/paging.ts`),
   `AdminPager`. The state (`q`, `f`, `a`, `page`) is in the URL (`listHref`), so a page reloads and
   shares.
6. **Empty / loading / error** - `EmptyState` (or the picker's own note), one sentence saying what
   to do next.

Shared pieces, one shape each: buttons are `btn`, `btn primary`, `btn danger` (`src/app.css`), no
section-local button classes; a confirmation is `showConfirm()` (`#lib/confirm.ts`); success and
failure are `toast`; a dialog is `Modal` (native `<dialog>`); colours come from the tokens of
`src/app.css`; every visible string goes through Paraglide in both languages.

The row, tile and pill styles live in their components (scoped), not in `shared-admin.css`, because
"Mon association" is outside the `.admin-shell` layout and must look identical.

| Piece                                   | File                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------- |
| Tiles / tabs                            | `src/lib/components/AdminTiles.svelte`                                       |
| Row container and row                   | `PersonRows.svelte`, `PersonRow.svelte`, `PersonTag.svelte`                  |
| Rights as toggle pills (`aria-pressed`) | `RightPills.svelte`, words in `src/lib/admin/right-labels.ts`                |
| Member table of one association         | `AssociationMembers.svelte` (filter, picker, rows, confirmed removal, pager) |
| Person picker                           | `PersonPicker.svelte`, rules in `src/lib/person-search.ts`                   |

## The person picker

`PersonPicker` replaces `UserSearch` (album editors) and `ProfilePicker` (sharing card). A field you
type into, at most **8** results from **2** characters (`PERSON_SEARCH_LIMIT`, `PERSON_SEARCH_MIN`),
each with `Avatar`, the name and the grey line.

- `mode="single"` calls `onPick(person)`; `mode="multi"` keeps `selectedIds` and shows chips.
- Source: `users={roster}` searches in memory (the album editors and the sharing card already load
  their roster); without it the picker asks the server, debounced 200 ms, an older request aborted.
  `notInAssociation` hides an association's members on the server.
- WAI-ARIA combobox: arrows, Enter, Escape, Tab; focus stays in the input. The list is portalled to
  `<body>` with `placePopover`; inside a native `<dialog>` the top layer would hide it, so a picker in
  a dialog passes `portalled={false}`.

### `GET /api/admin/users/search?q=&exclude=&notInAssociation=&limit=`

Kept under `/api/admin/users/` as the owner suggested, although a manager may call it: the name says
"the people list of the administration surfaces", the gate is in the handler.

- **Who**: the platform admin (session or `admin` key) and a member holding `manage_members` in any
  association. Anonymous 401, a plain member 403, a non-admin key 403. With `notInAssociation`, a
  manager may only name an association they manage (403 otherwise: the answer would say who belongs
  to another one).
- **Reach, by design**: a member holding `manage_members` can search the WHOLE directory through this endpoint
  (2 characters minimum, at most 20 results, only the 7 public fields above), because adding a member to an
  association needs it. Only `notInAssociation` is restricted: a manager may name only the associations they manage.
- **What**: `{ users: [{ id_user, name, first_name, last_name, promo, formation, campus }] }`. Never
  an email, a role or a photo reference. Under two characters: an empty list. `limit` default 8, at
  most 20; `exclude` is a comma-separated list of ids (at most 200).
- **How**: every word of the query must appear in the name, first name or last name (`jean dup`
  finds `Jean Dupont`); `LIKE` wildcards in the query are text. Code: `src/lib/server/people-search.ts`.
- Tests: `tests/person-picker.test.ts`.

## Sections

| Section                                | Status                                                                                                                                                                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Associations (`/admin/associations`)   | Phase 1 done: tabs per association, picker, member filter, pills, confirmed removal, creation form in a dialog                                                                                                                           |
| Mon association (`/mon-association`)   | Phase 1 done: the same member table, scoped to the manager, grant ceiling kept                                                                                                                                                           |
| Utilisateurs et rôles (`/admin/users`) | Phase 1 done: tiles (all, platform admin, one per association, none), common rows, "Voir en tant que" and "Agir en tant que" on each row, shared `Modal`s. `users/[id]` (the view-as page) is unchanged                                  |
| Visibilité (`/admin/visibilite`)       | Phase 2 done: `AdminTiles` for the six filters, rows are `AdminRow` with "Ouvrir" and "Modifier" as buttons                                                                                                                              |
| Anomalies des médias (`/admin/medias`) | Phase 2 done: orphans read ONE page of 100 by Immich cursor (previous / next, no total, no full-list load); the scan's multi-album list is searched (`AdminSearch`) and paged (`AdminPager`) by the page's load; album picker in `Modal` |
| Corbeille                              | Phase 2 done: the bin's ids are listed once, the details of ONE page of 50 are read, `AdminRow` with restore / purge buttons, both through `showConfirm()`, no utility classes                                                           |
| Clés d'accès                           | Phase 2 done: tiles (all / to review), `AdminRow`, creation, rescope and the one-time secret in `Modal`, revocation through `showConfirm()`                                                                                              |
| Journal d'activité                     | Phase 2 done: category tiles, `AdminSearch`, actor through `PersonPicker` (server source), 50 entries a page with `CursorPager`, the row window grows from 400 rows instead of always reading 2000                                       |
| Base de données                        | Phase 2 done: backups as `AdminRow`, repair confirmation in the shared `Modal`, colour tokens                                                                                                                                            |
| Documentation                          | Phase 2 done: colour and radius tokens, no raw hex                                                                                                                                                                                       |
| Admin home (`/admin`)                  | Phase 2 done: `AdminTiles` linking to the sections, the number worth a look on each                                                                                                                                                      |

Shared pieces added in phase 2: `AdminRow` (the row of anything that is not a person: album, key, bin item, backup,
orphan) inside the same `PersonRows` container, and `CursorPager` (older / newer links for a feed paged by a cursor,
the position in `?before=` and `?trail=`). `AdminTiles` takes an optional `count` (the audit categories have no honest
one).

See also [governance](governance.md) (associations, rights) and [admin-area](admin-area.md) (the
registry, the gate).
