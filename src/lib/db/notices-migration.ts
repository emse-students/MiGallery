import { readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { PHOTOS_ID_RETIREMENT_USER_VERSION } from '#lib/db/photos-id-retirement-migration.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-notices-migration');

/** `PRAGMA user_version` this migration moves the file to. */
export const NOTICES_USER_VERSION = 9;

/** The tables of the Canari gallery notices (schema.sql creates them, empty). */
export const NOTICE_TABLES = [
  'face_notice_ledger',
  'face_notice_open',
  'face_notice_state',
  'face_notice_outbox',
  'face_notice_recipients',
] as const;

/**
 * The Canari gallery notices' tables, `user_version` 8 -> 9. Purely additive: `schema.sql`
 * (`CREATE TABLE IF NOT EXISTS`, run at every start) creates the five empty tables, so nothing
 * existing is touched and, like every additive step, no pre-migration backup is taken. What this
 * adds is the version and the proof: inside one `BEGIN IMMEDIATE` transaction it asserts every
 * table is there and only then moves the version, so a file at 9 always has them. Idempotent; it
 * does not run below 8 (the photos_id retirement comes first). Returns whether it ran.
 */
export function addNoticeTables(db: DatabaseInstance): boolean {
  const uv = readUserVersion(db);
  log.debug('notice tables migration: start', { userVersion: uv });
  if (uv < PHOTOS_ID_RETIREMENT_USER_VERSION) {
    log.error('notice tables migration refused: the photos_id retirement has not completed', {
      userVersion: uv,
    });
    return false;
  }
  if (uv >= NOTICES_USER_VERSION) {
    return false;
  }
  return inTransaction(db, () => {
    if (readUserVersion(db) >= NOTICES_USER_VERSION) {
      log.info('notice tables migration: another process completed it first');
      return false;
    }
    const missing = NOTICE_TABLES.filter(
      (name) =>
        !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
    );
    if (missing.length > 0) {
      log.error('notice tables migration: tables missing, not versioned', { missing });
      throw new Error(`notice tables missing: ${missing.join(', ')}`);
    }
    db.exec(`PRAGMA user_version = ${NOTICES_USER_VERSION}`);
    log.info('notice tables migration done');
    return true;
  });
}
