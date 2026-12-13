import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-access-migration');

/** The column names of `table`, empty when it does not exist. */
function columnsOf(db: DatabaseInstance, table: string): string[] {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((c) => (c as { name: string }).name);
}

/**
 * The album-access upgrade (2026-12) on a database made before it. Idempotent, additive, and it
 * keeps every existing answer as it was:
 *
 * - `albums.legacy_link_open` is added, and set to 1 ONCE (when the column appears) for every
 *   album that is `unlisted` today: its bare album id is the link people already hold, and it keeps
 *   opening the album until the album is given a share token (docs/wiki/legacy-compatibility.md).
 * - a row whose visibility is NULL or empty is rewritten to `authenticated`, which is what the
 *   album pages and the listing answered for it; the code now reads a missing value as `private`,
 *   so the answer must be written down before the default is changed under it.
 * - `api_keys` gains `owner_id`, `expires_at`, `album_scope`, `last_used_at`, `last_used_kind`, `used_by` and `note`, all NULL: an existing key keeps
 *   reaching every album and shows in the admin list as "unscoped, no owner".
 */
export function upgradeAlbumAccess(db: DatabaseInstance): void {
  log.debug('album access upgrade: start');
  const albumCols = columnsOf(db, 'albums');
  if (albumCols.length > 0 && !albumCols.includes('legacy_link_open')) {
    // ONE transaction: a start that dies between the column and the flags would leave the column
    // present (so the next start never sets the flags) and every old link dead.
    const opened = inTransaction(db, () => {
      db.exec('ALTER TABLE albums ADD COLUMN legacy_link_open INTEGER NOT NULL DEFAULT 0');
      return db
        .prepare(
          "UPDATE albums SET legacy_link_open = 1 WHERE lower(trim(visibility)) = 'unlisted'"
        )
        .run().changes;
    });
    log.info('albums.legacy_link_open added: unlisted albums keep their id link', { opened });
  }

  if (albumCols.length > 0) {
    const stated = db
      .prepare(
        "UPDATE albums SET visibility = 'authenticated' WHERE visibility IS NULL OR trim(visibility) = ''"
      )
      .run().changes;
    if (stated > 0) {
      log.warn('albums without a visibility were given the one they were answering', {
        rows: stated,
        visibility: 'authenticated',
      });
    }
  }

  const keyCols = columnsOf(db, 'api_keys');
  for (const [name, type] of [
    ['owner_id', 'TEXT'],
    ['expires_at', 'INTEGER'],
    ['album_scope', 'TEXT'],
    // When a key last opened something, and the kind of reach it used (see recordKeyUse).
    ['last_used_at', 'INTEGER'],
    ['last_used_kind', 'TEXT'],
    // What the key is for, who runs it and where the secret is kept: words for the admin (notes).
    ['used_by', 'TEXT'],
    ['note', 'TEXT'],
  ] as const) {
    if (keyCols.length > 0 && !keyCols.includes(name)) {
      db.exec(`ALTER TABLE api_keys ADD COLUMN ${name} ${type}`);
      log.info('api_keys column added', { column: name });
    }
  }

  // `api_usage` rows used to be written against the first 8 characters of the key's SECRET
  // (`abcd1234...`); they now name the key's id. The old rows are redacted once (idempotent: a
  // redacted or numeric target no longer matches), because a piece of a secret has no business in a
  // log that admins read and that is exported.
  if (columnsOf(db, 'logs').length > 0) {
    const redacted = db
      .prepare(
        "UPDATE logs SET target_id = 'redacted' WHERE event_type = 'api_usage' AND target_id LIKE '%...'"
      )
      .run().changes;
    if (redacted > 0) {
      log.warn('api_usage rows held a secret prefix: redacted', { rows: redacted });
    }
  }
}
