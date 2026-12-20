import { backupBeforeMigration, readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { CAMPUS_LABELS_USER_VERSION } from '#lib/db/campus-migration.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-photos-id-migration');

/** `PRAGMA user_version` this migration moves the file to. */
export const PHOTOS_ID_RETIREMENT_USER_VERSION = 8;

/** The name prefix of the pre-retirement backup: exactly one such file is kept. */
const BACKUP_PREFIX = 'migallery_pre_photos_id_retirement_';

/** The result of the migration, for the log line, the report and the tests. */
export interface PhotosIdRetirementResult {
  ran: boolean;
  /** Whether `users.photos_id` was there to drop (a fresh file never had it). */
  droppedColumn: boolean;
  /** Whether the `face_erasures` journal was there to drop. */
  droppedJournal: boolean;
  backup: string | null;
}

/**
 * Retire `users.photos_id` and the Immich-person half of the erasure queue, ONCE (`user_version`
 * 7 -> 8, owner decision 2026-12-19). Since lot A8 (2026-11-01) the column held Immich person-group
 * ids of persons that no longer exist, and nothing a member sees read it. Drops, in this order:
 * the unique index `idx_users_photos_id_unique` (SQLite refuses to drop an indexed column), the
 * column, then the `face_erasures` journal (its only job was clearing an Immich person's name: no
 * person is left to clear) with its index.
 *
 * Each drop is gated on the object being PRESENT, so a file at 8 whose column or journal an older
 * image brought back is cleaned again (with a warning and a fresh backup).
 *
 * Order: backup (the shared helper), then ONE `BEGIN IMMEDIATE` transaction that re-reads the
 * version under the lock, drops what is still there, and ASSERTS that the column and the index are
 * gone and that `users` kept every row. Any mismatch rolls everything back, version included; the
 * next start retries. Every drop is guarded, so a file that already lost one of them (a fresh file
 * built from the new schema.sql) passes. Idempotent: a file at 8 or above with nothing left to
 * drop is left alone and takes no backup. Below 7 it does not run (the campus labelling comes first).
 *
 * The pre-migration snapshot still holds the old links (and every face reference, match and
 * consent): it is the operator's rollback, never read by the application, and is pruned by the
 * daily backup rotation once older than 10 days (`pruneMigrationSnapshots`).
 */
export function retirePhotosId(db: DatabaseInstance): PhotosIdRetirementResult {
  const none: PhotosIdRetirementResult = {
    ran: false,
    droppedColumn: false,
    droppedJournal: false,
    backup: null,
  };
  const uv = readUserVersion(db);
  log.debug('photos_id retirement: start', { userVersion: uv });
  if (uv < CAMPUS_LABELS_USER_VERSION) {
    log.error('photos_id retirement refused: the campus labelling has not completed', {
      userVersion: uv,
    });
    return none;
  }
  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const hasColumn = () =>
    (db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).some(
      (c) => c.name === 'photos_id'
    );
  const hasTable = (name: string) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  const hasIndex = (name: string) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name);
  const leftovers = () =>
    hasColumn() ||
    hasTable('face_erasures') ||
    hasIndex('idx_users_photos_id_unique') ||
    hasIndex('idx_face_erasures_pending');
  // Gated on the objects being PRESENT, not only on the version: an older image redeployed after
  // a rollback re-creates the column and the journal at version 8, and they must go again.
  if (uv >= PHOTOS_ID_RETIREMENT_USER_VERSION && !leftovers()) {
    return none;
  }
  if (uv >= PHOTOS_ID_RETIREMENT_USER_VERSION) {
    log.warn(
      'photos_id retirement: the retired objects are back at version 8 (an older image ran); dropping again'
    );
  }
  const backup = backupBeforeMigration(db, BACKUP_PREFIX, 'photos_id retirement');
  const result = inTransaction(db, () => {
    if (readUserVersion(db) >= PHOTOS_ID_RETIREMENT_USER_VERSION && !leftovers()) {
      log.info('photos_id retirement: another process completed it first');
      return { ...none };
    }
    const usersBefore = count('users');
    const droppedColumn = hasColumn();
    const droppedJournal = hasTable('face_erasures');
    db.exec('DROP INDEX IF EXISTS idx_users_photos_id_unique');
    if (droppedColumn) {
      db.exec('ALTER TABLE users DROP COLUMN photos_id');
    }
    db.exec('DROP INDEX IF EXISTS idx_face_erasures_pending');
    db.exec('DROP TABLE IF EXISTS face_erasures');
    const usersAfter = count('users');
    const indexLeft = hasIndex('idx_users_photos_id_unique');
    if (leftovers() || usersAfter !== usersBefore) {
      log.error('photos_id retirement: assertions failed, rolled back', {
        columnLeft: hasColumn(),
        indexLeft,
        usersBefore,
        usersAfter,
      });
      throw new Error(
        `photos_id retirement assertions failed: users ${usersBefore} -> ${usersAfter}`
      );
    }
    if (readUserVersion(db) < PHOTOS_ID_RETIREMENT_USER_VERSION) {
      db.exec(`PRAGMA user_version = ${PHOTOS_ID_RETIREMENT_USER_VERSION}`);
    }
    return { ran: true, droppedColumn, droppedJournal, backup };
  });
  if (result.ran) {
    log.info('photos_id retirement done', result);
  }
  return result;
}
