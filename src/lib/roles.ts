/**
 * The roles of an account. What an association member may do is NOT read from the role since S5: it
 * is the rights of their membership (`#lib/rights.ts`, `#lib/db/memberships.ts`). `mitviste` stays
 * stored, as a LEGACY label, for one release only so that rolling back to the previous version
 * leaves every former mitviste with the rights they had; it can no longer be given to anyone
 * (`ASSIGNABLE_ROLES`), and the next slice retires it ([governance](docs/wiki/governance.md)).
 */

/**
 * True for an administrator only. The role an impersonation is judged on: starting one, and keeping
 * one alive (`resolveSession` drops it once the real account is no longer an admin).
 */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === 'admin';
}

/** The roles an account may hold, in the order the admin list offers them. */
export const USER_ROLES = ['user', 'mitviste', 'admin'] as const;

/** The roles the admin may GIVE: `mitviste` is legacy, a member is made on /admin/associations. */
export const ASSIGNABLE_ROLES = ['user', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** True for a role this gallery defines. */
export function isKnownRole(role: unknown): role is UserRole {
  return typeof role === 'string' && (USER_ROLES as readonly string[]).includes(role);
}

/** The role a page or a session carries: a stored value this gallery does not define is `user`. */
export function normalizeRole(role: string | null | undefined): UserRole {
  return isKnownRole(role) ? role : 'user';
}

/** True for the legacy `mitviste` label: it decides nothing since S5, the admin pages only carry it. */
export function isLegacyMitviste(role: string | null | undefined): boolean {
  return role === 'mitviste';
}
