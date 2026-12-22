/**
 * Where an album's campus GRANT is read and written (docs/wiki/governance.md, "Campus"): the
 * `album_permissions` rows of kind `campus` mean "everyone of that campus may open the album",
 * OR'ed with the other rules by `explainAlbumAccess`. Only ever set by a person, never by a
 * migration. (The campus LABEL, a card caption and a filter, was retired in `user_version` 10: the
 * association filter replaced it, and nothing here reads or writes a label any more.)
 */
import type { DatabaseInstance } from '#lib/db/database.ts';
import { CAMPUSES, CAMPUS_GRANT_KIND, type Campus } from '#lib/campus.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('album-campuses');

function sortCampuses(values: Iterable<string>): Campus[] {
  const set = new Set(values);
  return CAMPUSES.filter((c) => set.has(c));
}

/** The campuses an album is OPENED to (its grants), in the pickers' order. */
export function readCampusGrants(db: DatabaseInstance, albumId: string): Campus[] {
  const rows = db
    .prepare(
      `SELECT value FROM album_permissions WHERE album_id = ? AND kind = '${CAMPUS_GRANT_KIND}'`
    )
    .all(albumId) as { value: string }[];
  return sortCampuses(rows.map((r) => r.value));
}

/** Make `campuses` the campus GRANTS of the album; every other kind of grant is left alone. */
export function replaceCampusGrants(
  db: DatabaseInstance,
  albumId: string,
  campuses: readonly Campus[]
): void {
  log.debug('album campus grants replaced', { albumId, campuses: [...campuses] });
  db.prepare(
    `DELETE FROM album_permissions WHERE album_id = ? AND kind = '${CAMPUS_GRANT_KIND}'`
  ).run(albumId);
  const insert = db.prepare(
    `INSERT OR IGNORE INTO album_permissions (album_id, kind, value) VALUES (?, '${CAMPUS_GRANT_KIND}', ?)`
  );
  for (const campus of campuses) {
    insert.run(albumId, campus);
  }
}
