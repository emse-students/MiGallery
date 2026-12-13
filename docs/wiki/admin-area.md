# The administration area

`/admin` is a short dashboard: one line per thing that needs a look (API keys to check, items in
the bin, media anomalies from the last scan, date and size of the last backup, server uptime), each
linking to its page. The server reads only cheap local facts (`+page.server.ts`: keys to check,
last backup through `#lib/server/admin-backups.ts`, uptime); the bin and the anomalies cost a round
trip to the photo server, so the page asks for them after it shows (a line reads "Chargement" then
its count). Every page below it shows a breadcrumb (Administration > section > page).

**One navigation.** The site's own side navigation (and bottom bar) steps aside on every `/admin`
route (`isAdminArea` in the root layout), so only the admin sidebar shows. On a phone it is a slim
bar whose button names the current page and opens the grouped list, with no scroller and no cut
label. The Documentation link and "back to the site" sit in the sidebar footer.

## One registry

`src/lib/admin/admin-sections.ts` is the ONE table: key, route, group, `label()`, `summary()`, icon.
The dashboard lines, the navigation, the breadcrumb and **every page's `AdminPage` header** read it,
so a page's title and subtitle ARE the entry's label and summary, and its header icon IS the nav
icon (`icon={section.icon}`): they cannot drift apart. Words are plain French, no jargon, each
summary one sentence ending in a full stop; `tests/admin-hub.test.ts` pins the sync, the plain
words, the sections and the breadcrumb. An entry with `inNav: false` (Documentation) is served and
linked from the footer but is not a nav row. Shape borrowed from Canari's
`frontend/src/lib/admin/adminSections.ts`.

| Section | Pages                                                         |
| ------- | ------------------------------------------------------------- |
| Membres | Utilisateurs et rôles (with "Voir en tant que"), Associations |
| Albums  | Visibilité des albums, Anomalies des médias, Corbeille        |
| Accès   | Clés d'accès, Journal d'activité                              |
| Serveur | Santé du serveur, Base de données (to be merged into one)     |

To add a page: create `src/routes/admin/<name>/`, add its entry and its two messages
(`adms_<name>_label`, `adms_<name>_summary`), and give the page
`const section = adminEntry('<key>')` with `title={section.label()}`,
`subtitle={section.summary()}` and `icon={section.icon}`. The test fails on a page that types its
own title or icon.

## Long lists: the server filters and cuts, the address holds the state

The members, the albums' visibility and the albums a member can open used to ride whole in the page
(569 members: 18.5k DOM nodes, a 1.67 MB document). Each load now filters (`q`, a filter, `role` or
`show`), counts over EVERY row, and returns ONE page of `PAGE_SIZE` (50) rows; the state lives in
the query string, so a page reloads and shares as it is and works without script. Pure helpers,
shared by the loads and `tests/admin-lists.test.ts`: `src/lib/admin/paging.ts`
(`paginate`, `parsePage`, `listHref`), `visibility-filter.ts`, `member-list.ts`, `view-as.ts`.
`AdminSearch` (a GET form, debounced 250 ms as UI only) and `AdminPager` are the shared controls. A tile
and the rows it filters to are ONE predicate (`matchesVisibilityFilter`), so a count never disagrees
with its list. The PDF export of the members loads the full list from `/api/users` only when opened.

## S1 `/admin/visibilite` - who can open each album (read only)

`src/lib/server/admin-visibility.ts` reads every album with what the album rule reads: the effective
visibility (a blank value is `private`, an unknown one is shown as `private` with a warning), whether
it is listed, the share links that are live NOW (not revoked, not expired), whether the old bare-id
link still opens it, and how many members, formations and promos are named. The page opens on six
tiles that are FILTERS (all, private, open to the signed-in, by link, old links to renew, by link
with no active link), a search by album name, and a dense table: the album (a link to it, plus
"Modifier", which opens the album with its editor: `/albums/<id>?edit=1`), a short visibility badge,
the named-members count and the link state, paginated. It changes nothing: visibilities and links
are edited in each album's editor. **Proposal, not built:** a bulk visibility change from this table
would be cheap only through the existing per-album update route, once per selected album; it needs a
confirmation naming the count and a journal row each, so it is left for a decision.

