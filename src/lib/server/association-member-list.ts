import { ordinaryAlbumSql } from '#lib/server/system-album-guard.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { MEMBER_RIGHTS } from '#lib/association-rights.ts';
import { fuzzySearch } from '#lib/fuzzy.ts';
import { paginate, type Paged } from '#lib/admin/paging.ts';
import type { PersonOption } from '#lib/person-search.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('association-member-list');

/** A member of an association as the member table draws it: the person and the six rights (0 or 1). */
export type MemberListRow = PersonOption & Record<(typeof MEMBER_RIGHTS)[number], number>;

/** One page of an association's members and how many it holds before and after the search. */
export interface MemberListPage {
  rows: MemberListRow[];
  paging: Omit<Paged<MemberListRow>, 'items'>;
  /** Members of the association, whatever the search. */
  total: number;
}

/**
 * The members of one association, filtered by a search text (best match first, the way every admin
 * list searches) and cut into pages of 50 on the server. The table of the platform admin and the
 * manager's "Mon association" page read this ONE function, so the two lists cannot drift.
 */
export function listAssociationMembers(
  db: DatabaseInstance,
  associationId: string,
  query: { q: string; page: number }
): MemberListPage {
  const all = db
    .prepare(
      `SELECT u.id_user, u.name, u.first_name, u.last_name, u.promo, u.formation, u.campus,
              ${MEMBER_RIGHTS.map((r) => `m.${r}`).join(', ')}
         FROM association_members m JOIN users u ON u.id_user = m.id_user
        WHERE m.association_id = ? ORDER BY u.name COLLATE NOCASE, u.id_user`
    )
    .all(associationId) as MemberListRow[];
  const kept = fuzzySearch(all, query.q, (u) =>
    [u.name, u.first_name, u.last_name, u.formation, u.promo != null ? String(u.promo) : '']
      .filter(Boolean)
      .join(' ')
  );
  const { items, ...paging } = paginate(kept, query.page);
  log.debug('association members listed', {
    associationId,
    total: all.length,
    kept: kept.length,
    page: paging.page,
  });
  return { rows: items, paging, total: all.length };
}

/** An association with the two counts its tab shows. */
export interface AssociationTab {
  id: string;
  name: string;
  city: string | null;
  members: number;
  albums: number;
}

/** Every association with its member and album counts, by name: the tabs of the admin page. */
export function listAssociationTabs(db: DatabaseInstance): AssociationTab[] {
  return db
    .prepare(
      `SELECT a.id, a.name, a.city,
              (SELECT COUNT(*) FROM association_members m WHERE m.association_id = a.id) AS members,
              (SELECT COUNT(*) FROM album_owners o WHERE o.association_id = a.id AND ${ordinaryAlbumSql('o.album_id')}) AS albums
         FROM associations a ORDER BY a.name COLLATE NOCASE, a.id`
    )
    .all() as AssociationTab[];
}
