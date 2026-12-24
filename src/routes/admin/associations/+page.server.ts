import type { PageServerLoad } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { requireAdminPage } from '#lib/server/auth.ts';
import {
  listAssociationMembers,
  listAssociationTabs,
} from '#lib/server/association-member-list.ts';
import { getAudienceDefault, knownFormations } from '#lib/server/association-audience.ts';
import { parsePage } from '#lib/admin/paging.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-associations');

/**
 * S4, "Associations": one tab per association (members and albums counted), and for the chosen one
 * (`?a=`, default the first) one page of its members, filtered by `?q=` and cut by `?page=`. The page
 * never carries the list of every account: the person to add is typed into the picker, which asks
 * `/api/admin/users/search`. The writes go through `/api/admin/associations[/id/members]` (admin
 * only); this load only reads.
 */
export const load: PageServerLoad = ({ locals, cookies, url }) => {
  requireAdminPage({ locals, cookies }, url);
  const db = getDatabase();
  const associations = listAssociationTabs(db);
  const wanted = url.searchParams.get('a');
  const current = associations.find((a) => a.id === wanted) ?? associations[0] ?? null;
  if (wanted && current?.id !== wanted) {
    log.warn('admin associations: unknown association asked, first one shown', { wanted });
  }
  const q = (url.searchParams.get('q') ?? '').trim();
  const list = current
    ? listAssociationMembers(db, current.id, { q, page: parsePage(url.searchParams.get('page')) })
    : null;
  log.debug('associations page loaded', {
    associations: associations.length,
    current: current?.id ?? null,
    members: list?.total ?? 0,
  });
  return {
    associations,
    current,
    members: list?.rows ?? [],
    paging: list?.paging ?? { page: 1, pages: 1, total: 0, size: 50 },
    memberTotal: list?.total ?? 0,
    q,
    // The default audience of the chosen association, and the formations its picker offers.
    audience: current ? getAudienceDefault(db, current.id) : null,
    formations: knownFormations(db),
  };
};
