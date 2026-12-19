/**
 * Where an album's campus data is read and written (docs/wiki/governance.md, "Campus"). Two
 * different things, kept apart on purpose:
 *
 * - the LABEL (`album_campuses`): which campus(es) the album is about. Metadata. It shows on the
 *   card and feeds the campus filter. It NEVER grants access;
 * - the GRANT (`album_permissions` kind `campus`): everyone of that campus may open the album, OR'ed
 *   with the other rules by `explainAlbumAccess`. Only ever set by a person, never by a migration.
 */
import type { DatabaseInstance } from '#lib/db/database.ts';
import {
  CAMPUSES,
  CAMPUS_GRANT_KIND,
  DEFAULT_CAMPUS,
  isCampus,
  normaliseCampus,
  type Campus,
} from '#lib/campus.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('album-campuses');

/**
 * The campus a new album is labelled with when its creator names none: the campus of its owning
 * association's `city` (MiTV: Saint-Etienne), else Saint-Etienne (owner decision 2026-12-19).
 */
export function defaultCampusForAssociation(
  db: DatabaseInstance,
  associationId: string | null | undefined
): Campus {
  const city = associationId
    ? (
        db.prepare('SELECT city FROM associations WHERE id = ?').get(associationId) as
          | { city: string | null }
          | undefined
      )?.city
    : null;
  const campus = normaliseCampus(city);
  log.debug('default campus of an association', { associationId: associationId ?? null, campus });
  return campus ?? DEFAULT_CAMPUS;
}

function sortCampuses(values: Iterable<string>): Campus[] {
  const set = new Set(values);
  return CAMPUSES.filter((c) => set.has(c));
}

/** The campus labels of one album, in the pickers' order. */
export function readAlbumCampuses(db: DatabaseInstance, albumId: string): Campus[] {
  const rows = db.prepare('SELECT campus FROM album_campuses WHERE album_id = ?').all(albumId) as {
    campus: string;
  }[];
  return sortCampuses(rows.map((r) => r.campus));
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

/** The labels of every album at once, for the list page: one query, keyed by album id. */
export function campusesByAlbum(db: DatabaseInstance): Map<string, Campus[]> {
  const out = new Map<string, Campus[]>();
  for (const r of db.prepare('SELECT album_id, campus FROM album_campuses').all() as Array<{
    album_id: string;
    campus: string;
  }>) {
    if (!isCampus(r.campus)) {
      log.warn('album carries a campus label this build does not know, ignored', {
        albumId: r.album_id,
      });
      continue;
    }
    out.set(r.album_id, sortCampuses([...(out.get(r.album_id) ?? []), r.campus]));
  }
  return out;
}

/** Make `campuses` the labels of the album (added and removed in the one call). */
export function replaceAlbumCampuses(
  db: DatabaseInstance,
  albumId: string,
  campuses: readonly Campus[]
): void {
  log.debug('album campus labels replaced', { albumId, campuses: [...campuses] });
  db.prepare('DELETE FROM album_campuses WHERE album_id = ?').run(albumId);
  const insert = db.prepare(
    'INSERT OR IGNORE INTO album_campuses (album_id, campus) VALUES (?, ?)'
  );
  for (const campus of campuses) {
    insert.run(albumId, campus);
  }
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
