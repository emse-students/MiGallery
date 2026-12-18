import type { PageServerLoad } from './$types';
import { requireAdminPage } from '#lib/server/auth.ts';
import { getDatabase } from '#lib/db/database.ts';
import { associationNamesByUser } from '#lib/db/memberships.ts';
import { faceStatus } from '#lib/server/face-photos.ts';
import { createLogger } from '#lib/server/logger.ts';
import { homonymIdHints } from '#lib/admin-homonyms.ts';
import { filterMembers, parseRoleFilter, roleCounts } from '#lib/admin/member-list.ts';
import { paginate, parsePage } from '#lib/admin/paging.ts';
import type { UserRow } from '#lib/types/api.ts';

const log = createLogger('admin-users');

/**
 * The member list: one page of the members a search and a role keep (the whole table used to ride in
 * the page: 569 rows, 18.5k DOM nodes). Each row says whether face matching is on for the member
 * (lot A6) - a yes or no, never a person id, a count of faces or a reference - and carries its
 * homonym hint, computed over every match so two namesakes on different pages are still told apart.
 */
export const load: PageServerLoad = ({ locals, cookies, url }) => {
  const admin = requireAdminPage({ locals, cookies }, url);

  const db = getDatabase();
  const all = db
    .prepare(
      `SELECT id_user, name, first_name, last_name, role, promo, formation
			 FROM users
			 ORDER BY role, promo DESC, name`
    )
    .all() as Array<Omit<UserRow, 'photos_id'>>;

  const q = (url.searchParams.get('q') ?? '').trim();
  const role = parseRoleFilter(url.searchParams.get('role'));
  const kept = filterMembers(all, { q, role });
  const hints = homonymIdHints(kept);
  const { items, ...paging } = paginate(kept, parsePage(url.searchParams.get('page')));
  log.debug('member list', { members: all.length, kept: kept.length, role, page: paging.page });

  const associations = associationNamesByUser();
  const users = items.map((row) => ({
    ...row,
    // Where the role used to say it: the associations they belong to (their rights are theirs).
    associations: associations.get(row.id_user) ?? [],
    face_enrolled: faceStatus(db, row.id_user).enrolled,
    homonym_hint: hints.get(row.id_user) ?? null,
  }));

  return { users, paging, q, role, counts: roleCounts(all), currentUserId: admin.id_user };
};
