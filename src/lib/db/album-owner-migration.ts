import { backupBeforeMigration, readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { ASSOCIATIONS_USER_VERSION, MITV_ASSOCIATION_ID } from '#lib/db/association-migration.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-album-owner-migration');

/** `PRAGMA user_version` this migration moves the file to. */
export const ALBUM_OWNERS_USER_VERSION = 4;

/** The name prefix of the pre-backfill backup: exactly one such file is kept. */
const BACKUP_PREFIX = 'migallery_pre_album_owners_';

/** The result of the backfill, for the log line and for the tests. */
export interface AlbumOwnerBackfillResult {
  ran: boolean;
  albums: number;
  owners: number;
  backup: string | null;
}

/**
 * Give an album its owning association. EVERY existing album was given to MiTV by the backfill
 * (owner decision, 2026-12-07: albums have no creator column, so there is nothing finer to read);
 * a new one goes to its creator's association (`owningAssociationForNewAlbum`). `INSERT OR IGNORE`:
 * calling it twice, or for an album that already has an owner, adds nothing. Since S5 the owner is
 * what `mayActOnAlbum` reads.
 */
export function ownAlbumByDefault(
  db: DatabaseInstance,
  albumId: string,
  associationId: string = MITV_ASSOCIATION_ID
): boolean {
  // SELECT from associations: an association that does not exist adds nothing instead of failing
  // the album's creation on the foreign key (the backfill's assertion is what refuses that state).
  const added = db
    .prepare(
      `INSERT OR IGNORE INTO album_owners (album_id, association_id, created_at)
       SELECT ?, id, ? FROM associations WHERE id = ?`
    )
    .run(albumId, Date.now(), associationId).changes;
  if (added === 0) {
    log.warn('album owner not added: already owned, or the association does not exist', {
      albumId,
      associationId,
    });
  }
  log.debug('album owner assigned', { albumId, associationId, added });
  return added > 0;
}

/**
 * Throws unless `albumId` has at least one owner row. Called in the same transaction as the album's
 * creation, so a missing association (or any failed owner insert) cancels the album instead of
 * committing one that nobody but the platform admin can act on.
 */
export function assertAlbumOwned(db: DatabaseInstance, albumId: string): void {
  const owned = db.prepare('SELECT 1 FROM album_owners WHERE album_id = ? LIMIT 1').get(albumId);
  if (!owned) {
    log.error('album has no owner, creation cancelled', { albumId });
    throw new Error(`album ${albumId} has no owning association`);
  }
}

/**
 * S4: every album gets an owning association, ONCE (`user_version` 3 -> 4). Order: backup (the same
 * helper as S3: tmp + rename + prune, one file), then ONE `BEGIN IMMEDIATE` transaction that
 * re-reads the version under the write lock, assigns every album to MiTV and ASSERTS that every
 * album is owned exactly once (a mismatch, or a missing MiTV, rolls the whole backfill back,
 * version included), so a failed backfill leaves the file as it was and is retried at the next
 * start. It reads `albums` and writes only `album_owners`: no access predicate changes.
 */
export function backfillAlbumOwners(db: DatabaseInstance): AlbumOwnerBackfillResult {
  const none: AlbumOwnerBackfillResult = { ran: false, albums: 0, owners: 0, backup: null };
  const uv = readUserVersion(db);
  log.debug('album owner backfill: start', { userVersion: uv });
  if (uv >= ALBUM_OWNERS_USER_VERSION) {
    return none;
  }
  if (uv < ASSOCIATIONS_USER_VERSION) {
    log.warn('album owner backfill skipped: the association seed has not completed', {
      userVersion: uv,
    });
    return none;
  }
  const backup = backupBeforeMigration(db, BACKUP_PREFIX, 'album owner backfill');
  const count = (sql: string, ...args: string[]) =>
    (db.prepare(sql).get(...args) as { n: number }).n;
  const result = inTransaction(db, () => {
    // Re-read under the write lock: another process starting together may have finished it.
    if (readUserVersion(db) >= ALBUM_OWNERS_USER_VERSION) {
      log.info('album owner backfill: another process completed it first');
      return { ...none };
    }
    if (count('SELECT COUNT(*) AS n FROM associations WHERE id = ?', MITV_ASSOCIATION_ID) !== 1) {
      log.error('album owner backfill: the MiTV association is missing, rolled back');
      throw new Error('album owner backfill: the MiTV association is missing');
    }
    const albums = count('SELECT COUNT(*) AS n FROM albums');
    db.prepare(
      `INSERT OR IGNORE INTO album_owners (album_id, association_id, created_at)
       SELECT id, ?, ? FROM albums`
    ).run(MITV_ASSOCIATION_ID, Date.now());
    const owners = count(
      'SELECT COUNT(*) AS n FROM album_owners o JOIN albums a ON a.id = o.album_id'
    );
    const notOnce = count(
      `SELECT COUNT(*) AS n FROM albums a
        WHERE (SELECT COUNT(*) FROM album_owners o WHERE o.album_id = a.id) != 1`
    );
    if (notOnce !== 0 || owners !== albums) {
      log.error('album owner backfill: ownership counts disagree, rolled back', {
        albums,
        owners,
        notOwnedExactlyOnce: notOnce,
      });
      throw new Error(
        `album owner backfill counts disagree: ${albums} albums, ${owners} owners, ${notOnce} not owned exactly once`
      );
    }
    db.exec(`PRAGMA user_version = ${ALBUM_OWNERS_USER_VERSION}`);
    return { ran: true, albums, owners, backup };
  });
  if (result.ran) {
    log.info('album owner backfill done', result);
  } else {
    log.info('album owner backfill: another process did it first, nothing done');
  }
  return result;
}
