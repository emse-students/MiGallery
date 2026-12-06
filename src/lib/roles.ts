/**
 * The roles that run the gallery. One predicate, so the server guards that reserve a change to the
 * staff (`requireStaff`, the proxy's deletion rule) cannot drift apart.
 */

/**
 * True for an administrator only. The role an impersonation is judged on: starting one, and keeping
 * one alive (`resolveSession` drops it once the real account is no longer an admin).
 */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === 'admin';
}

/** True for an administrator or a mitviste. */
export function isStaffRole(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'mitviste';
}

/** The roles an account may hold, in the order the admin list offers them. */
export const USER_ROLES = ['user', 'mitviste', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** True for a role this gallery defines. */
export function isKnownRole(role: unknown): role is UserRole {
  return typeof role === 'string' && (USER_ROLES as readonly string[]).includes(role);
}

/** The role a page or a session carries: a stored value this gallery does not define is `user`. */
export function normalizeRole(role: string | null | undefined): UserRole {
  return isKnownRole(role) ? role : 'user';
}
