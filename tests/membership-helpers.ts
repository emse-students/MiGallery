/**
 * Test helpers for the membership-based access predicates (S5): a user row, a membership with the
 * rights of the former `mitviste` role (or fewer), and an owned album. The rights are the real
 * columns, so a test names exactly which one it withholds.
 */
import type { DatabaseInstance } from '#lib/db/database.ts';

/** What the `mitviste` role reached: every right except `manage_members`. */
export const TEAM_RIGHTS = {
  can_upload: 1,
  can_manage_albums: 1,
  can_publish_outside: 1,
  can_moderate: 1,
  can_manage_members: 0,
  can_see_all: 1,
};

export type RightColumns = typeof TEAM_RIGHTS;

/** Insert a user row (ignored when it exists) with a platform role. */
export function addUser(db: DatabaseInstance, id: string, role = 'user'): void {
  db.prepare('INSERT OR IGNORE INTO users (id_user, name, role) VALUES (?, ?, ?)').run(
    id,
    id,
    role
  );
}

/** Make `id` a member of `association` (created when missing) with the given right columns. */
export function addMember(
  db: DatabaseInstance,
  id: string,
  rights: Partial<RightColumns> = {},
  association = 'mitv'
): void {
  addUser(db, id);
  db.prepare('INSERT OR IGNORE INTO associations (id, name, created_at) VALUES (?, ?, 1)').run(
    association,
    association
  );
  const r = { ...TEAM_RIGHTS, ...rights };
  db.prepare(
    `INSERT OR REPLACE INTO association_members
       (association_id, id_user, can_upload, can_manage_albums, can_publish_outside,
        can_moderate, can_manage_members, can_see_all, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
  ).run(
    association,
    id,
    r.can_upload,
    r.can_manage_albums,
    r.can_publish_outside,
    r.can_moderate,
    r.can_manage_members,
    r.can_see_all
  );
}

/** Give an album to an association (created when missing). */
export function ownAlbum(db: DatabaseInstance, albumId: string, association = 'mitv'): void {
  db.prepare('INSERT OR IGNORE INTO associations (id, name, created_at) VALUES (?, ?, 1)').run(
    association,
    association
  );
  db.prepare(
    'INSERT OR IGNORE INTO album_owners (album_id, association_id, created_at) VALUES (?, ?, 1)'
  ).run(albumId, association);
}

/** Give every album currently in the file to MiTV (what the S4 backfill does for a real file). */
export function ownAllAlbums(db: DatabaseInstance, association = 'mitv'): void {
  db.prepare('INSERT OR IGNORE INTO associations (id, name, created_at) VALUES (?, ?, 1)').run(
    association,
    association
  );
  db.prepare(
    'INSERT OR IGNORE INTO album_owners (album_id, association_id, created_at) SELECT id, ?, 1 FROM albums'
  ).run(association);
}
