/**
 * THE MEMBER LIST: WHICH ROWS A ROLE FILTER AND A SEARCH KEEP. Pure and shared by the server load
 * (which cuts the list into pages) and the tests, so the counts on the role chips and the rows
 * below them are one predicate.
 */
import { fuzzySearch } from '#lib/fuzzy.ts';
import { normalizeRole, USER_ROLES, type UserRole } from '#lib/roles.ts';

/** The facts the list reads from a member. */
export interface ListedMember {
  name: string;
  first_name?: string | null;
  last_name?: string | null;
  role: string | null;
  promo: number | null;
  formation?: string | null;
}

export type RoleFilter = 'all' | UserRole;

/** The `role` parameter as a known filter; anything else shows every member. */
export function parseRoleFilter(raw: string | null | undefined): RoleFilter {
  return (USER_ROLES as readonly string[]).includes(raw ?? '') ? (raw as UserRole) : 'all';
}

/** How many members each role chip holds (a role this gallery does not define counts as `user`). */
export function roleCounts(
  rows: readonly Pick<ListedMember, 'role'>[]
): Record<RoleFilter, number> {
  const counts: Record<RoleFilter, number> = { all: rows.length, user: 0, mitviste: 0, admin: 0 };
  for (const row of rows) {
    counts[normalizeRole(row.role)] += 1;
  }
  return counts;
}

/** The members a role and a search keep; with a search, best match first, otherwise the order given. */
export function filterMembers<T extends ListedMember>(
  rows: readonly T[],
  query: { q?: string | null; role?: RoleFilter }
): T[] {
  const role = query.role ?? 'all';
  const byRole = role === 'all' ? rows : rows.filter((r) => normalizeRole(r.role) === role);
  return fuzzySearch(byRole, query.q ?? '', (u) =>
    [u.name, u.first_name, u.last_name, u.formation, u.promo != null ? String(u.promo) : '']
      .filter(Boolean)
      .join(' ')
  );
}
