import type { PageServerLoad } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { requireAdminPage } from '#lib/server/auth.ts';
import { MEMBER_RIGHTS } from '#lib/server/association-members.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-associations');

/**
 * S4, "Associations": every association with its members and their rights, and how many albums it
 * owns. The writes go through `/api/admin/associations/[id]/members` (admin only); this load only
 * reads.
 */
export const load: PageServerLoad = ({ locals, cookies, url }) => {
  requireAdminPage({ locals, cookies }, url);
  const db = getDatabase();
  const associations = db
    .prepare(
      `SELECT a.id, a.name, a.city,
              (SELECT COUNT(*) FROM album_owners o WHERE o.association_id = a.id) AS albums
         FROM associations a ORDER BY a.name COLLATE NOCASE`
    )
    .all() as Array<{ id: string; name: string; city: string | null; albums: number }>;
  const members = db
    .prepare(
      `SELECT m.association_id, m.id_user, u.name, ${MEMBER_RIGHTS.map((r) => `m.${r}`).join(', ')}
         FROM association_members m JOIN users u ON u.id_user = m.id_user
        ORDER BY u.name COLLATE NOCASE`
    )
    .all() as Array<Record<string, string | number>>;
  const users = db
    .prepare('SELECT id_user, name FROM users ORDER BY name COLLATE NOCASE')
    .all() as Array<{ id_user: string; name: string }>;
  log.debug('associations page loaded', { associations: associations.length });
  return {
    associations: associations.map((a) => ({
      ...a,
      members: members.filter((m) => m.association_id === a.id),
    })),
    users,
  };
};
