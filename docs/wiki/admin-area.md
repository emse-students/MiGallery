# The administration area

`/admin` is a hub, not a page of its own: it lists every admin page in three groups, each row with
its title and a one-line summary. Every page below it shows a breadcrumb (Administration > group >
page) and the side navigation (a top strip of tabs on a phone) lists the same rows.

## One registry

`src/lib/admin/admin-sections.ts` is the ONE table: key, route, group, `label()`, `summary()`, icon.
The hub, the navigation, the breadcrumb and **every page's `AdminPage` header** read it, so a page's
title and subtitle ARE the entry's label and summary: the nav, the hub row and the page cannot drift
apart (they did: "Gestion des clés" in the nav, "Gestion des clés API" on the page). Words are plain
French, no jargon, each summary one sentence ending in a full stop; `tests/admin-hub.test.ts` pins
the sync, the plain words, the groups and the breadcrumb. Shape borrowed from Canari's
`frontend/src/lib/admin/adminSections.ts`.

| Group (hub)       | Pages                                                                     |
| ----------------- | ------------------------------------------------------------------------- |
| Photos et albums  | Anomalies des médias, Visibilité des albums, Corbeille                    |
| Accès et sécurité | Utilisateurs et rôles, Voir en tant que, Clés d'accès, Journal d'activité |
| Le site           | Santé du serveur, Base de données, Documentation                          |

To add a page: create `src/routes/admin/<name>/`, add its entry and its two messages
(`adms_<name>_label`, `adms_<name>_summary`), and give the page
`const section = adminEntry('<key>')` with `title={section.label()}` and
`subtitle={section.summary()}`. The test fails on a page that types its own title.

## S1 `/admin/visibilite` - who can open each album (read only)

`src/lib/server/admin-visibility.ts` reads every album with what the album rule reads: the effective
visibility (a blank value is `private`, an unknown one is shown as `private` with a warning), whether
it is listed, the share links that are live NOW (not revoked, not expired), whether the old bare-id
link still opens it, and how many members, formations and promos are named. The page opens on five
counts (private, open to the signed-in, by link, old links to renew, by link with no active link)
then lists each album with one plain sentence (`describeAlbumReach`) and the things to check. It
changes nothing: visibilities and links are edited in each album's editor.

## S2 `/admin/voir-en-tant-que` - view as a member (a read-only simulation)

The admin picks a member (or "a person not signed in") in a GET form and sees, album by album,
whether that person can open it and WHY (`ruleText` of the rule `explainAlbumAccess` answered). It
asks the one album rule with the member's role, formation and promo and the listing flag, exactly as
the listing does, so the answer is what they would see; an unlisted album shows closed to a member
who was not handed its link. **It never touches the admin's session**: no cookie, no impersonation
row, no write at all (`tests/admin-visibility.test.ts` counts the journal before and after). Login-as
(`/admin/login-as`, a POST behind a confirmation, audited) stays for the rare case where the admin
must really act in a member's place; the result page links to it.
An album the member can open but that is `visible = 0` (the real listing applies that flag; the
team sees every album) carries "Masqué de la liste" next to "Ouvert".

## Documentation moved

The internal documentation (the rendered `docs/wiki`) is at **`/admin/documentation`**; `/admin` used
to render it. Nothing else linked to the old address except the keys page, updated.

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
