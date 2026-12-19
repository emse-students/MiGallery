import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { memberHasRight } from '#lib/db/memberships.ts';
import { managerRightsIn } from '#lib/server/association-managers.ts';
import { requireScope } from '#lib/server/permissions.ts';
import { parsePeopleSearch, searchPeople } from '#lib/server/people-search.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('people-search-route');

/**
 * GET /api/admin/users/search?q=&exclude=&notInAssociation=&limit=: the person picker's server
 * source. Who may ask: the platform admin (session or `admin` key) and a member holding
 * `can_manage_members` somewhere (the "Mon association" page adds members). A plain member, an
 * anonymous caller and a non-admin key are refused. With `notInAssociation`, a manager may only name
 * an association they manage (otherwise the answer would tell them who belongs to another one).
 * Returns up to `limit` (default 8, at most 20) of `{ id_user, name, first_name, last_name, promo,
 * formation, campus }`; a query under two characters returns an empty list.
 */
export const GET: RequestHandler = async (event) => {
  const auth = await requireScope(event, 'write');
  const db = getDatabase();
  const search = parsePeopleSearch(event.url.searchParams);
  if (auth.viaApiKey) {
    if (auth.grantedScope !== 'admin') {
      log.warn('people search refused: the key is not an admin key');
      throw error(403, 'Admin scope required');
    }
  } else {
    if (!memberHasRight(auth.user, 'manage_members')) {
      log.warn('people search refused: the caller manages no association', {
        viewer: auth.user?.id_user ?? null,
      });
      throw error(403, 'Association manager required');
    }
    if (search.notInAssociation && !managerRightsIn(db, auth.user, search.notInAssociation)) {
      log.warn('people search refused: the caller does not manage that association', {
        viewer: auth.user?.id_user ?? null,
      });
      throw error(403, 'Association manager required');
    }
  }
  return json({ users: searchPeople(db, search) });
};
