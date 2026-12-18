import { backupBeforeMigration, readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { MEMBERSHIP_CATCHUP_USER_VERSION } from '#lib/db/membership-catchup-migration.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-label-retirement');

/** `PRAGMA user_version` this migration moves the file to. */
export const LABEL_RETIREMENT_USER_VERSION = 6;

/** The name prefix of the pre-retirement backup: exactly one such file is kept. */
const BACKUP_PREFIX = 'migallery_pre_label_retirement_';

/** The result of the migration, for the log line and for the tests. */
export interface LabelRetirementResult {
  ran: boolean;
  /** Accounts that carried the legacy `mitviste` label and now hold `user`. */
  retired: number;
  backup: string | null;
}

/**
 * S5b: retire the legacy `mitviste` label (`user_version` 5 -> 6). Since S5 nothing reads the role
 * to decide a right; the label was kept for one release only so that a rollback to v2.36.0 lost
 * nothing. Order: backup (the shared helper), then ONE `BEGIN IMMEDIATE` transaction that
 * re-reads the version under the write lock, REFUSES (throws, nothing written) when a mitviste is
 * a member of no association (rewriting the label would then strip a person of rights the
 * previous version still gave them, and the next start retries), rewrites every `mitviste` to
 * `user`, and asserts none is left. Idempotent: a file at 6 or above is left alone.
 */
export function retireMitvisteLabel(db: DatabaseInstance): LabelRetirementResult {
  const none: LabelRetirementResult = { ran: false, retired: 0, backup: null };
  const uv = readUserVersion(db);
  log.debug('label retirement: start', { userVersion: uv });
  if (uv >= LABEL_RETIREMENT_USER_VERSION) {
    return none;
  }
  if (uv < MEMBERSHIP_CATCHUP_USER_VERSION) {
    log.error(
      'label retirement refused: the membership catch-up has not completed; the label stays until it does',
      { userVersion: uv }
    );
    return none;
  }
  const backup = backupBeforeMigration(db, BACKUP_PREFIX, 'label retirement');
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const result = inTransaction(db, () => {
    if (readUserVersion(db) >= LABEL_RETIREMENT_USER_VERSION) {
      log.info('label retirement: another process completed it first');
      return { ...none };
    }
    const unmembered = count(
      `SELECT COUNT(*) AS n FROM users u WHERE u.role = 'mitviste'
         AND NOT EXISTS (SELECT 1 FROM association_members m WHERE m.id_user = u.id_user)`
    );
    if (unmembered !== 0) {
      log.error('label retirement refused: a mitviste belongs to no association, nothing written', {
        unmembered,
      });
      throw new Error(`label retirement: ${unmembered} mitvistes belong to no association`);
    }
    const retired = db
      .prepare("UPDATE users SET role = 'user' WHERE role = 'mitviste'")
      .run().changes;
    const left = count("SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'");
    if (left !== 0) {
      log.error('label retirement: a mitviste is left, rolled back', { left });
      throw new Error(`label retirement: ${left} mitvistes left`);
    }
    db.exec(`PRAGMA user_version = ${LABEL_RETIREMENT_USER_VERSION}`);
    return { ran: true, retired, backup };
  });
  if (result.ran) {
    log.info('label retirement done', result);
  } else {
    log.info('label retirement: another process did it first, nothing done');
  }
  return result;
}
