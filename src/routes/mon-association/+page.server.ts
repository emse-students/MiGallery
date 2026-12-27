import { ordinaryAlbumSql } from '#lib/server/system-album-guard.ts';
import type { PageServerLoad } from './$types';
import { error, redirect } from '@sveltejs/kit';
import { getDatabase } from '#lib/db/database.ts';
import { getCurrentUser } from '#lib/server/auth.ts';
import { loginBounceTarget } from '#lib/auth-redirect.ts';
import { isAlbumListed } from '#lib/albums.ts';
import { parsePage } from '#lib/admin/paging.ts';
import { managedAssociations, managerRightsIn } from '#lib/server/association-managers.ts';
import {
  listAssociationMembers,
  listAssociationTabs,
} from '#lib/server/association-member-list.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('mon-association');

/**
 * "Mon association": the page of a member holding `manage_members`. Signed out goes to the login,
 * a signed-in account that manages no association gets 403 (never a redirect that hides why). The
 * association is chosen by `?a=` (default: the first they manage); its members are filtered by `?q=`
 * and paged by `?page=`, so a reload or a shared address shows the same page. The person to add is
 * typed into the picker (`/api/admin/users/search`), never listed here. The writes go through
 * `/api/associations/[id]/members`; this load only reads.
 */
export const load: PageServerLoad = ({ locals, cookies, url }) => {
  const user = getCurrentUser({ locals, cookies });
  if (!user) {
    throw redirect(303, loginBounceTarget(url.pathname + url.search));
  }
  const db = getDatabase();
  const managed = managedAssociations(db, user);
  if (managed.length === 0) {
    log.warn('my association refused: the account manages none', { viewer: user.id_user });
    throw error(403, 'Association manager required');
  }
  const wanted = url.searchParams.get('a');
  const current = managed.find((a) => a.id === wanted) ?? managed[0];
  if (wanted && current.id !== wanted) {
    log.warn('my association: unknown or unmanaged association asked, first one shown', {
      viewer: user.id_user,
      wanted,
    });
  }
  // The switcher's tiles carry member counts only: an album count would tell a manager without
  // `see_all` how many private or hidden albums exist.
  const managedIds = new Set(managed.map((a) => a.id));
  const tabs = listAssociationTabs(db)
    .filter((a) => managedIds.has(a.id))
    .map(({ id, name, city, members }) => ({ id, name, city, members }));
  const ceiling = managerRightsIn(db, user, current.id);
  const q = (url.searchParams.get('q') ?? '').trim();
  const list = listAssociationMembers(db, current.id, {
    q,
    page: parsePage(url.searchParams.get('page')),
  });
  // Only the albums the manager can open and see listed (the one album rule): a manager without
  // `see_all` must not learn the name or date of a private or hidden album. No count of the others.
  const albums = (
    db
      .prepare(
        `SELECT a.id, a.name, a.date, a.visibility, a.visible FROM albums a
           JOIN album_owners o ON o.album_id = a.id
          WHERE o.association_id = ? AND ${ordinaryAlbumSql('a.id')} ORDER BY a.date DESC, a.name COLLATE NOCASE`
      )
      .all(current.id) as Array<{
      id: string;
      name: string;
      date: string | null;
      visibility: string | null;
      visible: number;
    }>
  )
    .filter((a) => isAlbumListed(user, a))
    .map(({ id, name, date }) => ({ id, name, date }));
  log.debug('my association loaded', {
    viewer: user.id_user,
    association: current.id,
    members: list.total,
    albums: albums.length,
  });
  return {
    managed: tabs,
    current,
    ceiling,
    members: list.rows,
    paging: list.paging,
    memberTotal: list.total,
    albums,
    q,
  };
};
