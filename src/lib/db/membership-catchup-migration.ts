import { backupBeforeMigration, readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { ALBUM_OWNERS_USER_VERSION } from '#lib/db/album-owner-migration.ts';
import { MITV_ASSOCIATION_ID, MITVISTE_RIGHTS } from '#lib/db/association-migration.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-membership-catchup');

/** `PRAGMA user_version` this migration moves the file to. */
export const MEMBERSHIP_CATCHUP_USER_VERSION = 5;

/** The name prefix of the pre-catch-up backup: exactly one such file is kept. */
const BACKUP_PREFIX = 'migallery_pre_membership_catchup_';

/** The result of the migration, for the log line and for the tests. */
export interface MembershipCatchupResult {
  ran: boolean;
  /** Accounts that hold the `mitviste` role when it ran. */
  mitvistes: number;
  /** Of those, the ones that had no membership yet and received the MiTV one. */
  caughtUp: number;
  backup: string | null;
}

/**
 * S5: the access predicates read memberships, so every `mitviste` must hold one (`user_version` 4 ->
 * 5). It ONLY ADDS rows: the role is NOT touched (rolling back to the previous version, which reads
 * the role, then leaves every former mitviste exactly as they were; the role is retired by the next
 * slice, see docs/wiki/governance.md). Order: backup (the helper of S3 and S4), then ONE `BEGIN
 * IMMEDIATE` transaction that re-reads the version under the write lock and gives the MiTV
 * membership, with the rights the role reached, to every `mitviste` who is a member of NO
 * association (a role change made between the S3 seed and this start was never mirrored; a
 * membership that exists keeps its rights as the admin left them), then ASSERTS that every
 * mitviste belongs to an association. A mismatch, or a missing MiTV, rolls everything back, version
 * included, and the next start retries.
 */
export function catchUpMitvisteMemberships(db: DatabaseInstance): MembershipCatchupResult {
  const none: MembershipCatchupResult = { ran: false, mitvistes: 0, caughtUp: 0, backup: null };
  const uv = readUserVersion(db);
  log.debug('membership catch-up: start', { userVersion: uv });
  if (uv >= MEMBERSHIP_CATCHUP_USER_VERSION) {
    return none;
  }
  if (uv < ALBUM_OWNERS_USER_VERSION) {
    // The readers are fail-closed in this state (no owner row, no member right): say so loudly.
    log.error(
      'membership catch-up refused: the album owner backfill has not completed; members have no staff rights until it does',
      { userVersion: uv }
    );
    return none;
  }
  const backup = backupBeforeMigration(db, BACKUP_PREFIX, 'membership catch-up');
  const count = (sql: string, ...args: string[]) =>
    (db.prepare(sql).get(...args) as { n: number }).n;
  const result = inTransaction(db, () => {
    if (readUserVersion(db) >= MEMBERSHIP_CATCHUP_USER_VERSION) {
      log.info('membership catch-up: another process completed it first');
      return { ...none };
    }
    if (count('SELECT COUNT(*) AS n FROM associations WHERE id = ?', MITV_ASSOCIATION_ID) !== 1) {
      log.error('membership catch-up: the MiTV association is missing, rolled back');
      throw new Error('membership catch-up: the MiTV association is missing');
    }
    const mitvistes = count("SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'");
    const caughtUp = db
      .prepare(
        `INSERT INTO association_members
           (association_id, id_user, can_upload, can_manage_albums, can_publish_outside,
            can_moderate, can_manage_members, can_see_all, created_at)
         SELECT ?, id_user, ?, ?, ?, ?, ?, ?, ? FROM users
          WHERE role = 'mitviste'
            AND NOT EXISTS (SELECT 1 FROM association_members m WHERE m.id_user = users.id_user)`
      )
      .run(
        MITV_ASSOCIATION_ID,
        MITVISTE_RIGHTS.can_upload,
        MITVISTE_RIGHTS.can_manage_albums,
        MITVISTE_RIGHTS.can_publish_outside,
        MITVISTE_RIGHTS.can_moderate,
        MITVISTE_RIGHTS.can_manage_members,
        MITVISTE_RIGHTS.can_see_all,
        Date.now()
      ).changes;
    if (caughtUp > 0) {
      log.warn('mitvistes without a membership received the MiTV one', { caughtUp });
    }
    const unmembered = count(
      `SELECT COUNT(*) AS n FROM users u WHERE u.role = 'mitviste'
         AND NOT EXISTS (SELECT 1 FROM association_members m WHERE m.id_user = u.id_user)`
    );
    if (unmembered !== 0) {
      log.error('membership catch-up: a mitviste has no membership, rolled back', { unmembered });
      throw new Error(`membership catch-up: ${unmembered} mitvistes have no membership`);
    }
    db.exec(`PRAGMA user_version = ${MEMBERSHIP_CATCHUP_USER_VERSION}`);
    return { ran: true, mitvistes, caughtUp, backup };
  });
  if (result.ran) {
    log.info('membership catch-up done', result);
  } else {
    log.info('membership catch-up: another process did it first, nothing done');
  }
  return result;
}
