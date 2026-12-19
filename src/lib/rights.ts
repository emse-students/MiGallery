/**
 * The rights an association member can hold, as the client and the server both name them. Pure
 * data and one predicate, so a page and a route ask the same question in the same words. The
 * database half (who holds what, on which album) is `#lib/db/memberships.ts`.
 */

/** The six rights of an association member, in the order the admin page lists them. */
export const MEMBER_RIGHTS = [
  'upload',
  'manage_albums',
  'publish_outside',
  'moderate',
  'manage_members',
  'see_all',
] as const;
export type MemberRight = (typeof MEMBER_RIGHTS)[number];

/** True for a right this gallery defines. */
export function isMemberRight(value: unknown): value is MemberRight {
  return typeof value === 'string' && (MEMBER_RIGHTS as readonly string[]).includes(value);
}

/**
 * The column of `association_members` that stores a right. A fixed map, never built from input:
 * the column name goes into SQL.
 */
export const RIGHT_COLUMN: Record<MemberRight, string> = {
  upload: 'can_upload',
  manage_albums: 'can_manage_albums',
  publish_outside: 'can_publish_outside',
  moderate: 'can_moderate',
  manage_members: 'can_manage_members',
  see_all: 'can_see_all',
};

/** What a page needs of the rights a session holds: the list the layout sends. */
export function holdsRight(rights: readonly string[] | null | undefined, right: MemberRight) {
  return Array.isArray(rights) && rights.includes(right);
}

/**
 * The platform admin test, ONE place and lower-cased as the old album rule read the role
 * (`(role || 'user').toLowerCase()`), so a stored `Admin` is not a regression. Pure, so the
 * read-only production check (`scripts/access-aggregates.ts`) asks it too.
 */
export function isPlatformAdmin(role: string | null | undefined): boolean {
  return (role || 'user').toLowerCase() === 'admin';
}
