/**
 * Who owns an album, and how that changes (S7 co-ownership, docs/wiki/governance.md "Co-ownership").
 *
 * An album belongs to ONE OR MORE associations (`album_owners`). ALL OWNERS ARE EQUAL: a member
 * holding `manage_albums` in ANY owning association may add an association (any existing one) or
 * remove an owning one, itself included. The routes check the right (`requireAlbumRight`); this
 * module holds what is true whoever asks:
 *
 * - an album ALWAYS keeps at least one owner: removing the last one is refused with the typed
 *   {@link AlbumOwnerError} `owner_last`, checked against the live rows INSIDE the transaction, so
 *   two owners removing each other at the same moment cannot leave the album ownerless;
 * - an unknown association is refused (`owner_unknown`), never silently skipped;
 * - the change is a DELTA (add these, remove those), not a replacement of the list: an editor that
 *   opened a minute ago cannot put back an owner another one removed since.
 */
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('album-owners');

/** An association as the owner pickers name it. */
export interface OwnerAssociation {
  id: string;
  name: string;
}

/** The refusals of an owner change, as codes the route sends and the client words. */
export type AlbumOwnerErrorCode = 'owner_last' | 'owner_unknown' | 'owner_invalid';

/** A refused owner change. The route answers by `code`, never by the message. */
export class AlbumOwnerError extends Error {
  constructor(
    readonly code: AlbumOwnerErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'AlbumOwnerError';
  }
}

/** The HTTP status of each refusal. */
export const OWNER_ERROR_STATUS: Record<AlbumOwnerErrorCode, number> = {
  owner_last: 409,
  owner_unknown: 400,
  owner_invalid: 400,
};

/** What an owner change did, for the audit rows and the tests. */
export interface OwnerChange {
  added: OwnerAssociation[];
  removed: OwnerAssociation[];
}

/** The owners of one album, by name. */
export function readAlbumOwners(db: DatabaseInstance, albumId: string): OwnerAssociation[] {
  return db
    .prepare(
      `SELECT a.id AS id, a.name AS name FROM album_owners o JOIN associations a ON a.id = o.association_id
        WHERE o.album_id = ? ORDER BY a.name COLLATE NOCASE, a.id`
    )
    .all(albumId) as OwnerAssociation[];
}

/** Every association, by name: what the owner field offers. Names are not secret (they head the album list). */
export function listAllAssociations(db: DatabaseInstance): OwnerAssociation[] {
  return db
    .prepare('SELECT id, name FROM associations ORDER BY name COLLATE NOCASE, id')
    .all() as OwnerAssociation[];
}

/** A list of ids from a request body: strings only, de-duplicated; null when it is not such a list. */
export function parseAssociationIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const out = new Set<string>();
  for (const v of raw) {
    if (typeof v !== 'string' || v.trim() === '') {
      return null;
    }
    out.add(v.trim());
  }
  return [...out];
}

/**
 * Apply an owner change to an album: add the `add` associations, remove the `remove` ones. Idempotent
 * (adding an owner, or removing a non-owner, does nothing). Throws {@link AlbumOwnerError}:
 * `owner_invalid` when an id is both added and removed, `owner_unknown` when an added id names no
 * association, `owner_last` when the album would be left with no owner. Runs in one transaction (it
 * joins the caller's), so a refusal writes nothing. Returns what changed; the CALLER writes the audit rows.
 */
export function changeAlbumOwners(
  db: DatabaseInstance,
  albumId: string,
  add: readonly string[],
  remove: readonly string[]
): OwnerChange {
  log.debug('album owner change: start', { albumId, add: [...add], remove: [...remove] });
  const clash = add.find((id) => remove.includes(id));
  if (clash !== undefined) {
    log.warn('album owner change refused: the same association is added and removed', {
      albumId,
      clash,
    });
    throw new AlbumOwnerError('owner_invalid', 'an association is both added and removed');
  }
  return inTransaction(db, () => {
    const named = (id: string) =>
      db.prepare('SELECT id, name FROM associations WHERE id = ?').get(id) as
        | OwnerAssociation
        | undefined;
    const held = new Set(readAlbumOwners(db, albumId).map((o) => o.id));
    const added: OwnerAssociation[] = [];
    for (const id of add) {
      const association = named(id);
      if (!association) {
        log.warn('album owner change refused: unknown association', { albumId, id });
        throw new AlbumOwnerError('owner_unknown', `no association ${id}`);
      }
      if (!held.has(id)) {
        db.prepare(
          'INSERT INTO album_owners (album_id, association_id, created_at) VALUES (?, ?, ?)'
        ).run(albumId, id, Date.now());
        held.add(id);
        added.push(association);
      }
    }
    const removed: OwnerAssociation[] = [];
    for (const id of remove) {
      if (!held.has(id)) {
        continue;
      }
      db.prepare('DELETE FROM album_owners WHERE album_id = ? AND association_id = ?').run(
        albumId,
        id
      );
      held.delete(id);
      removed.push(named(id) ?? { id, name: id });
    }
    // The guard reads the rows as they stand AFTER the delta, under the write lock.
    if (held.size === 0) {
      log.warn('album owner change refused: it would leave the album with no owner', {
        albumId,
        remove: [...remove],
      });
      throw new AlbumOwnerError('owner_last', 'an album keeps at least one owning association');
    }
    log.info('album owners changed', {
      albumId,
      added: added.map((a) => a.id),
      removed: removed.map((a) => a.id),
    });
    return { added, removed };
  });
}
