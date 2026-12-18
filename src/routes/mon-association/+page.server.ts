import type { PageServerLoad } from './$types';
import { error, redirect } from '@sveltejs/kit';
import { getDatabase } from '#lib/db/database.ts';
import { getCurrentUser } from '#lib/server/auth.ts';
import { loginBounceTarget } from '#lib/auth-redirect.ts';
import { MEMBER_RIGHTS } from '#lib/association-rights.ts';
import { isAlbumListed } from '#lib/albums.ts';
import { managedAssociations, managerRightsIn } from '#lib/server/association-managers.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('mon-association');

/** The most accounts the search shows: a short list to pick from, never a directory. */
const CANDIDATE_LIMIT = 8;
/** The shortest search that is run: a one-letter query would list half the school. */
const MIN_SEARCH_LENGTH = 2;

/**
 * "Mon association": the page of a member holding `manage_members`. Signed out goes to the login,
 * a signed-in account that manages no association gets 403 (never a redirect that hides why). The
 * association is chosen by `?a=` (default: the first they manage), the account search by `?q=`, so
 * a reload or a shared address shows the same page. The writes go through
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
  const ceiling = managerRightsIn(db, user, current.id);
  const members = db
    .prepare(
      `SELECT m.id_user, u.name, ${MEMBER_RIGHTS.map((r) => `m.${r}`).join(', ')}
         FROM association_members m JOIN users u ON u.id_user = m.id_user
        WHERE m.association_id = ? ORDER BY u.name COLLATE NOCASE`
    )
    .all(current.id) as Array<Record<string, string | number>>;
  // Only the albums the manager can open and see listed (the one album rule): a manager without
  // `see_all` must not learn the name or date of a private or hidden album. No count of the others.
  const albums = (
    db
      .prepare(
        `SELECT a.id, a.name, a.date, a.visibility, a.visible FROM albums a
           JOIN album_owners o ON o.album_id = a.id
          WHERE o.association_id = ? ORDER BY a.date DESC, a.name COLLATE NOCASE`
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
  const q = (url.searchParams.get('q') ?? '').trim();
  let candidates: Array<{ id_user: string; name: string }> = [];
  if (q.length >= MIN_SEARCH_LENGTH) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    candidates = db
      .prepare(
        `SELECT id_user, name FROM users u
          WHERE (name LIKE ? ESCAPE '\\' OR first_name LIKE ? ESCAPE '\\' OR last_name LIKE ? ESCAPE '\\')
            AND NOT EXISTS (SELECT 1 FROM association_members m
                             WHERE m.association_id = ? AND m.id_user = u.id_user)
          ORDER BY name COLLATE NOCASE LIMIT ?`
      )
      .all(like, like, like, current.id, CANDIDATE_LIMIT) as Array<{
      id_user: string;
      name: string;
    }>;
  }
  log.debug('my association loaded', {
    viewer: user.id_user,
    association: current.id,
    members: members.length,
    albums: albums.length,
    searched: q.length >= MIN_SEARCH_LENGTH,
  });
  return { managed, current, ceiling, members, albums, q, candidates };
};
