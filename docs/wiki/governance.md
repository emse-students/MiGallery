# Governance: associations and their members

MiGallery is becoming multi-association: MiTV (Saint-Etienne) first, then MiProd (Gardanne). This
page records the owner decisions (2026-12-06) and what each slice has shipped. Today the association
was only the global role `mitviste`; since S5 it is a membership, and since S5b the label is gone.

## Decisions

- **MiGallery keeps its own roster** of associations and members: no link to Canari is required.
  The stack stays SvelteKit + SQLite + Immich; only the governance model follows Canari's.
- **Members carry fine-grained rights**: upload, manage albums, publish beyond the association,
  moderate, manage members, see all.
- **Each association grants upload rights to its own members.** The platform admin only names an
  association's first manager.
- **Every existing album is owned by MiTV** (`mitv`, owner decision 2026-12-07): albums have no
  creator column, so nothing finer can be read. A newly created album is owned by MiTV too, until S5.
- **Nobody holds `can_manage_members` until the platform admin names them** (S6 builds the page that
  right opens, `/mon-association`; this release names nobody). The platform admin keeps
  `/admin/associations`.
- **Legacy unlisted share links** of old albums stay open for good: see
  [legacy-compatibility](legacy-compatibility.md#the-album-id-link-of-an-unlisted-album).

### Owner decisions of 2026-12-18

1. **No date for MiProd.** Its first photos are published when the slices are done, and the slices ship
   one release at a time (never several in one deploy).
2. **Association managers manage their members, albums and bin on a dedicated, simple "Mon association"
   page**, separate from `/admin`, which stays for the platform admin only. `can_manage_members` is the
   right that opens it. Built in S6 ([below](#s6-the-mon-association-page-and-the-album-filter)).
3. **With several associations, members see ONE album list** (by school year, as today), the association
   named on each album, and a filter by association. Built in S6.
4. **The six per-member rights stay; no role presets replace them.** What matters is that managing them
   is clear. Three levels, in words: the **platform admin** (everything, `/admin`), the **association
   admin** (a member holding `manage_members`, who runs their association on "Mon association") and the
   **association member** (acts by the rights they were given). The platform admin names the first
   association admin; nobody is named by S6.
5. **The legacy `mitviste` label retires in the release after S5** (S5b, below), and rolling back to
   v2.36.0 stops being supported then.
6. **A new album is created through a wizard, so everything is filled in** (decided 2026-12-06 and 2026-12-18;
   built in S6b, [below](#the-album-creation-wizard-s6b)). Editing an existing album keeps the editor.
7. **A photo in no album belongs to the association of the person who uploaded it**, captured at upload time;
   the existing photos in no album go to MiTV. Built in S6c ([below](#s6c-a-photo-in-no-album-has-an-owning-association));
   it closes the first S6 prerequisite.

## Slices

| Slice  | What                                                                                                                                               | State       |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| S0     | one album access predicate with reasons                                                                                                            | merged      |
| S1, S2 | `/admin` visibility audit and view-as, both read only ([admin-area](admin-area.md))                                                                | merged      |
| S3     | the two tables and the MiTV seed (this page)                                                                                                       | merged      |
| S4     | album owner backfill (an association per album) and the admin member page                                                                          | merged      |
| S5     | the access predicates read memberships instead of the role ([S5](#s5-the-predicates-read-memberships))                                             | merged      |
| S5b    | the `mitviste` label is retired, `user_version` 6 ([S5b](#s5b-the-label-is-retired))                                                               | merged      |
| S6     | the "Mon association" page, one album list with an association filter ([S6](#s6-the-mon-association-page-and-the-album-filter))                    | merged      |
| S6b    | the album creation wizard ([S6b](#the-album-creation-wizard-s6b))                                                                                  | merged      |
| S6c    | a photo in no album is owned by its uploader's association, MiTV for the existing ones ([S6c](#s6c-a-photo-in-no-album-has-an-owning-association)) | merged      |
| C1     | campus: read from MiConnect, an additional grant, a label on albums (retired by S7), `user_version` 7 ([Campus](#campus-c1))                       | merged      |
| S7     | album co-ownership, the campus label retired, `user_version` 10 ([S7](#co-ownership-s7))                                                           | merged      |
| V1     | ONE visibility question, the selection rows, `user_version` 11 ([V1](#one-visibility-question-owner-decisions-of-2026-12-23))                      | this change |

## S3: the tables and the seed

`associations(id, name, city, created_at)` and `association_members(association_id, id_user,
can_upload, can_manage_albums, can_publish_outside, can_moderate, can_manage_members, can_see_all,
created_at)`, one row per member, rights stored as 0/1 columns, cascading on deletion of the
association or the user. Both are created by `schema.sql` ([data-model](data-model.md)).

**The seed** (`seedAssociations`, `src/lib/db/association-migration.ts`) runs once, when
`PRAGMA user_version` is 2, and moves the file to 3:

1. a consistent copy of the database (`VACUUM INTO`) goes to `migallery_pre_associations_<time>.db` in the
   backups folder every backup uses (`BACKUP_DIR`, default `data/backups`): written to a `.tmp` and
   renamed when complete, after which every other pre-seed file is deleted, so exactly one file
   remains and it is the snapshot taken right before the attempt that runs; a database with no
   account and no album needs none; without a writable folder the seed does not run;
2. in ONE transaction (re-reading the version under the write lock, so two processes starting together
   seed once) it inserts the association `mitv` (MiTV, Saint-Etienne) and one member per
   account whose `users.role` is `mitviste`, then asserts the member count equals the mitviste count
   and logs it; a mismatch rolls everything back, version included, and the next start retries;
3. the rights written are what the `mitviste` role reaches today: upload, manage albums, publish
   beyond the association, moderate, see all. `can_manage_members` is 0, because assigning roles is
   the platform admin's today.

**Nothing reads these tables yet.** No access predicate changed: the album rule still reads
`users.role`, and a membership dropped when an alumni duplicate is merged is logged with its rights, never silent; a role change made after the seed is NOT mirrored into the tables (S5 switches the
reader and owns that synchronisation). The proof is `tests/association-seed.test.ts`: a pre-S3 file is
rebuilt, started again, and S1's visibility report plus every per-member listing answer of S2 are
compared before and after, deep-equal.

## S4: every album has an owning association

**The shape: a table, `album_owners(album_id, association_id, created_at)`, not a column on `albums`.**
The key is `(album_id, association_id)`, so an album may have SEVERAL owners: the S7 co-ownership
reuses the table as it is, where a column would need a migration then. Both ids cascade (an album
deleted takes its owner rows with it). Created by `schema.sql` ([data-model](data-model.md)).

**The backfill** (`backfillAlbumOwners`, `src/lib/db/album-owner-migration.ts`) runs once, when
`PRAGMA user_version` is 3, and moves the file to 4, after the S3 seed so a fresh file reaches 4 in
one start:

1. the same backup helper as S3 (`backupBeforeMigration`, `src/lib/db/migration-backup.ts`: `VACUUM
   INTO` a `.tmp`, rename, prune): `migallery_pre_album_owners_<time>.db`, exactly one file, the
   snapshot taken right before the attempt that runs; without a writable folder the backfill does not run;
2. one `BEGIN IMMEDIATE` transaction that re-reads the version under the lock, gives every album to
   `mitv`, then asserts that every album is owned exactly once (and that MiTV exists); a mismatch
   rolls everything back, version included, and the next start retries.

**A newly created album** is given to MiTV in `POST /api/albums` (`ownAlbumByDefault`), the only place
the app inserts an album (a test fails on a second one). The two scripts that insert albums
(`init-db.cjs`, `migrate-export-db.cjs`) write into a file the app then starts on, and the backfill
covers it.

**Platform-admin member management**: `/admin/associations` lists each association, its members, their
six rights as checkboxes and the number of albums it owns; `POST` and `DELETE`
`/api/admin/associations/[id]/members` (admin scope only, body `{ userId, rights? }`) add, change or
remove a member. A new member gets upload only unless the admin ticks more. Every change writes an
`association_member_set` / `association_member_removed` row in the logs. A mitviste, even a member of
the association, cannot call it.

**Nothing reads `album_owners` for access yet.** The proof is `tests/album-owner-backfill.test.ts`:
S1's report and every S2 listing answer are compared before and after, deep-equal. The alumni merge
needs no entry: `album_owners` names no user.

## S5: the predicates read memberships

Nothing asks `users.role === 'mitviste'` any more. `isStaffRole` is deleted; a test fails on its return.
**The role itself is NOT retired in this release** (rollback safety, below): it stays stored as a legacy
label, is never newly given, and is read by nothing.

**Two questions replace it** (`src/lib/db/memberships.ts`, `src/lib/rights.ts`), the platform `admin`
always passing (the role compared lower-cased, as the old rule did, in ONE helper, `isPlatformAdmin`):

- `mayActOnAlbum(user, albumId, right)`: a member of an association that OWNS the album
  (`album_owners`) with the right set. An album with no owner row is the admin's alone. Several owners
  (S7 co-ownership) work as they are: any owning association granting the right is enough.
- `memberHasRight(user, right)`: the right in ANY association, where no album is in the question.

**Every consumer of the old test, and what it asks now:**

| Consumer                                                                    | Question                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| album rule step 4 (`explainAlbumAccess`): album pages, photo routes         | `mayActOnAlbum(..., 'see_all')`                                                                                                                                                                                                                                                                                                |
| albums page, `GET /api/albums`, admin view-as listing                       | `isAlbumListed`: open by the rule AND (`visible` or `see_all` on it)                                                                                                                                                                                                                                                           |
| `requireViewerOfAlbum` (reads every photo of an album)                      | `mayActOnAlbum(..., 'see_all')`                                                                                                                                                                                                                                                                                                |
| `requireAssetRead` (one photo)                                              | SCOPED: the album rule over the albums Immich says hold the photo (so `see_all` of an owning association); only a photo no known album holds, or whose albums Immich did not name, falls back to `memberHasRight('see_all')`                                                                                                   |
| proxy `DELETE assets` (any asset)                                           | SCOPED: `moderate` on an owning association of an album holding EACH photo; a photo Immich cannot place is refused; a photo in no known album falls back to `memberHasRight('moderate')`; a member still deletes their own uploads                                                                                             |
| the PhotoCV album as a whole (`/api/people`), `/photos-cv`                  | `moderate` on the association that OWNS the `PhotoCV` album, `memberHasRight('moderate')` while it has no owner row                                                                                                                                                                                                            |
| create an album, the permission options                                     | `requireRight('manage_albums')`; a new album is owned by the creator's first association holding `manage_albums` (and `publish_outside` when born beyond private: creation never does what editing the same album would refuse); MiTV for an admin or a key; a member with no such association gets 403 BEFORE Immich is asked |
| edit, delete, cover, info, metadata, permissions, share-link read and close | `requireAlbumRight(id, 'manage_albums')`; an album this gallery does not know stays 404 for a member holding the right, 403 for anyone else                                                                                                                                                                                    |
| add photos to an album                                                      | `requireAlbumRight(id, 'upload')`                                                                                                                                                                                                                                                                                              |
| make an album `authenticated` or `unlisted`, create its share link          | `publish_outside` on the album (`mayChangeVisibility`); keeping the visibility or going private needs nothing more                                                                                                                                                                                                             |
| the page controls                                                           | per ALBUM on an album page (`albumRightsOf`, sent with the album: edit and remove need `manage_albums`, "+" needs `upload`, delete photo needs `moderate`); elsewhere the member's rights (`rightsOf`): create button `manage_albums`, photos-cv `moderate`                                                                    |

An album is created in the same transaction as its owner row (`assertAlbumOwned`): a creation that cannot
be owned is cancelled, never committed ownerless. The two scripts that insert albums (`init-db.cjs`,
`migrate-export-db.cjs`) write the MiTV owner row through `scripts/own-albums.cjs` and throw on an orphan
(a file the app has not started on has no owner tables yet: its first start backfills).

**S6 prerequisites (what S6 closed, what it did not).** (1) **CLOSED by S6c** ([below](#s6c-a-photo-in-no-album-has-an-owning-association)):
a photo in NO local album (or whose albums Immich did not name) was read by `see_all` in ANY association and
deleted by `moderate` in any. S6 did not close it, on purpose: no deterministic scope exists, because an unfiled photo has no owner and the
only candidates (the uploader's association, an `owner` column on assets) are new data, not a reading of
what is stored; guessing one would change who can read or delete a photo. In production every photo sits in
an album owned by MiTV, so nothing changes today; **it must be closed before a second association holds a
photo of its own** (an unfiled photo needs an owner: a decision and a migration of its own). (2) The PhotoCV album is owned by MiTV AND MiProd (owner decision 2026-12-25: S4 had left it with no owner row in production, so until then the any-association branch was the live one; the row and both owners were written by a logged maintenance write), so it is scoped to `moderate` in either; the any-association
branch only covers a file without that row. (3) `can_manage_members` was read by nothing: S6 reads it
(`/mon-association`).

**The order is explicit.** The readers fail CLOSED without the owner backfill: a member has no right on an
album with no owner row. The catch-up refuses to run below `user_version` 4 and logs an error that says so
(a file is never half-migrated silently); the next start retries S3, S4 then S5 in order.

**Why the role stayed one release, and how to roll back (S5 only; S5b has its own paragraph).** The new readers read memberships; the previous
version reads `users.role`. If the role were rewritten to `user` in this release, rolling back to v2.36.0
would silently demote every mitviste. So this migration only ADDS rows (the old code ignores them) and
leaves every role as it is. **Rollback to v2.36.0 after S5 (superseded: S5b retires the label and v2.36.0 is no longer supported): redeploy the previous image and nothing else**:
the file is at `user_version` 5, which the old code ignores, every former mitviste still holds the role the
old code reads, and the added memberships are inert there.

Two cases can still leave a person whose rights differ after the rollback, and both are handled by hand:
(1) **A member added on /admin/associations during S5** has a membership but no `mitviste` label (the label
can no longer be given), so the old code gives them NO rights: if they must keep working, set their role to
`mitviste` by hand before or right after the rollback (`UPDATE users SET role = 'mitviste' WHERE id_user = ?`
for each one; the list is `SELECT id_user FROM association_members m JOIN users u USING (id_user) WHERE
u.role = 'user' AND m.can_see_all = 1`, and the admin audit feed shows who was added). (2) **A member removed
on /admin/associations** loses the label in the same transaction (`removeAssociationMember`, journaled as
`role: mitviste -> user`), so the old code does not keep treating them as staff: nothing to repair.
`PUT /api/users/[id]` never newly gives `mitviste` (400, code `mitviste_not_assignable`) and refuses to
drop it to `user` (409, code `remove_membership_first`: remove the membership on /admin/associations
instead, which clears the label), so the two sources cannot diverge through the UI. Both codes have a
Paraglide sentence on the users page.

**Reads that never wait on Immich for today's data.** The photo read and the proxy's bulk deletion first ask
one query (`holdsRightOverEveryAlbum`): do the member's `see_all` (`moderate`) associations together own
EVERY album? In production MiTV owns all, so a former mitviste is answered with no Immich call, exactly as
before S5. Once a second association owns an album the scoped path runs; a bulk deletion then places the
photos in chunks of `PLACEMENT_CONCURRENCY` (8), refuses the batch when one photo cannot be placed (a thrown
lookup and a null answer are both `unknown`, logged) and stops at the first refused chunk.

**The migration** (`catchUpMitvisteMemberships`, `src/lib/db/membership-catchup-migration.ts`) runs once,
when `PRAGMA user_version` is 4, and moves the file to 5. Same shape as S3 and S4: the shared backup helper
(`migallery_pre_membership_catchup_<time>.db`, one file), then one `BEGIN IMMEDIATE` transaction that
re-reads the version under the lock, gives the MiTV membership with the role's rights to every `mitviste`
who is a member of NO association (a role change made between the S3 seed and this start was never mirrored:
caught up and logged; a membership that exists keeps its rights as the admin left them, so a right narrowed
after S3 takes effect now), and asserts that every mitviste belongs to an association. A mismatch, or a
missing MiTV, rolls everything back, version included, and the next start retries.

### S5b: the label is retired

`retireMitvisteLabel` (`src/lib/db/label-retirement-migration.ts`) runs once, when `PRAGMA user_version`
is 5, and moves the file to 6. Same shape as S3, S4 and the catch-up: the shared backup helper
(`migallery_pre_label_retirement_<time>.db`, exactly one file, the snapshot taken right before the attempt
that runs), then one `BEGIN IMMEDIATE` transaction that re-reads the version under the lock, **refuses**
(throws, nothing written, the next start retries) when a `mitviste` account is a member of NO association,
runs `UPDATE users SET role = 'user' WHERE role = 'mitviste'`, and asserts none is left. Below version 5 it
does not run and logs an error that says why (the catch-up comes first). A fresh file reaches 6 in one
start.

What went with it: the label in `roles.ts` (`USER_ROLES` is `user`, `admin`; a stored unknown value reads as
`user`), the users pages, the `mitviste_not_assignable` (400) and `remove_membership_first` (409) answers of
`PUT /api/users/[id]` (an unknown role is still refused, 400 `Invalid role`) and their two sentences, and the
label cleanup in `removeAssociationMember`. **Kept**: the label in the activity log display
(`usr_role_mitviste`), because old `update` rows say "role: mitviste -> user".

**Rollback.** To v2.37.0: redeploy the previous image and nothing else. It reads memberships, which the
migration never touches, so every former mitviste keeps every right; the file is at `user_version` 6, which
v2.37.0 ignores. **To v2.36.0: no longer supported after this release.** That version reads the role, and
every former mitviste now holds `user`, so it would silently demote all of them; the backup file is the only
way back and restoring it loses what changed since. (The SQL below is the reverse, valid while MiTV is the
only association; it is a repair, not a supported path.)

```sql
UPDATE users SET role = 'mitviste'
 WHERE role = 'user' AND id_user IN
   (SELECT id_user FROM association_members WHERE association_id = 'mitv' AND can_see_all = 1);
```

**Proof.** `tests/label-retirement.test.ts`: the backup holds the labels at version 5; every label becomes
`user`; a second run does nothing and takes no second backup; a labelled account with no membership REFUSES
with nothing written; a failure after the rewrite rolls the rewrite back with the version; below 5 it does
not run; a restart on a version-5 file retires the labels; and `scripts/access-aggregates.ts` over the same
file gives an IDENTICAL `byMembership` digest, `rights` and member count before and after (`mitvistes` goes
to 0, `staffAlbumPairsEqual` becomes `null`: the old rule has nothing left to read). `tests/membership-predicates.test.ts`
still compares every answer to the verbatim old rule, naming the former staff by their pre-migration role.

## S6: the "Mon association" page and the album filter

**Who.** A member holding `manage_members` in an association is its manager (the "association admin"). They
open `/mon-association` (a signed-out visitor goes to the login; a signed-in account that manages none gets
403, never a redirect that hides why; the platform admin, who is not a member, has `/admin/associations`
instead). The page lists the associations the account manages (a switcher when several, `?a=<id>`, an
association they do not manage falls back to the first they do) and, for the chosen one: its members with
the six rights as checkboxes, each with a plain-French sentence of what it allows; a search by name to add
an account (`?q=`, two letters at least, eight results, members excluded); and its albums, each a link: only the albums the manager can open and see listed (the one album rule), so a
manager without `see_all` does not learn the name or date of a private or hidden album; no count of the others.

**Rules**, in `src/lib/server/association-managers.ts` (the writes are `setAssociationMember` /
`removeAssociationMember` of `association-members.ts`, ONE implementation shared with the admin page, and
the journal rows are the same `association_member_set` / `association_member_removed`):

- **Grant ceiling.** Every right whose value would change (turned on OR off) must be one the manager holds
  in that association. A new member's unstated rights are upload only, cut down to what the manager holds.
  Removing a member obeys the same ceiling: a manager may remove a member only if every right that member
  holds is one the manager holds too (you cannot take away what you could not have turned off).
- **Last-manager guard.** A removal, or a change of `manage_members` to off, that would leave the
  association with no member holding it is refused (409 `last-manager`).
- **Scope.** Only the association the manager manages: a manager of A calling the route for B gets 403. An
  API key is no member (403, whatever its scope); the platform admin's tool is the admin route.
- The check and the write share one transaction, so two managers cannot race past either rule.

`POST` / `DELETE /api/associations/[id]/members` (body `{ userId, rights? }` as the admin route); typed
refusals `not-a-manager` and `ceiling` (403), `last-manager` (409) and `invalid-target` (404), each with a
Paraglide sentence on the page (the page's fallback is a generic sentence, never raw text). An unknown account,
a non-member and an unknown association all answer `invalid-target`, so a DELETE cannot be used to ask whether
an account id exists; an association the caller does not manage is refused (403) before its existence is told.

**Decisions taken in S6** (owner decision 2026-12-18, the rest was left to the implementer):

- **The nav entry** "Mon association" (`MY_ASSOCIATION_ITEM`, `navItemsFor`) shows ONLY to a member who
  actually holds `manage_members` somewhere (the layout's `managesAssociation`), not to every member (they
  would reach a 403) and not to the platform admin (he has `/admin/associations`). It sits before the
  settings in both the sidebar and the phone's bar.
- **Words**: the site speaks "tu" (since v2.36.0), so the page's sentences do. `vis_who_private` and
  `vis_rule_staff` no longer name mitvistes: they say "member of an association who sees everything".
- **The bin stays the platform admin's.** A bin cannot be scoped deterministically: a trashed photo has
  left its albums in Immich, so nothing says which association it belonged to. The page says so in words.
  A scoped bin would need the album recorded at deletion time (new data): not in S6.
- **The album list** stays ONE list by school year. The owning association's name is shown on each card,
  and a filter (chips, `?asso=<id>` in the address so a reload or a shared link keeps it) appears, **only
  when two or more associations own albums the viewer can list**: today's MiTV-only list is byte-for-byte
  what it was (no names, no chips, the payload carries no `associations`, an `?asso=` is ignored). The
  count uses LISTED albums, so an association whose albums are all hidden from the viewer makes no chip.
  `src/lib/album-associations.ts`, `tests/album-association-filter.test.ts`.

**Not covered**: the browser rendering of the page and of the chips (checked by reading the markup and the
loads, not by a screenshot) and the real production file (run `scripts/access-aggregates.ts` before and after,
below).

## The album creation wizard (S6b)

**What.** The "create an album" button on the album list opens a wizard (`AlbumWizard.svelte`, rules in
`src/lib/album-wizard.ts`, no DOM in them so a test drives every case) instead of the editor. Editing an
existing album stays in `AlbumModal`, unchanged. The wizard posts to the same one route, `POST /api/albums`.

**Steps** (the second is skipped when the creator has one association):

1. **The album**: name (required), date (today), place. (The campus-label question that sat here is retired, S7.)
2. **The associations** (S7, [co-ownership](#co-ownership-s7)): a field of chips, every association, all equal; at
   least one must be one where the creator holds `manage_albums` (the platform admin: any). Pre-selected: the first of
   those by name. Shown whenever more than one association exists (it was a single choice among the creator's own).
3. **Who can see it**: PRIVATE by default, opened to the promos at school, in every formation. The creator may
   change formations and promos, add named members, or go `authenticated` / `unlisted`. Those two need
   `publish_outside` in the chosen association: without it they stay on screen, disabled, with a sentence saying
   why; changing to an association that cannot publish puts a non-private choice back to private.
4. **The summary**: name, date, place, association, then who will see the album in plain words, then "Créer l'album".

**"Currently at school"** (`promosOnCampus`, over `getDefaultPromos` of `promo-utils.ts`, the same function the
editor and the options endpoint use): the four promos on campus at the ALBUM's date. A promo is named after the
year its class arrived and the school year flips on 15 August, so from 2026-08-15 to 2027-08-14 they are 2023,
2024, 2025 and 2026. It follows the album date and not the day the form is filled (an album about last year's gala
is opened to the class that was there); the promos follow the date until the creator edits them by hand.
**Formations**: every formation `GET /api/albums/permissions/options` knows (ICM, ISMIN, FISA, Autre and each
formation an account carries), de-duplicated ignoring case because the rule compares them lower-cased.

**Formation AND promo.** The album rule opens a private album to a viewer only when BOTH a formation grant and a
promo grant match (one alone opens nothing). So the wizard never builds half a pair: promos without formations,
or formations without promos, block the step with a sentence naming the missing half. "Only the association" is
an explicit button (no formation, no promo, no named member), and the summary then says "Personne en dehors de
l'association." Grants are only sent for a private album (as the editor only shows them there).

**The summary** reuses the wording of the visibility audit (`vis_who_authenticated`, `vis_who_unlisted`,
`vis_who_named`) and adds the team line (the owning association's members who see everything, and the platform
administrators, always see it), the formations-and-promos line and the nobody line (`wz_sum_*`).

**The creator may not open what they create.** A member holding `manage_albums` but not `see_all` in the owning
association is not part of "the team": they open the album only if the rule says so for them (named, their
formation AND promo both granted, or `authenticated`; an `unlisted` album opens with a link they do not carry).
`creatorMayOpen` computes it from the options endpoint (`viewerId`, each association's `canSeeAll`, the account's
formation and promo). When it is false the summary says so in words ("tu ne pourras pas ouvrir cet album toi-même") and
after creation the wizard stays on the list with a confirmation instead of opening a page that would answer 403.

**Server.** `POST /api/albums` stays the one creation route and validates as before (publish_outside beyond
private, 403 before Immich is asked). New, all before Immich is asked and each answering `{ error: <code> }` (the
client words the code, never the text): `grants_need_private` (400: formations, promos or named members on an
`authenticated` or `unlisted` album), `grants_half_pair` (400 on CREATION only: a formation without a promo, or the reverse; a legacy
`promo YYYY` tag counts as a promo), and an optional `associationId` (`resolveNewAlbumOwner` in `memberships.ts`).
With no association named the owner is chosen as before (the creator's first association that qualifies). With one,
it must be among `associationsForNewAlbum` (a member: where they hold `manage_albums`; the admin: any; a key: MiTV),
and beyond private it must also grant `publish_outside`: `owner_not_offered` / `owner_cannot_publish` /
`owner_no_right` (403; the same `owner_not_offered` for an unknown id so a member cannot tell which ids exist);
`owner_unknown` (400) only for the platform admin, who may name any; `owner_invalid` (400) for a non-string. **The edit
route (`PATCH /api/albums/[id]`) does NOT hold the grants rules**: the editor sends the stored lists whatever the
visibility, so it is unchanged. No default is computed server-side: the promos and formations are chosen by the client
and sent explicitly, so there is nothing to keep in step; the visibility default stays `private`.

**The options endpoint lists every account** (name, formation, promo) to any holder of `manage_albums`, and the
associations the caller may create in. That is how the wizard and the editor offer named grants ("add a member") and it
was already so before the wizard; it is a disclosure of the roster to every album manager, kept because a named grant
needs the person picked from it. It is not a search that the server could narrow without breaking the pickers.

**Shared parts.** (`UserSearch.svelte` was replaced by `PersonPicker.svelte`, see [admin-ui](admin-ui.md).) `UserSearch.svelte` (a WAI-ARIA combobox: input `combobox`, `listbox` of options, arrows and
Enter, no portal because a dialog's top layer would hide it) and `PromoSelector.svelte` serve both the wizard and
`AlbumModal`, which is now edit-only (`albumId` required; its create branch, defaults and messages are deleted).

**Accessibility.** Each step has a heading that takes focus when the step changes and when the dialog opens; the stepper
is an ordered list with `aria-current`, and on a phone the names of the other steps are visually hidden, not removed.

**Proof.** `tests/album-wizard.test.ts` (28 tests): the defaults (private, promos on campus, every formation, the
15 August flip), the gating of the two visibilities, the blocked half pair, the summary of each case, creator-cannot-open
(logic and summary), the wording of a refusal by code, the posted body, and the route with and without a named
association (owner, 403, 400, codes, ZERO Immich calls on every refusal, the options per association including
`canSeeAll`, and the options route refusing a member who manages albums nowhere). Mutations checked, each failing a
named test: all visibilities enabled, half-pair check off (client and route), grants-on-non-private check off, publish
check off on the route, the named association not checked against the offered list, unknown ids told apart, promos no
longer following the date, `creatorMayOpen` always true, `canSeeAll` always true, a refusal worded from anything but
its code. **What the tests do NOT cover**: the Svelte components are not rendered by any test (no browser): layout at
393 px and on desktop, focus order, the combobox with a screen reader, the toast and the navigation after creation were
checked by type-check and lint only.

## The equality proof and the production check

`tests/membership-predicates.test.ts` is the gate. A file shaped like production (2 admins, 6 mitvistes
holding MiTV memberships, 1 late mitviste without a membership, members with a formation and a promo, user
grants, private, authenticated and unlisted albums, a hidden album) is put back to pre-S5 and started. The
oracle is a VERBATIM copy of the old rule (`decide` and the listing of commit 9c12e220, reading the role,
kept in the test file); S1's report and every S2 per-member answer (verdict, rule, listed, opened by named
URL) are compared deep-equal, and a second test shows the proof can fail (remove a membership, the answers
differ). Mutations proven: dropping the catch-up, ignoring a flag column, ignoring the owner join, ignoring
the visibility condition of creation, an unscoped asset read, an unscoped deletion, a no-op ownership
assertion, and the 404 for an unknown album each fail a named test. NOT covered: the real production file
(the script below), and the client controls are pinned through `rightsOf` / `albumRightsOf`, not rendered.

**The production check** is `scripts/access-aggregates.ts`, read only, no personal data (counts and SHA-256
digests of opaque pairs). The container carries neither the script nor the app's sources, and since
2026-12-19 the script imports the pure half of the album rule (`src/lib/album-rule.ts`) instead of copying it,
so it is BUNDLED first into one file, copied in, run on the live file read-only, and removed (names come from
the private operations notes, not this page):

```sh
bun build scripts/access-aggregates.ts --target=bun --outfile=access-aggregates.js
docker cp access-aggregates.js <app-container>:/tmp/access-aggregates.js
docker exec -e DATABASE_PATH=<db-path-in-container> <app-container> bun /tmp/access-aggregates.js > before.json
docker exec <app-container> rm /tmp/access-aggregates.js
```

`everyViewer` is the digest that covers EVERYBODY: every account against every album, through `grantRule`, as
a signed-in viewer holding no link (`perRule` says how many pairs each rule opens). `byMembership` covers the
staff only. A release that must not change who sees what keeps `everyViewer.digest` identical, unless an
account's promo, formation or campus was refreshed by a sign-in between the two runs, or an album was created:
take them right before and right after, with imports paused. `tests/campus-migration.test.ts` proves the digest
is `explainAlbumAccess`, pair by pair, on a fixture reaching every rule.

(the file is opened `readonly`, so it cannot disturb the running server). After the deploy run it the same way
from the new image. Before: `mitvistesWithoutMembership` 0 and `staffAlbumPairsEqual` true (the memberships say
what the role says; otherwise the migration catches those accounts up and the digest moves for exactly them).
After S5: `userVersion` 5, `mitvistes` unchanged (the role is untouched), and `byMembership` UNCHANGED from
before (same pairs, same digest), `staffAlbumPairsEqual` true. After S5b: `userVersion` 6, `mitvistes` 0,
`legacyLabelRetired` true, `staffAlbumPairsEqual` null, and `byMembership`, `rights` and `members` IDENTICAL to
the run taken just before the deploy of S5b.

## S6c: a photo in no album has an owning association

**The decision** (owner, 2026-12-18, decision 7): a photo that sits in no album belongs to the association of
the person who uploaded it, captured AT UPLOAD TIME; the photos that existed before it go to MiTV.

**The ONE rule: no row means MiTV.** `asset_owners(asset_id, association_id, created_at)` (`schema.sql`,
`CREATE TABLE IF NOT EXISTS`, no `user_version` step: nothing is migrated, so there is no backup and no
assertion to take) holds a row for every photo uploaded through MiGallery since this release. Every earlier
photo has no row and reads as MiTV, so **no backfill of Immich's assets exists or is needed**
(`unfiledOwnerOf`, `src/lib/server/asset-owners.ts`). There is deliberately no foreign key to
`associations`: a cascade would turn a removed association's photos into "no row = MiTV"; a row naming an
association that is gone is owned by nobody, so only the platform admin reaches it (fail closed).

**Where it is written.** `finishImmichUpload` (the proxy's one place every upload ends, simple and chunked),
next to the `import` audit row, `INSERT OR IGNORE`: once per asset, and never for a `duplicate` answer (it names
an asset that already existed and may be anyone's). **It is written BEFORE the client is answered** (Immich's
answer is a few hundred bytes of JSON, read in full first), so there is no window where a fresh photo reads as
MiTV. A failed parse or write never fails the upload, and is logged at error: the photo EXISTS in Immich, and an
error answer would make the client retry, which Immich answers as a duplicate that is nobody's to own; the cost
is that this one photo reads as MiTV, which the log line says. The uploader is decided from the request's OWN
authentication: a key has no member behind it (MiTV, even if a session cookie rides along); a session credits the
account that SIGNED IN (`getRealUser`), so an admin impersonating a member uploads as the admin (MiTV), as the
audit row's actor does. Association chosen by
`owningAssociationForUpload`: when the page uploads into an album it sends `x-album-id` (a hint, the client
cannot lie its way into an association: the album must be owned by an association where the uploader holds
`upload`); otherwise the first association where they hold `upload`, by the order of
`owningAssociationForNewAlbum` (oldest membership, then id); a member holding `upload` nowhere gets their first
membership; a platform admin or a caller in no association gets MiTV.

**Deleting an association.** Nothing in the app, the API or the admin pages deletes an association today (no
`DELETE`, no button), so the case only arises by a manual database operation. If one is ever removed, its
`asset_owners` rows are NOT cascaded (on purpose): those photos belong to nobody, only the platform admin reaches
them, and the fast path below is lost for every member while such rows exist (a warning names the association id
once per process). Whoever builds association deletion must refuse it while the association owns albums or
photos, or move them first.

**What it scopes.** Only the two any-association fallbacks of S6:

- **Read** (`requireAssetRead`): a photo no known local album holds is read with `see_all` ONLY in its owning
  association (`mayActOnUnfiledAsset`).
- **Delete** (`placePhoto`, the proxy's `DELETE assets`): such a photo is deleted with `moderate` ONLY in its
  owning association. A bulk of mixed photos is judged photo by photo; one photo outside the member's right
  refuses the batch, as for filed photos.
- Unchanged: the platform admin; the uploader deleting their own upload; the face-match read in Mes photos;
  share links; API keys.

**The fast path survives.** `holdsRightOverEveryPhoto` = the right is held over every album
(`holdsRightOverEveryAlbum`) AND in every association that can own an unfiled photo (MiTV and each association
named in `asset_owners`). Today (one association, MiTV owns everything) it answers true exactly as before, so
neither a photo read nor a bulk deletion asks Immich anything. It turns false the moment a photo is recorded for
an association the member lacks the right in (including one that no longer exists). The owners are found by a
skip scan of `idx_asset_owners_association` (one index seek per DISTINCT association), so a read never scans the
growing table. A member who covers every album and loses the fast path only because of an owner row gets ONE
warning per cause per process (the association id and whether it still exists; a set, not a timer), and so does
the first sight of albums without an owner (a count).

**The Immich-null decision: fail CLOSED.** When Immich did not name the albums of a photo (down, an error, not
a list), the read now answers `503` for a `see_all` member too, logged at error (it used to let them in on a
warning). Why this changes no answer for today's data: a member who sees all in every owning association never
reaches that branch, the fast path has already answered; and in a one-association file every `see_all` member
is exactly that member. The branch only matters once a second association owns an album or a photo, which is
the case the rule exists for: there, "Immich did not say" could be a photo filed in another association's
album, and a guess would be a leak. `503` is "not known", never a refusal (the same answer as a member
without `see_all`). The delete side was already fail closed (`unknown` placement refuses).

**Gate.** No access answer changes for today's data: `tests/asset-read-access.test.ts` (the one-association
file answers every read as before, with and without MiTV rows in `asset_owners`, and without one Immich call),
`tests/immich-proxy-handler.test.ts` (300-photo deletion still makes no lookup; the fast path is lost only for
an owner the member lacks), and the S1 report and S2 answers of `tests/membership-predicates.test.ts` (album
level, deep-equal before and after, unchanged: they never read the table). `scripts/access-aggregates.ts` now
prints `assetOwners` (`present`, `rows`, `outsideMitv`: counts only; a file from before this release reports
`present: false`, the same answer as no row). Run it before and after the deploy.

**Not covered.** The bin (a trashed photo has no album and no recorded owner; still the platform admin's, S6);
a photo uploaded by another route than the proxy (none exists; Immich's own clients write no row, so they read
as MiTV); an album's photos moved to another owner do not change a photo's `asset_owners` row (it only
answers while the photo is unfiled); no screen shows a photo's owning association.

## Campus (C1)

> **Superseded in part, 2026-12-22 ([S7](#co-ownership-s7)): the album campus LABEL described below (decision 3, the
> version-7 labelling, "The list" chips and card caption, the wizard's label question) is retired and its table is
> dropped at `user_version` 10.** The campus claim, the campus GRANT and the rule are unchanged and current.

**Decisions** (owner, 2026-12-19, on top of the 2026-12-06 decision "visibility by campus AND formation, like
Canari's spaces, campus + cursus from MiConnect"):

1. **The campus of a person comes from MiConnect, at every sign-in** (`users.campus`, refreshed like `promo` and
   `formation`, NULL when absent). It is NEVER guessed: a person without one gets nothing through a campus rule
   and keeps every other access.
2. **A campus grant is ADDITIONAL**: `album_permissions` kind `campus` opens an album to everyone of that campus,
   OR'ed with the existing rules (formation AND promo, named users, `authenticated`). Explicit choice in the
   wizard and the editor, never set by a migration.
3. **Albums carry a campus LABEL** (`album_campuses(album_id, campus)`: an album may carry both): metadata shown
   on the cards, usable as a filter, set in the wizard (default: the owning association's campus) and the editor.
   **The label NEVER grants access.**
4. **Existing albums are labelled by `user_version` 7** from their formation grants (below).
5. **THE GATE: no access answer changes.** Labels grant nothing and the migration creates no campus grant.

**Canonical ids**: `saint-etienne` and `gardanne` (`CAMPUSES`, `src/lib/campus.ts`). They are MiConnect's own
values: its `profile` scope emits `campus` (with `cursus`, a list of `{formation, promo}`, and `posts`), and its
own consumer (Canari's `miconnect-profile.ts`, `CAMPUSES`) accepts exactly these two and drops any other value.
Found in Canari's `identity-sources.md` ("What the applications receive from MiConnect") and
`apps/core-service/src/users/miconnect-profile.ts`; the claim mapping is `miconnect-claim-profile` in the
authentik blueprints, emitted on every provider. The normaliser (`normaliseCampus`) is tolerant of case,
accents and `st`/`saint` so an association `city` ("Saint-Etienne") reads too, and returns null for anything
else. Display names are Paraglide (`campus_saint_etienne`, `campus_gardanne`).

**The claim.** `/authorize` already asks for the `profile` scope, so no scope was added. `handleUserInDatabase`
reads `campus` from the userinfo then from the id token claims (`campusFromClaim`, `src/lib/server/campus-claim.ts`),
and writes it on EVERY sign-in, nulls included (`campus` is in `SSO_OWNED_FIELDS`): a campus MiConnect removed does
not linger. An unknown value is logged and stored as NULL. **The Canari handoff does not carry it**: the handoff
token holds `sub`, `jti`, `dest`, `iat`, `exp` only, and a handoff never refreshes claims (F1), so a person who
only ever signs in through Canari has the campus of their last MiConnect sign-in here, and none if there was
never one. The session user (`SessionUser.campus`) and the layout's page user carry it so the album list asks the
rule with it.

**The rule.** `explainAlbumAccess` gained one rule between `formation_and_promo` and `authenticated`:
`campus_grant`, the viewer's campus equal to a `campus` grant of the album. A viewer with no campus (NULL, absent,
unknown) never matches. The label table is never read by the rule.

**Who may open an album to a campus: the right to publish beyond the association (`publish_outside`).** Reason:
a campus is wider than the promos the wizard opens by default (a promo grant stays inside the school's classes, a
campus is every account of a site, staff and alumni-era accounts included), and it is exactly the kind of widening
that `authenticated` and `unlisted` already ask that right for. So `POST /api/albums` refuses a campus grant
without it (403 `campus_needs_publish`, before Immich; the creation owner is picked among the associations where
the creator holds it), `PATCH` refuses ADDING one without it (removing one, or saving the stored list back as the
editor does, asks nothing more), a key with `write` and the platform admin pass, and a campus grant only goes on a
PRIVATE album (`grants_need_private`, as the other grants). The label asks nothing beyond `manage_albums`. Unknown
campus: 400 `campus_invalid`; an empty label: 400 `campus_label_required`. A label is mandatory (an album always
carries at least one): absent on creation it is the owning association's campus (its `city`), else Saint-Etienne.

**The label migration** (`labelAlbumCampuses`, `src/lib/db/campus-migration.ts`, `user_version` 6 -> 7). Same shape
as S3 to S5b: the shared backup (`migallery_pre_campus_labels_<time>.db`, exactly one file), then one
`BEGIN IMMEDIATE` transaction that re-reads the version, inserts the labels and ASSERTS that every album has one,
that none names an unknown campus, and that `album_permissions` did not change by a single row (so no campus
grant exists that was not there); a mismatch rolls everything back, version included, and the next start retries.
A file below 6 does not run. The mapping, from the album's `formation` grants (case and spaces ignored):

| formation grants                                     | label                                      |
| ---------------------------------------------------- | ------------------------------------------ |
| ICM and/or FISA                                      | Saint-Etienne                              |
| ISMIN                                                | Gardanne                                   |
| ICM or FISA and ISMIN                                | both                                       |
| none (open to all the signed in, or to named people) | Saint-Etienne                              |
| any other value (Master, Autre, ...)                 | Saint-Etienne, counted and logged by value |

The result (and the log line) carries the albums per campus, the albums with both, the albums with no formation
grant and `unknownFormations` (value -> albums). **Which formation values production holds is read BEFORE the deploy**
by `scripts/access-aggregates.ts` (`campus.formationGrantValues`, counts per value, no person).

**The list.** `/albums` shows the campus label on a card, and a chip row (`?campus=<id>`, combined with the
association filter, which keeps the other filter in its links), only when the albums LISTED to the viewer span two
or more campuses (an unknown value in the address is logged and ignored). The wizard asks the label on step 1
(chips, default from the association, at least one) and the opening on step 3 inside the private panel, disabled
with its reason when the creator lacks `publish_outside` there; the summary says "Campus : ..." among the facts and
"Tous les membres du campus de ..." among who sees it. The editor (`AlbumModal`) has both lists and disables the
opening chips the editor cannot add (`mayOpenToCampus` from `GET /api/albums/[id]/info`, which now also returns
`campuses` and `campusAccess`). The admin visibility audit counts campus grants (`namedCampuses`) and says "Et tous
les membres des campus autorises" for such an album; the view-as report reads the member's campus.

**The production check**: `scripts/access-aggregates.ts` gained `campus` (counts only): `albumsPerLabel`,
`albumsWithBothLabels`, `albumsWithoutLabel` (0 once labelled), `usersWithCampus` per campus, `usersWithoutCampus`,
`campusGrants` (0 until a person opens an album to a campus) and `formationGrantValues`. Run it before and after as
for S5b (above): `userVersion` 6 -> 7, and `byMembership`, `rights` and `members` IDENTICAL, `campusGrants` 0 and
unchanged.

**Proof.** `tests/campus.test.ts` (normaliser, claim read, refreshed, NULL when absent or unknown, the mapping of
each case), `tests/campus-access.test.ts` (grant opens that campus only, no campus opens nothing, the label never
grants, OR-ed with the other rules, creation and edit gating, codes, zero Immich calls on refusals),
`tests/campus-migration.test.ts` (every mapping case, backup, idempotent, rollback on a failure and on a failed
assertion, below 6, restart, the S1/S2 before and after deep-equal with every grant row, the counts script),
`tests/album-wizard-campus.test.ts` and `tests/album-campus-list.test.ts` (chips only with two or more
campuses). Mutations checked, each failing a named test: the grant not compared to the viewer's campus, the rule
reading the label table, ISMIN no longer mapped, the sign-in not refreshing `campus`, the edit gating off, the
creation gating off, the chips threshold lowered. **Not covered**: the Svelte components (wizard, editor, list)
are not rendered by any test, only type-checked and linted; the real production file (the script above).

**Rollback.** To v2.40.0: redeploy the previous image; it ignores the `campus` column, the label table and any
`campus` grant (it never reads that kind, so an album opened to a campus by this release would be closed again
there), and `user_version` 7 is ignored by it. Nothing a v2.40.0 server reads was changed.

**Post-deploy check (campus grants depend on it).** After the first sign-ins following the deploy, run
`scripts/access-aggregates.ts` again: `campus.usersWithCampus` must be above 0 (summed over both campuses). If it stays
at 0 while people have signed in, MiConnect does not emit the `campus` claim to this application, and every campus grant
opens nothing (labels still work, they never depended on it): check the `profile` scope mapping of the MiGallery
provider before anyone opens an album to a campus.

**Cost and atomicity.** The album rule reads ALL the grant rows of an album in ONE query (`kind != 'tag'`) and evaluates
user, formation AND promo, and campus from them, so adding the campus rule did not add a query per album to the
listing (it removed two: it was three per kind before); `tests/campus-writes.test.ts` counts them. `PATCH
/api/albums/[id]` writes the album row, tags, named users, formations, promos, the campus label and the campus grants in
ONE transaction (the route makes no Immich call); the share links join the same transaction (`inTransaction` is re-entrant: a helper
that opens its own transaction and is called inside another joins it), so a visibility change and its link
revocation or creation commit together or not at all. `PATCH` refuses ADDING a campus grant to an album that is or becomes non-private (400
`grants_need_private`, as creation); re-saving the stored list and removing stay accepted. `scripts/own-albums.cjs`
(`labelEveryAlbum`, called by `init-db.cjs` and `migrate-export-db.cjs`) labels the albums those scripts insert with the
city campus of EACH owning association (the union: with several owners none is privileged and the label is metadata),
else Saint-Etienne, only on a file already at `user_version` 7 or above (below it the migration
labels from the formations), and throws if one is left unlabelled.

**Formation matching is exactly v2.40.0's.** The stored formation is lower-cased ASCII-only (`asciiLower`, SQLite `lower()` semantics) before it is compared with the viewer's lower-cased formation; a stored accented capital ("École") does not match "école", as before. The non-private test of `PATCH` uses `effectiveVisibility`, the access rule's own reading of the stored value.

## Co-ownership (S7)

**The decisions** (owner, 2026-12-22):

1. **An album may belong to several associations** (MiTV and MiProd, say). `album_owners` always allowed it and
   `mayActOnAlbum` already ORs the owners; S7 builds the ways to change them.
2. **ALL OWNERS ARE EQUAL.** A member holding `manage_albums` in ANY owning association may add another
   association as co-owner and remove an owning association (their own included). MiTV can add MiProd, and MiProd
   can then remove MiTV. No owner is "the main one": there is no creator column and no order that matters.
3. **An album ALWAYS keeps at least one owner.** Removing the last one is refused with the typed `owner_last` (409),
   in the transaction, against the rows as they stand after the change, so two owners removing each other at the same
   moment cannot leave it ownerless. The platform admin is held to it too (`album_owners` rows without an owner would
   make the album the admin's alone, which is a state, not a feature).
4. **Every add and remove writes a journal row**, in the style of the member changes: `album_owner_added` /
   `album_owner_removed`, target the album, details `{ associationId, name }`, one row per association, written after
   the commit; a change that did nothing (adding an owner, removing a non-owner) writes nothing. The creation row
   (`create album`) lists the `owners`.
5. **Each association sees the albums it owns on "Mon association"**: the page already joined `album_owners`, so a
   co-owned album is listed under each owner (still only albums the manager may open and see listed), and under none
   once it is removed.
6. **Where owners are chosen**: the **"Associations" field** replaces the campus-label question, in the creation
   wizard (step 2, shown whenever more than one association exists) and in the editor of an existing album
   (`AssociationPicker.svelte`, rules in `src/lib/album-owner-field.ts`).
7. **Which associations a creator may name: ANY existing one** (decision taken here, the owner left it open and
   recommended this, equal ownership being the point). What the creator needs is a hand of their own on what they make,
   so at least ONE named association must be one where they hold `manage_albums` (else `owner_not_offered`, 403, before
   Immich); the platform admin and a key name any. Beyond private (`authenticated`, `unlisted`, a campus opening) one of
   THOSE associations must also grant `publish_outside` (`owner_cannot_publish`). The default is the creator's first
   association holding `manage_albums` (and `publish_outside` when born beyond private), as before. An unknown id is
   `owner_not_offered` for a member (no probing of ids) and `owner_unknown` (400) for the admin. A key may name any set
   that contains MiTV, which is the only association it owns an album in today.
8. **The campus LABEL is retired** (below), and **the association filter is the one chip row**.

**The change is a DELTA, not a list.** `PATCH /api/albums/[id]` takes `ownersAdd` and `ownersRemove` (ids), never "the
new list": an editor opened a minute ago cannot put back an owner someone removed since, and the last-owner guard
reads the live rows. Both are applied FIRST in the edit's transaction, so a refusal (`owner_last` 409, `owner_unknown`
400, `owner_invalid` 400 for a non-list or the same id on both sides) writes nothing, the rest of the edit included.
Adding an association needs no right in THAT association: it is the adder's association that acts. The route's own
check is the album's `manage_albums` (any owner, a key with `write`, the platform admin), computed BEFORE the change:
a member who also removes their own association keeps nothing afterwards but did nothing illegal.
Code: `src/lib/server/album-owners.ts` (`changeAlbumOwners`, `AlbumOwnerError`), `GET /api/albums/[id]/info` returns
`owners` and `associations` (every association) for the editor.

**Review fixes** (2026-12-22): (a) publishing needs both rights in one association (table below); the share-link route
and the campus opening ask it too. (b) ~~A key editing owners must leave MiTV an owner (`owner_key_needs_mitv`, 403)~~ - lifted
2026-12-25 at the owner's request: a key with `write` may remove MiTV while another owner remains (an ISMIN album
belongs to MiProd alone, its audience is ISMIN); the last-owner guard (`owner_last`, 409) is the only floor, for a key as
for anyone. Creation is unchanged (a key's new album starts owned by MiTV). A key limited to some albums never reaches the route (`requireScope` refuses a scoped key on a
route that does not apply its scope), pinned by a test. (c) The legacy `associationId` goes through the list's parser: a
blank or non-string id is a 400 `owner_invalid`. (d) The journal rows are written INSIDE the edit's transaction (same
connection; the transaction is re-entrant), so they commit with the change and a failure of the edit takes them back. `logEvent` swallows its own insert errors (it logs them and returns false), so a failed audit INSERT is logged, not rolled back: the change stands. (e) When the label
table is back at version 10 (an older image ran), the retirement logs at ERROR and takes its backup under another prefix
(`migallery_pre_campus_label_return_`), so the original full-label snapshot is never rotated away. (f) Two owners removing
each other are serialised by construction (one process, one SQLite connection, synchronous handlers, `BEGIN IMMEDIATE`);
the test checks the order, not an interleaving that cannot happen.

**The rights interplay** (each rule is `mayActOnAlbum`: ANY owning association whose member holds the right):

| Question                                                              | Answer with several owners                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manage_albums` (edit, delete, owners)                                | a member holding it in any owner                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `upload`                                                              | likewise, per owner                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `publish_outside` (`mayChangeVisibility`, share link, campus opening) | the member must hold `publish_outside` AND `manage_albums` in the SAME owning association (`mayPublishOnAlbum`), the rule creation already applies. Without that, a member managing albums in A and publishing only in B could add B, then publish, with neither association having granted both (the two-request bypass, closed and tested). MiProd's member who holds both there may publish an album MiTV's member could not, once MiProd owns it |
| `moderate` (delete photos)                                            | scoped to the owners, per photo, as S5 already did: gained and lost with the association                                                                                                                                                                                                                                                                                                                                                             |
| `see_all` (open a private or hidden album)                            | an owner's `see_all` members open it. A REMOVED association's members lose it on that album at once, and every other right: `albumRightsOf` is empty, the album rule for them is the ordinary one (named, formation AND promo, campus, `authenticated`)                                                                                                                                                                                              |
| the share link                                                        | created on `publish_outside` of any owner; it belongs to the album, not to an owner, so removing an association does NOT revoke it                                                                                                                                                                                                                                                                                                                   |
| visibility when a co-owner is removed from a PUBLIC album             | unchanged: owners are about who ACTS, never about who SEES. A public album stays public, an unlisted one keeps its link. Whoever wants it closed does so with `publish_outside`-free "private" in the same editor                                                                                                                                                                                                                                    |
| `asset_owners` (photos in no album)                                   | untouched: a photo's owner is its uploader's association (S6c), not an album's                                                                                                                                                                                                                                                                                                                                                                       |

**Two consequences to know** (not defects, decisions of "all equal"): (a) adding MiProd gives MiProd's members the
power over this album that they hold in MiProd (`moderate`, `publish_outside`), including publishing it beyond both
associations: the adder chose that when naming it; (b) an association can remove ITSELF and the others can remove it:
there is no veto and no approval step, because the owner chose equality over a hierarchy.

**The campus label is retired** (owner, 2026-12-22: it was decorative, and it sat so close to "open the album to a
campus" that it read as a right). `schema.sql` no longer creates `album_campuses`; the wizard's and the editor's campus
chips, the `campuses` field of `POST` and `PATCH`, `readAlbumCampuses` / `replaceAlbumCampuses` /
`campusesByAlbum`, the card caption, the `?campus=` filter, `album-campus-filter.ts`, the audit row's `campuses`
field, `labelEveryAlbum` of the import scripts and the counts script's label figures are deleted. A body still
carrying `campuses` is accepted and ignored (an old client breaks nothing). **Kept**: the campus GRANT
(`album_permissions` kind `campus`, "open the album to a whole campus": a real access rule, still needing
`publish_outside`), the campus claim from MiConnect (`users.campus`), the campus of an association (`associations.city`,
shown on the admin page, opening nothing), `normaliseCampus` and the Paraglide campus names.

**Every consumer of the label, enumerated before it went** (the grep is `album_campuses|replaceAlbumCampuses|
readAlbumCampuses|campusesByAlbum|defaultCampusForAssociation|campusesOwning|parseCampusFilter|labelEveryAlbum|
campus_label`): the API (`POST /api/albums`, `PATCH /api/albums/[id]`, `GET /api/albums/[id]/info`, the options
endpoint), the albums page (`+page.server.ts`, `+page.svelte`), the wizard (`album-wizard.ts`, `AlbumWizard.svelte`),
the editor (`AlbumModal.svelte`), the audit row (`audit-changes.ts`), the import scripts (`own-albums.cjs`,
`init-db.cjs`, `migrate-export-db.cjs`), the counts script, the `campus.ts` formation mapping (deleted), the Paraglide
sentences, and the docs ([albums-and-permissions](albums-and-permissions.md), [data-model](data-model.md)). **Not**
the admin visibility audit and its text: they only ever read the campus GRANT (`namedCampuses`). The album access rule
never read the label (a test of C1 proved it, and still passes with the table gone).

**The migration** (`retireCampusLabels`, `src/lib/db/campus-label-retirement-migration.ts`, `user_version` 9 -> 10).
Same shape as S3 to S5b: the shared backup helper (`migallery_pre_campus_label_retirement_<time>.db`, exactly one
file, taken right before the attempt that runs), then ONE `BEGIN IMMEDIATE` transaction that re-reads the version under
the lock, drops `idx_album_campuses_campus` and `album_campuses`, and ASSERTS that nothing of the label is left and that
`album_permissions` (campus grants included), `album_owners` and `albums` did not change by a single row; a mismatch
rolls everything back, version included, and the next start retries. Gated on the table being PRESENT as well as on the
version, so an older image redeployed after a rollback (which re-creates the table at version 10) is cleaned again.
Idempotent (no table at 10: no backup). It does not run below 9. The old version-7 step (`labelAlbumCampuses`) is now a
BARE version bump (a file at 6 moves to 7, nothing written): labelling a table that is dropped three steps later
would be work for nothing, and a fresh file has no table to label. The proof is `tests/campus-label-retirement.test.ts`
(backup holds the labels at version 9, table and index dropped, every grant row identical with a real campus grant,
idempotent, rolled back on a failed version write and on a failed assertion, version 8 refused, the real start path,
S1 report and every S2 answer deep-equal, the counts script's `everyViewer` digest identical).

**Rollback.** To v2.41.x (the C1 release): redeploy the previous image. It reads `album_campuses` in the list and the
editor, finds no table, and fails those reads: **restore the pre-migration snapshot** (or re-create the empty table
with the DDL of the old `schema.sql`; the old code re-creates it itself at its next start through `CREATE TABLE IF NOT
EXISTS`, which is why the migration also tolerates it coming back). Co-owner rows are ordinary `album_owners` rows that
the old code reads as it always did.

**The list.** `/albums` keeps ONE chip row, the association filter (`?asso=<id>`, same `.assoc-chip` style the campus
chips had), only when two or more associations own albums the viewer can list; a co-owned album answers to each of its
owners and names them all on its card. `?campus=` is inert.

**Proof.** `tests/album-co-ownership.test.ts` (all owners equal in both directions, non-owners and owner members without
`manage_albums` refused, the last owner on the route and in the module, a whole-set removal refused and a whole-set swap
accepted, stale removals, unknown and invalid bodies with nothing written, no-op changes logging nothing, the journal
rows, `publish_outside` / `moderate` / `see_all` following the owners and the removed association losing them, a public
album staying public, the share link surviving, "Mon association" listing under each owner, the editor's info and the
field's rules), `tests/album-wizard.test.ts` (the wizard's field, ORed rights, the route with several named
associations: any association beside one of the creator's, a stranger-only set refused, no probing, publish rule, the
admin, the options' `allAssociations`), `tests/album-association-filter.test.ts` (one chip row, a co-owned album under
each chip), `tests/campus-label-retirement.test.ts`. Mutations checked, each failing named tests: the last-owner guard switched off (four tests); the table not dropped
(six); the "creator holds a hand on one named association" check switched off (two); the `publish_outside` anchor
falling back to any named association (two).
**Not covered**: the Svelte components (the field, the wizard step, the editor) are not rendered by any test, only
type-checked and linted: layout at 393 px and on desktop, focus order and the screen-reader reading of the pressed chips
were not seen.

## One visibility question (owner decisions of 2026-12-23)

"On va tout remettre à plat." The album's access was a visibility, a formation x promo cross product, named people
and a campus, spread over two screens. The decisions:

1. **ONE question, "Qui peut voir cet album ?", in the wizard AND the editor, three answers**: "Tous les connectés"
   (`authenticated`), "Toute personne ayant le lien" (`unlisted`, the share link as before), "Une sélection"
   (`private` plus rows).
2. **A selection is one screen of rows; each row opens on its own** (OR between rows): a campus (Saint-Etienne,
   Gardanne), a formation, a promo, a formation + promo pair, a named person. A pair is an AND (the ISMIN of promo
   2027); a formation alone opens the whole formation, a promo alone the whole promo. The owning associations'
   members with `see_all` and the platform admin always see the album. An empty selection is private.
3. **A new album starts on an empty selection** (private), and the wizard states it in its summary before the
   creation ("Personne en dehors de l'association"). It no longer opens to the promos on campus by default.
4. **"Affiché dans la galerie" (`albums.visible`) stays independent of access** and is labelled so in both screens.
5. **Existing albums keep EXACTLY their access** (the owner declined to reopen them). The old rule read a formation row
   AND a promo row independently, a cross product: formations {ICM, ISMIN} x promos {2026, 2027} became four `pair`
   rows. An album with formation rows but NO promo row (or the reverse) opened to nobody through that rule: its rows
   are dropped, never widened into a whole formation.
6. **Who may set what is unchanged**: a campus row (wider than the association) and the two wider answers need
   `publish_outside` (`mayPublishOnAlbum`, S7), checked on the rows ADDED, so re-saving never fails.

**The model**: `album_permissions` kinds `user`, `campus`, `formation_all` (whole), `promo_all` (whole) and the new
`pair` (`FORMATION|PROMO`, split on the last bar). No new column or table: a kind per row type is the simplest
that expresses the rows. `grantRule` is the ONE rule reading them and names the rule of each row kind:
`user_grant`, `formation_and_promo` (a pair, the name the cross product already had, so `perRule` of the
production check does not move), `formation_grant` (a `formation_all` row), `promo_grant` (a `promo_all` row), `campus_grant`. **A kind never
changes meaning** (the review of this slice): the whole-group rows are NEW kinds, and the legacy `formation` and
`promo` kinds are still read as the old cross product, so a file the migration has not converted is served exactly as
before. The creation wizard asks the same
rule whether its creator will be able to open what they make (`creatorMayOpen`).

**The migration** (`convertToSelectionRows`, `src/lib/db/selection-rows-migration.ts`, `user_version` 10 -> 11):
a `VACUUM INTO` backup first (`migallery_pre_selection_rows_*`, one file kept), then ONE `BEGIN IMMEDIATE`
transaction that writes the pair rows, deletes the formation and promo rows and ASSERTS, before committing, that for
every account and for a grid of (formation, promo, campus) over every value a grant names, against every album that
holds a grant, `grantRule` on the old rows (the legacy kinds as the old AND, proven equal to the rule of before this slice by a test against an independent copy of it) answers exactly as `grantRule` on the new rows. Any
difference throws, names the albums at ERROR and rolls everything back, version included; the server starts anyway
(never downtime) and, because the rule still reads the legacy rows as the old AND, serves exactly what it served
before; the next start tries again. The probe is one viewer per DISTINCT (formation, promo, campus) triple (user rows are
untouched and asserted equal apart): measured on 750 albums x 6000 accounts, backup included, 2.3 s (28 s when asked per
account). It runs while the file is below 11 AND whenever a legacy `formation` or `promo` row is found at 11 (same
conversion, the "before" being `grantRule` on the old rows at any version; the version is re-read right before the
backup, so a snapshot taken after another process migrated, like every re-run, goes under its own prefix `migallery_pre_legacy_rows_` and the pre-v11 one is never replaced; one window remains, two processes both re-reading version 10 before either commits, which `VACUUM INTO` cannot close because it cannot run inside the write lock: it is logged at ERROR, and production runs one process). A promo that is not the text of a year matched nobody before and is dropped, not turned
into a pair. Idempotent.

**Rollback, truthfully.** Redeploying a v10 image over a v11 file: the old image does not read `pair`, `formation_all`
or `promo_all`, so those albums close for everyone but their owners (never wider). If an old editor then writes
`formation` + `promo` rows (an AND under v10), the next start of this release converts them to pairs (same assertion),
and until then reads them as that AND. Restore the backup to go back exactly.

**Legacy API writes on an edit** (an old editor tab, an API key tool): `GET .../info` sends `formations` and `promos`
only when the stored pairs are exactly a cross product (else `[]`/`[]`). A `PATCH` with those fields equal to that
view (formations compared as the rule matches them, trimmed and ASCII-lowered, so an echo never rewrites a stored value into
one that matches more people) changes nothing. Over a cross product a different write stores the old meaning (formations x
promos; a half pair stores no pair, because it opened nobody). Over pairs the fields cannot describe, an all-empty write
changes nothing and any non-empty one is refused `409 selection_inexpressible` (send `selection`). A "Promo YYYY" tag on
an edit is ignored (labels never widen), and a promo that is no integer year of 1800-2200 is `400 selection_invalid`,
on an edit as on creation. A legacy write never fails an edit that does not carry the legacy pair fields. The campus and
pair checks run inside the write transaction.

**The production check** is the existing one (`scripts/access-aggregates.ts`, [above](#the-equality-proof-and-the-production-check)):
run the bundle of the PREVIOUS release on the file right before the deploy and this release's bundle right after.
`everyViewer.pairs`, `everyViewer.digest`, `everyViewer.perRule` and `byMembership` MUST be identical (that is the proof no
album opened or closed for anybody); `campus.campusGrants` too. What moves, on purpose: `userVersion` 11,
`campus.formationGrantValues` (the whole-formation rows are gone) and the new `selection` counts (`rows.pair` is
the old formation x promo products, `rows.formation` and `rows.promo` are 0 after the migration). Take them with
imports paused (an account refreshed by a sign-in moves the digest).

## Creating an association (owner decision 2026-12-19)

Until v2.41.0 only MiTV existed, seeded by S3: nothing could create a second association. The owner chose
a form on the admin page over a hand-written row, so MiProd and the associations after it are created by
the platform admin, then filled by him on the same page (he names the MiProd lead himself).

- `POST /api/admin/associations` (admin scope only), body `{ name, campus }`; `createAssociation` in
  `src/lib/server/association-members.ts`. The id is the slug of the name (`MiProd` -> `miprod`), fixed for
  good, since members, album owners and photo owners name it. Refused `409 association-exists` when the name
  matches an existing one with case, accents, spaces and dashes ignored (`MiProd`, `Mi Prod`, `mi-prod` are
  one name to a member reading a list), `400 name-invalid` (empty, symbols only, over
  `ASSOCIATION_NAME_MAX` = 60, one constant for the form and the server), `400 campus-invalid`.
- `city` stores the campus id, which `normaliseCampus` reads to give the association's new albums their
  default campus label; the page shows it by its campus name (MiTV's stored `Saint-Etienne` included).
- It starts with no member. Audited as `association_created` with the name and the campus.
- Not covered: renaming or deleting an association (no use yet; a deletion cascades to its memberships and
  must not orphan its albums, so it would need its own design).
- Tests: `tests/admin-association-members.test.ts`, "creating an association".

- Admin surfaces: the member table, the picker that adds a person (a typed server search, never a list of
  every account) and the rights as toggle pills are described in [admin-ui](admin-ui.md).

## Default audience of an association (owner decisions of 2026-12-24)

Each association can carry a DEFAULT AUDIENCE: the formations its albums are usually shown to and a
ROLLING promo window. It saves typing the same "ICM · promo 2022 ... 2025" rows on every album
(MiTV: ICM, MiProd: ISMIN). Decisions: it is MiGallery's own setting, with no link to Canari's
association audiences; it is relative, so it rolls with the school year; it is a SHORTCUT, never an
access rule.

- **How N is defined.** The window is "promo N to N-`promoBack`" (default 3: the four promos at
  school). N is `getSchoolYear(today)` in `src/lib/promo-utils.ts`, the ONE definition of a promo and
  of the school year: a promo is named after the year its class arrived, and the school year flips on
  August 15 (2026-08-15 to 2027-08-14: N = 2026, the window is 2023..2026; on 2027-08-15 it is
  2024..2027, nobody editing anything). `promoBack` is 0..8 per association. The pure rules are in
  `src/lib/association-audience.ts`; the callers pass N in, so a test fixes it and never reads the
  clock. N is TODAY's school year, not the album's date.
- **Storage.** `association_audience_defaults(association_id PK, formations JSON, promo_back,
  updated_at)`, created by `schema.sql` and cascaded with the association. No row, or no formation,
  means no default. Never read by an access rule. `user_version` 12 (`audience-defaults-migration.ts`)
  is additive (no backup, an older server ignores the table, safe for a rolling deploy) and seeds MiTV
  -> ICM and MiProd -> ISMIN by association NAME (lower case), N-3; a row an admin wrote is never
  overwritten and an association of another name gets none.
- **Admin screen.** "Associations", under the members of the chosen association: formation chips and
  the window select, with today's resulting promos shown. `PUT/GET /api/admin/associations/[id]/audience`
  (admin scope only), body `{ formations, promoBack }`, refusals `400 audience-invalid` and
  `404 association-unknown`, audited as `association_audience_set`.
- **Where it applies.** The options endpoint (`GET /api/albums/permissions/options`) returns
  `audienceDefaults` by association id. The creation wizard adds the first owner's lines to the
  starting selection and those of each association ticked later; the album editor adds the lines of an
  association newly ticked, only while the album answers "Une sélection" (no hidden rows under another
  answer). Lines are merged into the pair rows with no duplicate, are ordinary rows the person can
  remove, and unticking or re-saving never re-adds or removes them
  (`selectionAfterOwnerChange`). Nothing changes by itself on an existing album.
