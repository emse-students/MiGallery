import { backupBeforeMigration, readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { ALBUM_OWNERS_USER_VERSION } from '#lib/db/album-owner-migration.ts';
import { MITV_ASSOCIATION_ID, MITVISTE_RIGHTS } from '#lib/db/association-migration.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-role-membership-migration');

/** `PRAGMA user_version` this migration moves the file to. */
export const ROLE_RETIRED_USER_VERSION = 5;

/** The name prefix of the pre-retirement backup: exactly one such file is kept. */
const BACKUP_PREFIX = 'migallery_pre_role_retired_';

/** The result of the migration, for the log line and for the tests. */
export interface RoleRetirementResult {
  ran: boolean;
  /** Accounts that held the `mitviste` role when it ran. */
  mitvistes: number;
  /** Of those, the ones that had no membership yet and received the MiTV one. */
  caughtUp: number;
  backup: string | null;
}

/**
 * S5: the `mitviste` role stops existing (`user_version` 4 -> 5). Access now reads memberships, so
 * the role would be a second source of truth. Order: backup (the helper of S3 and S4), then ONE
 * `BEGIN IMMEDIATE` transaction that re-reads the version under the write lock and
 * 1. gives the MiTV membership, with the rights the role reached, to every `mitviste` who is a
 *    member of NO association (the role changes made between the S3 seed and this start were never
 *    mirrored: this is where they are caught up; a membership that exists keeps its rights as the
 *    admin left them),
 * 2. turns every `mitviste` into a `user`,
 * and ASSERTS that no `mitviste` remains and that each former one belongs to an association; a
 * mismatch, or a missing MiTV, rolls everything back, version included, and the next start retries.
 */
export function retireMitvisteRole(db: DatabaseInstance): RoleRetirementResult {
  const none: RoleRetirementResult = { ran: false, mitvistes: 0, caughtUp: 0, backup: null };
  const uv = readUserVersion(db);
  log.debug('mitviste role retirement: start', { userVersion: uv });
  if (uv >= ROLE_RETIRED_USER_VERSION) {
    return none;
  }
  if (uv < ALBUM_OWNERS_USER_VERSION) {
    log.warn('mitviste role retirement skipped: the album owner backfill has not completed', {
      userVersion: uv,
    });
    return none;
  }
  const backup = backupBeforeMigration(db, BACKUP_PREFIX, 'mitviste role retirement');
  const count = (sql: string, ...args: string[]) =>
    (db.prepare(sql).get(...args) as { n: number }).n;
  const result = inTransaction(db, () => {
    if (readUserVersion(db) >= ROLE_RETIRED_USER_VERSION) {
      log.info('mitviste role retirement: another process completed it first');
      return { ...none };
    }
    if (count('SELECT COUNT(*) AS n FROM associations WHERE id = ?', MITV_ASSOCIATION_ID) !== 1) {
      log.error('mitviste role retirement: the MiTV association is missing, rolled back');
      throw new Error('mitviste role retirement: the MiTV association is missing');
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
      log.error('mitviste role retirement: a mitviste has no membership, rolled back', {
        unmembered,
      });
      throw new Error(`mitviste role retirement: ${unmembered} mitvistes have no membership`);
    }
    const turned = db
      .prepare("UPDATE users SET role = 'user' WHERE role = 'mitviste'")
      .run().changes;
    const left = count("SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'");
    if (left !== 0 || turned !== mitvistes) {
      log.error('mitviste role retirement: counts disagree, rolled back', {
        mitvistes,
        turned,
        left,
      });
      throw new Error(
        `mitviste role retirement counts disagree: ${mitvistes} mitvistes, ${turned} turned, ${left} left`
      );
    }
    db.exec(`PRAGMA user_version = ${ROLE_RETIRED_USER_VERSION}`);
    return { ran: true, mitvistes, caughtUp, backup };
  });
  if (result.ran) {
    log.info('mitviste role retirement done', result);
  } else {
    log.info('mitviste role retirement: another process did it first, nothing done');
  }
  return result;
}