## S2 `/admin/users/<id>` - a member, and what they can open (a read-only simulation)

"Voir en tant que" is an action on each row of the members page and the member's own page
(`/admin/users/<id>`, or `/admin/users/visitor` for a person not signed in). The old
`/admin/voir-en-tant-que?u=<id>` answers a permanent redirect (308) to it. The page shows, album by
album, whether that person can open it and WHY (`ruleText` of the rule `explainAlbumAccess`
answered), with counts per visibility, a search and an open/closed filter, paginated. It asks the one
album rule with the member's role, formation and promo and the listing flag, exactly as the listing
does, so the answer is what they would see; an unlisted album shows closed to a member who was not
handed its link; an unknown member is a 404. **It never touches the admin's session**: no cookie, no
impersonation row, no write at all (`tests/admin-visibility.test.ts` counts the journal before and
after). Login-as (`/admin/login-as`, a POST behind a confirmation, audited) stays for the rare case
where the admin must really act in a member's place; the page links to it as "Agir en tant que".
An album the member can open but that is `visible = 0` carries "Masqué de la liste" next to "Ouvert".

## Documentation moved

The internal documentation (the rendered `docs/wiki`) is at **`/admin/documentation`**, reached from the
sidebar footer (it is not a nav row); `/admin` used to render it.

## The shared gate

Every admin page loads behind `requireAdminPage` (a signed-out visitor goes to the sign-in and back, a
member who is not an admin goes home), and the layout's server load applies it to the whole area. The
database page used to read the session from its parent and answer 403; it now uses the same gate. Its
four timed reloads (`setTimeout(... location.reload)`) are gone: each action awaits its own result
and then `refreshAll()`, so the page shows what the server holds when the action is done, never what
it guessed after a delay.

## Granting or removing admin

Changing a member's role to or from `admin` (`/admin/users`) asks for a confirmation that NAMES the
consequence (`roleChangeConsequence`, `src/lib/admin/role-change.ts`): the whole administration opens
or closes for that person. The change is journaled by `PUT /api/users/[id]`: an `update` row of the
member whose `changes.role` holds the role before and after (the activity log shows it as an account
change). The last administrator cannot be demoted (`admin-floor.ts`). Pinned by `tests/admin-hub.test.ts`.

## The server page and the trash details (PR B)

- `/admin/database` is the ONE page of the Serveur section: Sauvegardes (create, download the current file, a list of backups with a readable date and size, each downloadable and restorable behind a confirmation), Santé (uptime, server version, memory as one figure with a status, the raw figures in a collapsed "Détails techniques"; DB inspection and repair), Zone de danger (import). `/admin/metrics` is gone and answers 308 to it. The dashboard's uptime line links to `#sante`.
- A backup is downloaded through `GET /api/admin/db-backup/download?filename=`, resolved by `resolveBackupFile` (bare name of the backup pattern that exists, anything else is a 404). The file is streamed (never read whole into memory), the path is refused when its real location is outside the backup folder (a symlink), and `db-restore` resolves through the same function. **An admin-scoped API key can download the whole database this way, exactly as it can through `db-export`: intentional, the admin scope is the whole-database scope.**
- The orphan covers cleanup lives on the medias page (Albums section).
- Trash: each item shows its origin album(s) and the deletion and purge dates; a thumbnail that fails to load shows a "Média introuvable" placeholder. Immich records NO deleter, so none is shown. The purge date is the deletion date plus Immich's `trashDays` (read from its server config, 30 by default, logged when unreadable), through `POST /api/admin/trash-context`.
