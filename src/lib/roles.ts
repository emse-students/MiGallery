/**
 * The PLATFORM roles of an account: `admin` or `user`. What an association member may do is not a
 * role: it is the rights of their membership (`#lib/rights.ts`, `#lib/db/memberships.ts`). Since S5
 * the `mitviste` role no longer exists: the migration to `user_version` 5 turned every one into a
 * `user` holding a MiTV membership, and the admin gives rights on `/admin/associations`.
 */

/**
 * True for an administrator only. The role an impersonation is judged on: starting one, and keeping
 * one alive (`resolveSession` drops it once the real account is no longer an admin).
 */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === 'admin';
}

/** The roles an account may hold, in the order the admin list offers them. */
export const USER_ROLES = ['user', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** True for a role this gallery defines. */
export function isKnownRole(role: unknown): role is UserRole {
  return typeof role === 'string' && (USER_ROLES as readonly string[]).includes(role);
}

/** The role a page or a session carries: a stored value this gallery does not define is `user`. */
export function normalizeRole(role: string | null | undefined): UserRole {
  return isKnownRole(role) ? role : 'user';
}
