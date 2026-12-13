# Governance: associations and their members

MiGallery is becoming multi-association: MiTV (Saint-Etienne) first, then MiProd (Gardanne). This
page records the owner decisions (2026-12-06) and what each slice has shipped. Today the association
exists only as the global role `mitviste`; the tables below are being introduced behind it.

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

## Slices

| Slice  | What                                                                                | State       |
| ------ | ----------------------------------------------------------------------------------- | ----------- |
| S0     | one album access predicate with reasons                                             | merged      |
| S1, S2 | `/admin` visibility audit and view-as, both read only ([admin-area](admin-area.md)) | merged      |
| S3     | the two tables and the MiTV seed (this page)                                        | merged      |
| S4     | album owner backfill (an association per album) and the admin member page           | this change |
| S5     | the access predicates read memberships instead of the role                          | after S4    |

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
