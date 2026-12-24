import { readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { SELECTION_ROWS_USER_VERSION } from '#lib/db/selection-rows-migration.ts';
import { PROMO_BACK_DEFAULT } from '#lib/association-audience.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-audience-defaults-migration');

/** `PRAGMA user_version` this migration moves the file to. */
export const AUDIENCE_DEFAULTS_USER_VERSION = 12;

/**
 * The seed (owner, 2026-12-24): MiTV shows its albums to ICM, MiProd to ISMIN. Keyed by the
 * association NAME compared in lower case, trimmed, without spaces (SQL and JS strip the same: the space character) (an id is a slug the admin's typing made); an association
 * of another name, or one that does not exist yet, gets no row and the admin sets it on
 * "Associations". The window is the relative one (N to N-3), so the seed holds no year: it is the
 * promos at school whenever it is read.
 */
export const AUDIENCE_SEED: ReadonlyArray<{ name: string; formations: string[] }> = [
  { name: 'mitv', formations: ['ICM'] },
  { name: 'miprod', formations: ['ISMIN'] },
];

/**
 * The association default audiences, `user_version` 11 -> 12. Purely additive: `schema.sql`
 * (`CREATE TABLE IF NOT EXISTS`, run at every start) creates the empty table, an older server
 * ignores it, and no access answer reads it, so no pre-migration backup is taken (like the notice
 * tables). Inside one `BEGIN IMMEDIATE` transaction it asserts the table is there, seeds the rows
 * of {@link AUDIENCE_SEED} for the associations that exist (`INSERT OR IGNORE`: a row an admin
 * already wrote is never overwritten) and only then moves the version. Idempotent; it does not run
 * below 11. Returns whether it ran.
 */
export function addAudienceDefaults(db: DatabaseInstance): boolean {
  const uv = readUserVersion(db);
  log.debug('audience defaults migration: start', { userVersion: uv });
  if (uv < SELECTION_ROWS_USER_VERSION) {
    log.error(
      'audience defaults migration refused: the selection rows migration has not completed',
      {
        userVersion: uv,
      }
    );
    return false;
  }
  if (uv >= AUDIENCE_DEFAULTS_USER_VERSION) {
    return false;
  }
  return inTransaction(db, () => {
    if (readUserVersion(db) >= AUDIENCE_DEFAULTS_USER_VERSION) {
      log.info('audience defaults migration: another process completed it first');
      return false;
    }
    if (
      !db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'association_audience_defaults'"
        )
        .get()
    ) {
      log.error('audience defaults migration: table missing, not versioned');
      throw new Error('association_audience_defaults is missing');
    }
    const insert = db.prepare(
      `INSERT OR IGNORE INTO association_audience_defaults
         (association_id, formations, promo_back, updated_at) VALUES (?, ?, ?, ?)`
    );
    let seeded = 0;
    for (const entry of AUDIENCE_SEED) {
      const found = db
        .prepare(
          "SELECT id FROM associations WHERE lower(replace(trim(name), ' ', '')) = ? ORDER BY id LIMIT 1"
        )
        .get(entry.name.toLowerCase().replace(/ /g, '')) as { id: string } | undefined;
      if (!found) {
        // An expected seed that found nobody: say so, the admin then sets the default by hand.
        log.warn(
          'audience defaults migration: seed association not found by name, nothing seeded',
          {
            name: entry.name,
          }
        );
        continue;
      }
      seeded += insert.run(
        found.id,
        JSON.stringify(entry.formations),
        PROMO_BACK_DEFAULT,
        Date.now()
      ).changes;
    }
    db.exec(`PRAGMA user_version = ${AUDIENCE_DEFAULTS_USER_VERSION}`);
    log.info('audience defaults migration done', { seeded });
    return true;
  });
}
