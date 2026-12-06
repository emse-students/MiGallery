import { m } from '#lib/paraglide/messages.js';

/**
 * The sentence that names what a role change DOES, shown before it is applied; null when it
 * touches no administrator power (member to member, mitviste to member). Granting or removing
 * `admin` is the one change that opens or closes the whole administration: the journal, the keys,
 * the database, the other members. The caller asks for a confirmation with this text and the change
 * is journaled by the route (an `update` row of the member with the `role` before and after).
 */
export function roleChangeConsequence(
  name: string,
  from: string | null | undefined,
  to: string,
  locale = 'fr'
): string | null {
  const o = { locale } as never;
  const before = from || 'user';
  if (before === to) {
    return null;
  }
  if (to === 'admin') {
    return m.adm_role_grant_admin({ name }, o);
  }
  if (before === 'admin') {
    return m.adm_role_remove_admin({ name }, o);
  }
  return null;
}
