import { backupBeforeMigration, readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { LABEL_RETIREMENT_USER_VERSION } from '#lib/db/label-retirement-migration.ts';
import { CAMPUS_GRANT_KIND, campusesFromFormations, type Campus } from '#lib/campus.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-campus-migration');

/** `PRAGMA user_version` this migration moves the file to. */
export const CAMPUS_LABELS_USER_VERSION = 7;

/** The name prefix of the pre-labelling backup: exactly one such file is kept. */
const BACKUP_PREFIX = 'migallery_pre_campus_labels_';

/** The result of the migration, for the log line, the report and the tests. */
export interface CampusLabelResult {
  ran: boolean;
  albums: number;
  /** Albums labelled per campus (an album carrying both counts once in each). */
  perCampus: Record<Campus, number>;
  /** Albums that carry both campuses. */
  both: number;
  /** Albums with no formation grant at all (labelled Saint-Etienne). */
  withoutFormation: number;
  /** Formation values that are neither ICM, FISA nor ISMIN, with the albums holding each. */
  unknownFormations: Record<string, number>;
  backup: string | null;
}

/**
 * Label every existing album with its campus(es), ONCE (`user_version` 6 -> 7, owner decision
 * 2026-12-19). The label is metadata: it NEVER grants access, and this migration creates no campus
 * grant, so no access answer changes.
 *
 * The mapping, from the album's `formation` grants (`campusesFromFormations`): ICM or FISA ->
 * Saint-Etienne, ISMIN -> Gardanne, both kinds -> both campuses, no formation grant -> Saint-Etienne,
 * any other value -> Saint-Etienne, counted and logged by value.
 *
 * Order: backup (the shared helper), then ONE `BEGIN IMMEDIATE` transaction that re-reads the
 * version under the lock, inserts the labels, and ASSERTS that every album has at least one label,
 * that no label names an unknown campus, and that `album_permissions` did not change by a single
 * row (in particular no `campus` grant exists that was not there before). Any mismatch rolls
 * everything back, version included; the next start retries. Idempotent: a file at 7 or above is
 * left alone and takes no backup. Below 6 it does not run (the label retirement comes first).
 */
export function labelAlbumCampuses(db: DatabaseInstance): CampusLabelResult {
  const none: CampusLabelResult = {
    ran: false,
    albums: 0,
    perCampus: { 'saint-etienne': 0, gardanne: 0 },
    both: 0,
    withoutFormation: 0,
    unknownFormations: {},
    backup: null,
  };
  const uv = readUserVersion(db);
  log.debug('album campus labelling: start', { userVersion: uv });
  if (uv >= CAMPUS_LABELS_USER_VERSION) {
    return none;
  }
  if (uv < LABEL_RETIREMENT_USER_VERSION) {
    log.error('album campus labelling refused: the label retirement has not completed', {
      userVersion: uv,
    });
    return none;
  }
  const backup = backupBeforeMigration(db, BACKUP_PREFIX, 'album campus labelling');
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const result = inTransaction(db, () => {
    if (readUserVersion(db) >= CAMPUS_LABELS_USER_VERSION) {
      log.info('album campus labelling: another process completed it first');
      return { ...none };
    }
    const grantsBefore = count('SELECT COUNT(*) AS n FROM album_permissions');
    const campusGrantsBefore = count(
      `SELECT COUNT(*) AS n FROM album_permissions WHERE kind = '${CAMPUS_GRANT_KIND}'`
    );
    const albums = (db.prepare('SELECT id FROM albums').all() as Array<{ id: string }>).map(
      (a) => a.id
    );
    const byAlbum = new Map<string, string[]>();
    for (const r of db
      .prepare("SELECT album_id, value FROM album_permissions WHERE kind = 'formation'")
      .all() as Array<{ album_id: string; value: string }>) {
      byAlbum.set(r.album_id, [...(byAlbum.get(r.album_id) ?? []), r.value]);
    }
    const insert = db.prepare(
      'INSERT OR IGNORE INTO album_campuses (album_id, campus) VALUES (?, ?)'
    );
    const perCampus: Record<Campus, number> = { 'saint-etienne': 0, gardanne: 0 };
    const unknownFormations: Record<string, number> = {};
    let both = 0;
    let withoutFormation = 0;
    for (const id of albums) {
      const formations = byAlbum.get(id) ?? [];
      if (formations.length === 0) {
        withoutFormation += 1;
      }
      const { campuses, unknown } = campusesFromFormations(formations);
      for (const value of new Set(unknown.map((u) => u.toLowerCase()))) {
        unknownFormations[value] = (unknownFormations[value] ?? 0) + 1;
      }
      for (const campus of campuses) {
        insert.run(id, campus);
        perCampus[campus] += 1;
      }
      if (campuses.length > 1) {
        both += 1;
      }
    }
    const unlabelled = count(
      `SELECT COUNT(*) AS n FROM albums a
        WHERE NOT EXISTS (SELECT 1 FROM album_campuses c WHERE c.album_id = a.id)`
    );
    const strange = count(
      "SELECT COUNT(*) AS n FROM album_campuses WHERE campus NOT IN ('saint-etienne', 'gardanne')"
    );
    const grantsAfter = count('SELECT COUNT(*) AS n FROM album_permissions');
    const campusGrantsAfter = count(
      `SELECT COUNT(*) AS n FROM album_permissions WHERE kind = '${CAMPUS_GRANT_KIND}'`
    );
    if (
      unlabelled !== 0 ||
      strange !== 0 ||
      grantsAfter !== grantsBefore ||
      campusGrantsAfter !== campusGrantsBefore
    ) {
      log.error('album campus labelling: assertions failed, rolled back', {
        unlabelled,
        strange,
        grantsBefore,
        grantsAfter,
        campusGrantsBefore,
        campusGrantsAfter,
      });
      throw new Error(
        `album campus labelling assertions failed: ${unlabelled} unlabelled, ${strange} unknown campus, grants ${grantsBefore} -> ${grantsAfter}`
      );
    }
    db.exec(`PRAGMA user_version = ${CAMPUS_LABELS_USER_VERSION}`);
    return {
      ran: true,
      albums: albums.length,
      perCampus,
      both,
      withoutFormation,
      unknownFormations,
      backup,
    };
  });
  if (result.ran) {
    log.info('album campus labelling done', result);
    if (Object.keys(result.unknownFormations).length > 0) {
      log.warn(
        'album campus labelling: formations outside ICM, FISA and ISMIN were labelled Saint-Etienne',
        {
          unknownFormations: result.unknownFormations,
        }
      );
    }
  } else {
    log.info('album campus labelling: another process did it first, nothing done');
  }
  return result;
}
