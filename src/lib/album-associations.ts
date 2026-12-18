import type { DatabaseInstance } from '#lib/db/database.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('album-associations');

/** An association as the album list names it. */
export interface AlbumAssociation {
  id: string;
  name: string;
}

/**
 * The owning associations of every album, keyed by album id (an album may have several owners, the
 * S7 co-ownership), each list in a stable order. One query for the whole list page.
 */
export function ownersByAlbum(db: DatabaseInstance): Map<string, AlbumAssociation[]> {
  const out = new Map<string, AlbumAssociation[]>();
  const rows = db
    .prepare(
      `SELECT o.album_id AS album_id, a.id AS id, a.name AS name
         FROM album_owners o JOIN associations a ON a.id = o.association_id
        ORDER BY a.name COLLATE NOCASE, a.id`
    )
    .all() as Array<{ album_id: string; id: string; name: string }>;
  for (const r of rows) {
    out.set(r.album_id, [...(out.get(r.album_id) ?? []), { id: r.id, name: r.name }]);
  }
  return out;
}

/** The distinct associations that own at least one of `owned`, by name. */
export function associationsOwning(owned: readonly AlbumAssociation[][]): AlbumAssociation[] {
  const byId = new Map<string, AlbumAssociation>();
  for (const list of owned) {
    for (const a of list) {
      byId.set(a.id, a);
    }
  }
  return [...byId.values()].sort(
    (x, y) => x.name.localeCompare(y.name) || x.id.localeCompare(y.id)
  );
}

/**
 * The association filter of the address (`?asso=<id>`): the id when it names one of `available`,
 * null otherwise. The filter exists only with two or more associations; with fewer, or for an id
 * nobody owns an album under, every album shows (an unknown id is logged, never an error page).
 */
export function parseAssociationFilter(
  raw: string | null | undefined,
  available: readonly AlbumAssociation[]
): string | null {
  if (!raw || available.length < 2) {
    return null;
  }
  if (available.some((a) => a.id === raw)) {
    return raw;
  }
  log.warn('album list: unknown association filter ignored', { raw });
  return null;
}
