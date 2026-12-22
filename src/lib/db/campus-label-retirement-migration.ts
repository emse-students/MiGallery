import { backupBeforeMigration, readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { NOTICES_USER_VERSION } from '#lib/db/notices-migration.ts';
import { CAMPUS_GRANT_KIND } from '#lib/campus.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-campus-label-retirement');

/** `PRAGMA user_version` this migration moves the file to. */
export const CAMPUS_LABEL_RETIREMENT_USER_VERSION = 10;

/** The name prefix of the pre-retirement backup: exactly one such file is kept. */
const BACKUP_PREFIX = 'migallery_pre_campus_label_retirement_';

/**
 * The prefix of the backup taken when the label table is back at version 10 (an older image ran on
 * the file). It must NOT start with {@link BACKUP_PREFIX}: the backup helper keeps one file per
 * prefix, and this one must never rotate away the original snapshot, the only copy of the labels.
 */
const RETURN_BACKUP_PREFIX = 'migallery_pre_campus_label_return_';

/** The result of the migration, for the log line and the tests. */
export interface CampusLabelRetirementResult {
  ran: boolean;
  /** Label rows that went with the table. */
  droppedLabels: number;
  backup: string | null;
}

/**
 * Retire the album campus LABEL ONCE (`user_version` 9 -> 10, owner decision 2026-12-22): the
 * `album_campuses` table was metadata for a card caption and a filter, which the association
 * filter replaces. Drops the table and its index. **The campus GRANT (`album_permissions` kind
 * `campus`) is a real access rule and is NOT touched**: the transaction ASSERTS that
 * `album_permissions` did not change by a single row, that the owners and the albums are intact,
 * and that nothing of the label is left. Any mismatch rolls everything back, version included.
 *
 * Order: backup (the shared helper), then ONE `BEGIN IMMEDIATE` transaction that re-reads the
 * version under the lock. Gated on the table being PRESENT as well as on the version, so an older
 * image redeployed after a rollback (which re-creates the table at version 10) is cleaned again.
 * Idempotent: a file at 10 with no table takes no backup. Below 9 it does not run.
 */
export function retireCampusLabels(db: DatabaseInstance): CampusLabelRetirementResult {
  const none: CampusLabelRetirementResult = { ran: false, droppedLabels: 0, backup: null };
  const uv = readUserVersion(db);
  log.debug('campus label retirement: start', { userVersion: uv });
  if (uv < NOTICES_USER_VERSION) {
    log.error('campus label retirement refused: the notice tables step has not completed', {
      userVersion: uv,
    });
    return none;
  }
  const hasTable = () =>
    !!db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'album_campuses'")
      .get();
  const hasIndex = () =>
    !!db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_album_campuses_campus'"
      )
      .get();
  const leftovers = () => hasTable() || hasIndex();
  if (uv >= CAMPUS_LABEL_RETIREMENT_USER_VERSION && !leftovers()) {
    return none;
  }
  const returned = uv >= CAMPUS_LABEL_RETIREMENT_USER_VERSION;
  if (returned) {
    log.error(
      'campus label retirement: the label table is back at version 10, an OLDER IMAGE RAN on this file; dropping it again'
    );
  }
  const backup = backupBeforeMigration(
    db,
    returned ? RETURN_BACKUP_PREFIX : BACKUP_PREFIX,
    'campus label retirement'
  );
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const result = inTransaction(db, () => {
    if (readUserVersion(db) >= CAMPUS_LABEL_RETIREMENT_USER_VERSION && !leftovers()) {
      log.info('campus label retirement: another process completed it first');
      return { ...none };
    }
    const grantsBefore = count('SELECT COUNT(*) AS n FROM album_permissions');
    const campusGrantsBefore = count(
      `SELECT COUNT(*) AS n FROM album_permissions WHERE kind = '${CAMPUS_GRANT_KIND}'`
    );
    const ownersBefore = count('SELECT COUNT(*) AS n FROM album_owners');
    const albumsBefore = count('SELECT COUNT(*) AS n FROM albums');
    const droppedLabels = hasTable() ? count('SELECT COUNT(*) AS n FROM album_campuses') : 0;
    db.exec('DROP INDEX IF EXISTS idx_album_campuses_campus');
    db.exec('DROP TABLE IF EXISTS album_campuses');
    const grantsAfter = count('SELECT COUNT(*) AS n FROM album_permissions');
    const campusGrantsAfter = count(
      `SELECT COUNT(*) AS n FROM album_permissions WHERE kind = '${CAMPUS_GRANT_KIND}'`
    );
    const ownersAfter = count('SELECT COUNT(*) AS n FROM album_owners');
    const albumsAfter = count('SELECT COUNT(*) AS n FROM albums');
    if (
      leftovers() ||
      grantsAfter !== grantsBefore ||
      campusGrantsAfter !== campusGrantsBefore ||
      ownersAfter !== ownersBefore ||
      albumsAfter !== albumsBefore
    ) {
      log.error('campus label retirement: assertions failed, rolled back', {
        leftovers: leftovers(),
        grantsBefore,
        grantsAfter,
        campusGrantsBefore,
        campusGrantsAfter,
        ownersBefore,
        ownersAfter,
        albumsBefore,
        albumsAfter,
      });
      throw new Error(
        `campus label retirement assertions failed: grants ${grantsBefore} -> ${grantsAfter}, owners ${ownersBefore} -> ${ownersAfter}`
      );
    }
    if (readUserVersion(db) < CAMPUS_LABEL_RETIREMENT_USER_VERSION) {
      db.exec(`PRAGMA user_version = ${CAMPUS_LABEL_RETIREMENT_USER_VERSION}`);
    }
    return { ran: true, droppedLabels, backup };
  });
  if (result.ran) {
    log.info('campus label retirement done', result);
  }
  return result;
}
