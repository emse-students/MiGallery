import type { PageServerLoad } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { explainAlbumAccess, type AlbumAccessAnswer, type AlbumViewer } from '#lib/albums.ts';
import { isStaffRole } from '#lib/roles.ts';
import { requireAdminPage } from '#lib/server/auth.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-view-as');

/** The value of `?u=` that means "nobody signed in". */
const VISITOR = 'visitor';

export interface ViewAsRow extends AlbumAccessAnswer {
  /** The album shows in the member's album list: the real listing's rule (`visible` and access; staff see all). */
  listed: boolean;
  id: string;
  name: string;
  visibility: string;
}

/**
 * S2, "Voir en tant que": the albums a member (or a visitor) may open, with the rule that says so.
 *
 * A READ-ONLY SIMULATION: it asks the one album rule (`explainAlbumAccess`, as the listing does,
 * `listing: true`) for each album with the member's role, formation and promo, and never touches the
 * admin's session - no cookie, no impersonation row, no write. The rare real impersonation stays at
 * `/admin/login-as`. The share link of an unlisted album is never presented, so an unlisted album
 * shows as closed to a member who was not handed its link, which is what they would see.
 */
export const load: PageServerLoad = ({ locals, cookies, url }) => {
  requireAdminPage({ locals, cookies }, url);
  const db = getDatabase();
  const members = db
    .prepare('SELECT id_user, name, role, promo, formation FROM users ORDER BY name COLLATE NOCASE')
    .all() as Array<{
    id_user: string;
    name: string;
    role: string | null;
    promo: number | null;
    formation: string | null;
  }>;

  const wanted = url.searchParams.get('u');
  if (!wanted) {
    return { members: members.map(({ id_user, name }) => ({ id_user, name })), result: null };
  }
  let viewer: AlbumViewer | null = null;
  let label = '';
  if (wanted !== VISITOR) {
    const member = members.find((u) => u.id_user === wanted);
    if (!member) {
      log.warn('view-as asked for an unknown member', { wanted });
      return {
        members: members.map(({ id_user, name }) => ({ id_user, name })),
        result: { unknown: true as const },
      };
    }
    viewer = member;
    label = member.name;
  }
  const albums = db
    .prepare(
      "SELECT id, name, visibility, visible FROM albums WHERE name != 'PhotoCV' ORDER BY name COLLATE NOCASE"
    )
    .all() as Array<{
    id: string;
    name: string;
    visibility: string | null;
    visible: number | null;
  }>;
  // The same predicate as GET /api/albums: staff see every album, a member only the ones that are
  // `visible` AND that the rule lets them list.
  const staff = isStaffRole(viewer?.role);
  const rows: ViewAsRow[] = albums.map((a) => {
    const answer = explainAlbumAccess(viewer, a, { listing: true });
    return {
      id: a.id,
      name: a.name,
      visibility: a.visibility ?? '',
      ...answer,
      listed: answer.allowed && (staff || Boolean(a.visible)),
    };
  });
  log.info('admin viewed the albums as a member (read only)', {
    as: viewer ? viewer.id_user : VISITOR,
    open: rows.filter((r) => r.allowed).length,
  });
  return {
    members: members.map(({ id_user, name }) => ({ id_user, name })),
    result: { unknown: false as const, as: wanted, label, rows },
  };
};
