# Governance: associations and their members

MiGallery is becoming multi-association: MiTV (Saint-Etienne) first, then MiProd (Gardanne). This
page records the owner decisions (2026-12-06) and what each slice has shipped. Today the association
was only the global role `mitviste`; since S5 it is a membership and the role is gone.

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

**Two questions replace it** (`src/lib/db/memberships.ts`, `src/lib/rights.ts`), the platform `admin`
always passing:

- `mayActOnAlbum(user, albumId, right)`: a member of an association that OWNS the album
  (`album_owners`) with the right set. An album with no owner row is the admin's alone. Several owners
  (S7 co-ownership) work as they are: any owning association granting the right is enough.
- `memberHasRight(user, right)`: the right in ANY association, where no album is in the question.

**Every consumer of the old test, and what it asks now** (the list is also in the pull request):

| Consumer                                                                    | Question                                                                                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| album rule step 4 (`explainAlbumAccess`): album pages, photo routes, proxy  | `mayActOnAlbum(..., 'see_all')`                                                                                                  |
| albums page, `GET /api/albums`, admin view-as listing                       | `isAlbumListed`: open by the rule AND (`visible` or `see_all` on it)                                                             |
| `requireViewerOfAlbum` (reads every photo of an album)                      | `mayActOnAlbum(..., 'see_all')`                                                                                                  |
| `requireAssetRead` (one photo, no album in the question)                    | `memberHasRight('see_all')`                                                                                                      |
| create an album, the permission options                                     | `requireRight('manage_albums')`; a new album is owned by the creator's first association holding it (MiTV for an admin or a key) |
| edit, delete, cover, info, metadata, permissions, share-link read and close | `requireAlbumRight(id, 'manage_albums')`                                                                                         |
| add photos to an album                                                      | `requireAlbumRight(id, 'upload')`                                                                                                |
| make an album `authenticated` or `unlisted`, create its share link          | `publish_outside` on the album (`mayChangeVisibility`); keeping the visibility or going private needs nothing more               |
| the PhotoCV album as a whole (`/api/people`), `/photos-cv`                  | `memberHasRight('moderate')`                                                                                                     |
| proxy `DELETE assets` (any asset)                                           | `memberHasRight('moderate')`; a member still deletes their own uploads                                                           |
| the page controls (album grid, photo modal, create button, photos-cv)       | the `rights` list the layout sends (`rightsOf`): `manage_albums` or `moderate`                                                   |

`can_manage_members` is read by nothing yet: it is for the "Mon association" page. `/admin/corbeille`
was already admin-only on the server; its page now says so too.

**One source of truth.** The `mitviste` role stops existing: it is no longer assignable (`PUT
/api/users/[id]` answers 400, the users page offers user and admin), and a member is made on
`/admin/associations`. Keeping the role beside the memberships would mean two places saying the same
thing, with a sync that can fail; a migration retires it instead.

**The migration** (`retireMitvisteRole`, `src/lib/db/role-membership-migration.ts`) runs once, when
`PRAGMA user_version` is 4, and moves the file to 5, after the backfill so a fresh file reaches 5 in one
start. Same shape as S3 and S4: the shared backup helper (`migallery_pre_role_retired_<time>.db`, one file),
then one `BEGIN IMMEDIATE` transaction that re-reads the version under the lock and

1. gives the MiTV membership with the role's rights to every `mitviste` who is a member of NO association
   (a role change made between the S3 seed and this start was never mirrored: this is where it is caught
   up, and logged); a membership that exists keeps its rights as the admin left them, so a right an admin
   narrowed after S3 takes effect now;
2. turns every `mitviste` into a `user`;
3. asserts no `mitviste` is left and each former one belongs to an association. A mismatch, or a missing
   MiTV, rolls everything back, version included, and the next start retries.

**The proof that no answer changes** is `tests/membership-predicates.test.ts`. A file shaped like production
(admins, six former mitvistes, one late one without a membership, members with a formation and a promo, user
grants, private, authenticated and unlisted albums, a hidden album) is put back to its pre-S5 state and the OLD
answer is computed by an oracle that states the old rule (a mitviste is answered like an admin). The file is
started, and S1's report plus every S2 per-member answer (the verdict, the rule, whether the album is listed)
are compared deep-equal. It was proven by mutation: dropping the catch-up, ignoring a flag column, or ignoring
the owner join each fails a named test. What it does NOT cover: the pages' client-side controls (they read
`rights`, pinned by the `rightsOf` test, not rendered), and the accounts and albums of the real file, which is
what the script below is for.

**The production check** is `scripts/access-aggregates.ts`, read only, no personal data (counts and
SHA-256 digests only):

```sh
DATABASE_PATH=/path/to/migallery.db bun scripts/access-aggregates.ts
```

Run it before the deploy and after. Before: `staffAlbumPairsEqual` must be true (the memberships say what the
role says) and `mitvistesWithoutMembership` is 0 (otherwise the migration will catch them up, and the digest
moves for exactly those accounts). After: `userVersion` 5, `mitvistes` 0, and `byMembership` UNCHANGED from
before (same pairs, same digest); `byRole` then holds only the admins, which is expected.
