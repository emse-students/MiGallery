import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('migration-snapshot-retention');

/** How long a pre-migration snapshot is kept: the horizon of the daily backups (10 days). */
export const MIGRATION_SNAPSHOT_MAX_AGE_MS = 10 * 24 * 60 * 60 * 1000;

/**
 * The EXACT name `backupBeforeMigration` produces: `migallery_pre_<prefix words>_<ISO stamp>.db`,
 * the stamp being an ISO time with `:` and `.` turned into `-`. An allowlist: a hand-made file
 * (`migallery_pre-fisa`, `pre-system-admin-delete-...db`, `migallery_backup_pre-wp3a_...`) never
 * matches and is never touched.
 */
export const MIGRATION_SNAPSHOT_NAME =
  /^migallery_pre_[a-z0-9_]+_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/;

/**
 * Delete the pre-migration snapshots of `dir` older than {@link MIGRATION_SNAPSHOT_MAX_AGE_MS}.
 * Each is a full copy of the database (face references, matches, consents), so a member who
 * withdraws must not stay in one forever. Called by the daily backup rotation; never throws.
 * Logs the names pruned at info, only when there are some. Returns how many went.
 */
export function pruneMigrationSnapshots(dir: string, now: number = Date.now()): number {
  log.debug('pruning old pre-migration snapshots', { dir });
  const pruned: string[] = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!MIGRATION_SNAPSHOT_NAME.test(name)) {
        continue;
      }
      const file = path.join(dir, name);
      try {
        if (now - fs.statSync(file).mtimeMs > MIGRATION_SNAPSHOT_MAX_AGE_MS) {
          fs.unlinkSync(file);
          pruned.push(name);
        }
      } catch (e) {
        log.error('a pre-migration snapshot could not be pruned', { name, error: String(e) });
      }
    }
  } catch (e) {
    log.error('the backups folder could not be listed for pruning', String(e));
    return 0;
  }
  if (pruned.length > 0) {
    log.info('old pre-migration snapshots pruned', { count: pruned.length, names: pruned });
  }
  return pruned.length;
}
