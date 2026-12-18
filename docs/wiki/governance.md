# Governance: associations and their members

MiGallery is becoming multi-association: MiTV (Saint-Etienne) first, then MiProd (Gardanne). This
page records the owner decisions (2026-12-06) and what each slice has shipped. Today the association
was only the global role `mitviste`; since S5 it is a membership (the role stays one release as a legacy label, then goes).

## Decisions

- **MiGallery keeps its own roster** of associations and members: no link to Canari is required.
  The stack stays SvelteKit + SQLite + Immich; only the governance model follows Canari's.
- **Members carry fine-grained rights**: upload, manage albums, publish beyond the association,
  moderate, manage members, see all.
- **Each association grants upload rights to its own members.** The platform admin only names an
  association's first manager.
- **Every existing album is owned by MiTV** (`mitv`, owner decision 2026-12-07): albums have no
  creator column, so nothing finer can be read. A newly created album is owned by MiTV too, until S5.
- **Mitvistes do NOT get `can_manage_members`**: only the platform admin adds or removes association
  members for now (`/admin/associations`, admin only).
- **Legacy unlisted share links** of old albums stay open for good: see
  [legacy-compatibility](legacy-compatibility.md#the-album-id-link-of-an-unlisted-album).

### Owner decisions of 2026-12-18

1. **No date for MiProd.** Its first photos are published when the slices are done, and the slices ship
   one release at a time (never several in one deploy).
2. **Association managers manage their members, albums and bin on a dedicated, simple "Mon association"
   page**, separate from `/admin`, which stays for the platform admin only. To build in a later slice;
   `can_manage_members` is the right that will open it.
3. **With several associations, members see ONE album list** (by school year, as today), the association
   named on each album, and a filter by association. To build in a later slice.

## Slices

| Slice  | What                                                                                                   | State       |
| ------ | ------------------------------------------------------------------------------------------------------ | ----------- |
| S0     | one album access predicate with reasons                                                                | merged      |
| S1, S2 | `/admin` visibility audit and view-as, both read only ([admin-area](admin-area.md))                    | merged      |
| S3     | the two tables and the MiTV seed (this page)                                                           | merged      |
| S4     | album owner backfill (an association per album) and the admin member page                              | merged      |
| S5     | the access predicates read memberships instead of the role ([S5](#s5-the-predicates-read-memberships)) | this change |
| S6     | the "Mon association" page, one album list with an association filter (decisions 2 and 3)              | later       |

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

**S6 prerequisites (not scoped yet, and why).** (1) A photo in NO local album (or whose albums Immich did not
name) is still read by `see_all` in ANY association and deleted by `moderate` in any: there is no album to
scope it to, and in production every photo sits in an album, so this changes nothing today; it must be closed
before a second association can hold photos of its own (an unfiled photo needs an owner). (2) The PhotoCV
album has an owner (MiTV) after S4, so it is scoped; the any-association branch only covers a file without
that row. (3) `can_manage_members` is read by nothing: it is for the "Mon association" page.

**The order is explicit.** The readers fail CLOSED without the owner backfill: a member has no right on an
album with no owner row. The catch-up refuses to run below `user_version` 4 and logs an error that says so
(a file is never half-migrated silently); the next start retries S3, S4 then S5 in order.

**Why the role stays one release, and how to roll back.** The new readers read memberships; the previous
version reads `users.role`. If the role were rewritten to `user` in this release, rolling back to v2.36.0
would silently demote every mitviste. So this migration only ADDS rows (the old code ignores them) and
leaves every role as it is. **Rollback to v2.36.0 after S5: redeploy the previous image and nothing else**:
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

### S5b: retiring the label (next slice)

Once S5 has run in production and held for a release, `mitviste` is retired:

```sql
-- forward (after a backup, in one transaction, asserted: no mitviste left, each one a member)
UPDATE users SET role = 'user' WHERE role = 'mitviste';
```

and the label goes from the users page, the types and `USER_ROLES`. **Its reverse**, to be kept with the
slice so a rollback to a version that reads the role leaves every former mitviste with their rights:

```sql
UPDATE users SET role = 'mitviste'
 WHERE role = 'user' AND id_user IN
   (SELECT id_user FROM association_members WHERE association_id = 'mitv' AND can_see_all = 1);
```

(valid while MiTV is the only association; the forward migration also writes the list of the ids it
converted into its backup, which is the exact reverse once there are several.)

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
digests of opaque pairs). The old container does not carry it, so the BEFORE run copies it in, runs it on
the live file read-only, and removes it (names come from the private operations notes, not this page):

```sh
docker cp scripts/access-aggregates.ts <app-container>:/tmp/access-aggregates.ts
docker exec -e DATABASE_PATH=<db-path-in-container> <app-container> bun /tmp/access-aggregates.ts > before.json
docker exec <app-container> rm /tmp/access-aggregates.ts
```

(the file is opened `readonly`, so it cannot disturb the running server). After the deploy run it the same way
from the new image. Before: `mitvistesWithoutMembership` 0 and `staffAlbumPairsEqual` true (the memberships say
what the role says; otherwise the migration catches those accounts up and the digest moves for exactly them).
After: `userVersion` 5, `mitvistes` unchanged (the role is untouched), and `byMembership` UNCHANGED from
before (same pairs, same digest), `staffAlbumPairsEqual` true.
