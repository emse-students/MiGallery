import type { PageServerLoad } from './$types';
import { requireAdminPage } from '#lib/server/auth.ts';
import { getDatabase } from '#lib/db/database.ts';
import { associationNamesByUser } from '#lib/db/memberships.ts';
import { faceStatus } from '#lib/server/face-photos.ts';
import { createLogger } from '#lib/server/logger.ts';
import { homonymIdHints } from '#lib/admin-homonyms.ts';
import { filterMembers } from '#lib/admin/member-list.ts';
import { filterByUserFilter, parseUserFilter, userFilterCounts } from '#lib/admin/user-filter.ts';
import { paginate, parsePage } from '#lib/admin/paging.ts';
import type { UserRow } from '#lib/types/api.ts';

const log = createLogger('admin-users');

/**
 * The member list: one page of the members a search and a tile (`?f=`: everyone, platform admins, one
 * association, no association) keep (the whole table used to ride in the page: 569 rows, 18.5k DOM
 * nodes). Each row says whether face matching is on for the member (lot A6) - a yes or no, never a
 * person id, a count of faces or a reference - and carries its homonym hint, computed over every
 * match so two namesakes on different pages are still told apart. The tiles carry their counts.
 */
export const load: PageServerLoad = ({ locals, cookies, url }) => {
  const admin = requireAdminPage({ locals, cookies }, url);

  const db = getDatabase();
  const all = db
    .prepare(
      `SELECT id_user, name, first_name, last_name, role, promo, formation, campus
			 FROM users
			 ORDER BY role, promo DESC, name`
    )
    .all() as Array<Omit<UserRow, 'photos_id'>>;
  const associations = db
    .prepare('SELECT id, name FROM associations ORDER BY name COLLATE NOCASE, id')
    .all() as Array<{ id: string; name: string }>;
  const memberships = new Map<string, string[]>();
  for (const r of db
    .prepare('SELECT id_user, association_id FROM association_members ORDER BY association_id')
    .all() as Array<{ id_user: string; association_id: string }>) {
    memberships.set(r.id_user, [...(memberships.get(r.id_user) ?? []), r.association_id]);
  }

  const q = (url.searchParams.get('q') ?? '').trim();
  const filter = parseUserFilter(url.searchParams.get('f'));
  const kept = filterMembers(filterByUserFilter(all, filter, memberships), { q });
  const rawFilter = url.searchParams.get('f');
  if (
    filter.startsWith('assoc:') &&
    !associations.some((a) => a.id === filter.slice('assoc:'.length))
  ) {
    log.warn('admin users: unknown association filter, empty list shown', { wanted: rawFilter });
  }
  const hints = homonymIdHints(kept);
  const { items, ...paging } = paginate(kept, parsePage(url.searchParams.get('page')));
  log.debug('member list', { members: all.length, kept: kept.length, filter, page: paging.page });

  const associationNames = associationNamesByUser();
  const users = items.map((row) => ({
    ...row,
    // Where the role used to say it: the associations they belong to (their rights are theirs).
    associations: associationNames.get(row.id_user) ?? [],
    face_enrolled: faceStatus(db, row.id_user).enrolled,
    homonym_hint: hints.get(row.id_user) ?? null,
  }));

  const counts = userFilterCounts(
    all,
    associations.map((a) => a.id),
    memberships
  );
  return {
    users,
    paging,
    q,
    filter,
    counts,
    associations: associations.map((a) => ({ ...a, count: counts.byAssociation[a.id] ?? 0 })),
    currentUserId: admin.id_user,
  };
};
