import { join } from 'node:path';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { resolveBackupDir } from '#lib/server/backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-association-migration');

/** `PRAGMA user_version` this migration moves the file to. */
export const ASSOCIATIONS_USER_VERSION = 3;

/** The id of the first association, the one today's `mitviste` accounts are seeded into. */
export const MITV_ASSOCIATION_ID = 'mitv';

/**
 * The rights a seeded mitviste carries: exactly what the `mitviste` role reaches today, written
 * down as data (`isStaffRole` in roles.ts, the album rule's step 4, the write guard, the deletion
 * rule). Nothing reads them yet (S5 will), so seeding them changes no answer. `manage_members` is
 * 0: assigning roles stays with the platform admin today.
 */
export const MITVISTE_RIGHTS = {
  can_upload: 1,
  can_manage_albums: 1,
  can_publish_outside: 1,
  can_moderate: 1,
  can_manage_members: 0,
  can_see_all: 1,
} as const;

/** The result of the seed, for the log line and for the tests. */
export interface AssociationSeedResult {
  ran: boolean;
  mitvistes: number;
  members: number;
  backup: string | null;
}

/** `PRAGMA user_version`. */
function readVersion(db: DatabaseInstance): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

/** The file behind an open connection, '' for an in-memory one. */
function databaseFile(db: DatabaseInstance): string {
  const rows = db.prepare('PRAGMA database_list').all() as Array<{ name: string; file: string }>;
  return rows.find((r) => r.name === 'main')?.file ?? '';
}

/** The name prefix of the pre-seed backup: exactly one such file is kept. */
const BACKUP_PREFIX = 'migallery_pre_associations_';

/**
 * A consistent copy of the database taken right BEFORE the attempt that runs (`VACUUM INTO`, safe
 * with a live connection), in the backups folder every backup uses (`resolveBackupDir`). It is
 * written to `<final>.tmp` and renamed only once complete, then every OTHER pre-seed file (an older
 * snapshot, a leftover `.tmp` from a killed run) is deleted: one file, always the latest snapshot,
 * never a truncated one. Null for an in-memory database, or one with no account and no album (no
 * data to protect). A failure throws: the seed does not run without its backup, and an older good
 * snapshot is left in place until a newer one is complete.
 */
function backupBeforeSeed(db: DatabaseInstance): string | null {
  if (!databaseFile(db)) {
    log.warn('association seed: in-memory database, no backup taken');
    return null;
  }
  const rows = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  if (rows('users') === 0 && rows('albums') === 0) {
    log.info('association seed: no account and no album yet, nothing to back up');
    return null;
  }
  const dir = resolveBackupDir();
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = join(dir, `${BACKUP_PREFIX}${stamp}.db`);
  const partial = `${target}.tmp`;
  rmSync(partial, { force: true });
  db.prepare('VACUUM INTO ?').run(partial);
  renameSync(partial, target);
  for (const f of readdirSync(dir)) {
    if (f.startsWith(BACKUP_PREFIX) && join(dir, f) !== target) {
      try {
        rmSync(join(dir, f), { force: true });
        log.info('association seed: superseded pre-seed file removed', { removed: f });
      } catch (e) {
        log.warn('association seed: could not remove an older pre-seed file', {
          file: f,
          error: (e as Error).message,
        });
      }
    }
  }
  log.info('association seed: backup taken', { target });
  return target;
}

/**
 * S3: the association tables are created by schema.sql; this seeds MiTV as the first association
 * with today's mitvistes as its members, ONCE (`user_version` 2 -> 3). Order: backup, then one
 * transaction that inserts and ASSERTS the row counts (a mismatch rolls the whole seed back,
 * version included), so a failed seed leaves the file as it was and is retried at the next start.
 * It reads `users.role` and writes only the two new tables: no access predicate changes.
 */
export function seedAssociations(db: DatabaseInstance): AssociationSeedResult {
  const none: AssociationSeedResult = { ran: false, mitvistes: 0, members: 0, backup: null };
  const uv = readVersion(db);
  log.debug('association seed: start', { userVersion: uv });
  if (uv >= ASSOCIATIONS_USER_VERSION) {
    return none;
  }
  if (uv < ASSOCIATIONS_USER_VERSION - 1) {
    log.warn('association seed skipped: the album-permission migration has not completed', {
      userVersion: uv,
    });
    return none;
  }
  const backup = backupBeforeSeed(db);
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const result = inTransaction(db, () => {
    // Re-read under the write lock: another process starting together may have finished the seed
    // between the check above and this lock.
    if (readVersion(db) >= ASSOCIATIONS_USER_VERSION) {
      log.info('association seed: another process completed it first');
      return { ...none };
    }
    const mitvistes = count("SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'");
    db.prepare(
      'INSERT OR IGNORE INTO associations (id, name, city, created_at) VALUES (?, ?, ?, ?)'
    ).run(MITV_ASSOCIATION_ID, 'MiTV', 'Saint-Etienne', Date.now());
    db.prepare(
      `INSERT OR IGNORE INTO association_members
         (association_id, id_user, can_upload, can_manage_albums, can_publish_outside,
          can_moderate, can_manage_members, can_see_all, created_at)
       SELECT ?, id_user, ?, ?, ?, ?, ?, ?, ? FROM users WHERE role = 'mitviste'`
    ).run(
      MITV_ASSOCIATION_ID,
      MITVISTE_RIGHTS.can_upload,
      MITVISTE_RIGHTS.can_manage_albums,
      MITVISTE_RIGHTS.can_publish_outside,
      MITVISTE_RIGHTS.can_moderate,
      MITVISTE_RIGHTS.can_manage_members,
      MITVISTE_RIGHTS.can_see_all,
      Date.now()
    );
    const members = count(
      `SELECT COUNT(*) AS n FROM association_members WHERE association_id = '${MITV_ASSOCIATION_ID}'`
    );
    const associations = count('SELECT COUNT(*) AS n FROM associations');
    if (members !== mitvistes || associations < 1) {
      log.error('association seed: row counts disagree, rolled back', {
        mitvistes,
        members,
        associations,
      });
      throw new Error(
        `association seed counts disagree: ${mitvistes} mitvistes, ${members} members`
      );
    }
    db.exec(`PRAGMA user_version = ${ASSOCIATIONS_USER_VERSION}`);
    return { ran: true, mitvistes, members, backup };
  });
  if (result.ran) {
    log.info('association seed done', result);
  } else {
    log.info('association seed: another process seeded it first, nothing done');
  }
  return result;
}
