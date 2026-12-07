import { join } from 'node:path';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { resolveBackupDir } from '#lib/server/backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-migration-backup');

/** `PRAGMA user_version`. */
export function readUserVersion(db: DatabaseInstance): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

/** The file behind an open connection, '' for an in-memory one. */
function databaseFile(db: DatabaseInstance): string {
  const rows = db.prepare('PRAGMA database_list').all() as Array<{ name: string; file: string }>;
  return rows.find((r) => r.name === 'main')?.file ?? '';
}

/**
 * The ONE pre-migration backup every `user_version` step of the governance work takes (S3 seed, S4
 * owner backfill): a consistent copy of the database right BEFORE the attempt that runs
 * (`VACUUM INTO`, safe with a live connection), in the backups folder every backup uses
 * (`resolveBackupDir`). It is written to `<final>.tmp` and renamed only once complete, then every
 * OTHER file with the same `prefix` (an older snapshot, a leftover `.tmp` from a killed run) is
 * deleted: one file per migration, always the latest snapshot, never a truncated one. Null for an
 * in-memory database, or one with no account and no album (no data to protect). A failure throws:
 * the migration does not run without its backup, and an older good snapshot is left in place until
 * a newer one is complete. `what` names the migration in the logs.
 */
export function backupBeforeMigration(
  db: DatabaseInstance,
  prefix: string,
  what: string
): string | null {
  log.debug(`${what}: backup requested`, { prefix });
  if (!databaseFile(db)) {
    log.warn(`${what}: in-memory database, no backup taken`);
    return null;
  }
  const rows = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  if (rows('users') === 0 && rows('albums') === 0) {
    log.info(`${what}: no account and no album yet, nothing to back up`);
    return null;
  }
  const dir = resolveBackupDir();
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = join(dir, `${prefix}${stamp}.db`);
  const partial = `${target}.tmp`;
  rmSync(partial, { force: true });
  db.prepare('VACUUM INTO ?').run(partial);
  renameSync(partial, target);
  for (const f of readdirSync(dir)) {
    if (f.startsWith(prefix) && join(dir, f) !== target) {
      try {
        rmSync(join(dir, f), { force: true });
        log.info(`${what}: superseded backup file removed`, { removed: f });
      } catch (e) {
        log.warn(`${what}: could not remove an older backup file`, {
          file: f,
          error: (e as Error).message,
        });
      }
    }
  }
  log.info(`${what}: backup taken`, { target });
  return target;
}
