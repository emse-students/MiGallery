/**
 * THE USERS LIST'S TILES: which members a tile keeps and how many each tile holds. Pure and shared by
 * the server load (which cuts the list into pages) and the tests, so the count on a tile and the rows
 * under it are one predicate. A tile is one of: everyone, platform admins, one association's members,
 * or members of no association.
 */
import { normalizeRole } from '#lib/roles.ts';

/** `all`, `admin`, `none` (no association) or `assoc:<association id>`. */
export type UserFilter = 'all' | 'admin' | 'none' | `assoc:${string}`;

/** The `f` parameter as a known filter; anything else shows every member. */
export function parseUserFilter(raw: string | null | undefined): UserFilter {
  if (raw === 'admin' || raw === 'none') return raw;
  if (raw && raw.startsWith('assoc:') && raw.length > 'assoc:'.length) {
    return raw as UserFilter;
  }
  return 'all';
}

/** What the tiles read from a member: the role and the associations (by id) they belong to. */
export interface FilterableUser {
  id_user: string;
  role: string | null;
}

/** Associations of each member, by member id. */
export type Memberships = ReadonlyMap<string, readonly string[]>;

/** True when `user` belongs under `filter`. */
export function matchesUserFilter(
  user: FilterableUser,
  filter: UserFilter,
  memberships: Memberships
): boolean {
  const mine = memberships.get(user.id_user) ?? [];
  if (filter === 'all') return true;
  if (filter === 'admin') return normalizeRole(user.role) === 'admin';
  if (filter === 'none') return mine.length === 0;
  return mine.includes(filter.slice('assoc:'.length));
}

/** The members a tile keeps, in the order given. */
export function filterByUserFilter<T extends FilterableUser>(
  rows: readonly T[],
  filter: UserFilter,
  memberships: Memberships
): T[] {
  return rows.filter((row) => matchesUserFilter(row, filter, memberships));
}

/** How many members each tile holds: the fixed tiles and one count per association. */
export function userFilterCounts(
  rows: readonly FilterableUser[],
  associationIds: readonly string[],
  memberships: Memberships
): { all: number; admin: number; none: number; byAssociation: Record<string, number> } {
  const byAssociation: Record<string, number> = {};
  for (const id of associationIds) {
    byAssociation[id] = filterByUserFilter(rows, `assoc:${id}`, memberships).length;
  }
  return {
    all: rows.length,
    admin: filterByUserFilter(rows, 'admin', memberships).length,
    none: filterByUserFilter(rows, 'none', memberships).length,
    byAssociation,
  };
}
