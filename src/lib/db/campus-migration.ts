import { readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { LABEL_RETIREMENT_USER_VERSION } from '#lib/db/label-retirement-migration.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-campus-migration');

/** `PRAGMA user_version` of the step that used to label every album with its campus (C1). */
export const CAMPUS_LABELS_USER_VERSION = 7;

/**
 * The version 7 step, kept ONLY so the numbering stays contiguous. It used to fill the campus LABEL
 * table (`album_campuses`) of every album; the label is retired (`retireCampusLabels`,
 * user_version 10: the table is dropped), so filling a table that is about to be dropped would be
 * work for nothing and `schema.sql` no longer creates it. A file at 6 moves to 7 here with nothing
 * written but the version; a file at 7 or above is left alone. Below 6 it does not run (the label
 * retirement of the `mitviste` role comes first).
 */
export function labelAlbumCampuses(db: DatabaseInstance): boolean {
  const uv = readUserVersion(db);
  log.debug('campus labelling step: start', { userVersion: uv });
  if (uv >= CAMPUS_LABELS_USER_VERSION) {
    return false;
  }
  if (uv < LABEL_RETIREMENT_USER_VERSION) {
    log.error('campus labelling step refused: the label retirement has not completed', {
      userVersion: uv,
    });
    return false;
  }
  return inTransaction(db, () => {
    if (readUserVersion(db) >= CAMPUS_LABELS_USER_VERSION) {
      log.info('campus labelling step: another process completed it first');
      return false;
    }
    db.exec(`PRAGMA user_version = ${CAMPUS_LABELS_USER_VERSION}`);
    log.info('campus labelling step passed: the label is retired, nothing was written');
    return true;
  });
}
