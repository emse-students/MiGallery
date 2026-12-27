import { ordinaryAlbumSql } from '#lib/server/system-album-guard.ts';
import type { PageServerLoad } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { associationNamesOf } from '#lib/db/memberships.ts';
import {
  effectiveVisibility,
  explainAlbumAccess,
  isAlbumListed,
  type AlbumViewer,
} from '#lib/albums.ts';
import { requireAdminPage } from '#lib/server/auth.ts';
import { createLogger } from '#lib/server/logger.ts';
import { paginate, parsePage } from '#lib/admin/paging.ts';
import {
  filterViewAs,
  parseViewAsShow,
  summarizeViewAs,
  type ViewAsRow,
} from '#lib/admin/view-as.ts';

const log = createLogger('admin-view-as');

/** The path segment that means "nobody signed in". */
const VISITOR = 'visitor';

/**
 * A member's page: what they can open ("view as"), a READ-ONLY SIMULATION. It asks the one album rule
 * (`explainAlbumAccess`, as the listing does, `listing: true`) for each album with the member's role,
 * formation and promo, and never touches the admin's session - no cookie, no impersonation row, no
 * write. The rare real impersonation stays at `/admin/login-as`. An unlisted album shows closed to a
 * member who was not handed its link, which is what they would see. The page carries the counts of
 * every album and one page of the albums a search and a filter keep.
 */
export const load: PageServerLoad = ({ locals, cookies, url, params }) => {
  requireAdminPage({ locals, cookies }, url);
  const db = getDatabase();
  let viewer: AlbumViewer | null = null;
  let member: {
    id: string;
    name: string;
    role: string;
    promo: number | null;
    formation: string | null;
    campus: string | null;
    /** The associations they belong to: where the role used to say it. */
    associations: string[];
  } | null = null;
  if (params.id !== VISITOR) {
    const row = db
      .prepare('SELECT id_user, name, role, promo, formation, campus FROM users WHERE id_user = ?')
      .get(params.id) as
      | {
          id_user: string;
          name: string;
          role: string | null;
          promo: number | null;
          formation: string | null;
          campus: string | null;
        }
      | undefined;
    if (!row) {
      // A soft answer, not a bare 404: the old address and stale bookmarks land here, and the page
      // says "unknown member" with a way back to the list.
      log.warn('view-as asked for an unknown member', { wanted: params.id });
      const q = (url.searchParams.get('q') ?? '').trim();
      const show = parseViewAsShow(url.searchParams.get('show'));
      const { items, ...paging } = paginate([], 1);
      return {
        member: null,
        notFound: true,
        rows: items as ViewAsRow[],
        paging,
        summary: summarizeViewAs([]),
        q,
        show,
      };
    }
    viewer = row;
    member = {
      id: row.id_user,
      name: row.name,
      role: row.role ?? 'user',
      promo: row.promo,
      formation: row.formation,
      campus: row.campus,
      associations: associationNamesOf(row.id_user),
    };
  }
  const albums = db
    .prepare(
      `SELECT id, name, visibility, visible FROM albums WHERE ${ordinaryAlbumSql('id')} ORDER BY name COLLATE NOCASE`
    )
    .all() as Array<{
    id: string;
    name: string;
    visibility: string | null;
    visible: number | null;
  }>;
  const rows: ViewAsRow[] = albums.map((a) => {
    const answer = explainAlbumAccess(viewer, a, { listing: true });
    const stated = effectiveVisibility(a.visibility);
    return {
      id: a.id,
      name: a.name,
      visibility: stated === 'authenticated' || stated === 'unlisted' ? stated : 'private',
      ...answer,
      // The same predicate as GET /api/albums (`isAlbumListed`).
      listed: isAlbumListed(viewer, a),
    };
  });
  const summary = summarizeViewAs(rows);
  const q = (url.searchParams.get('q') ?? '').trim();
  const show = parseViewAsShow(url.searchParams.get('show'));
  const { items, ...paging } = paginate(
    filterViewAs(rows, { q, show }),
    parsePage(url.searchParams.get('page'))
  );
  log.info('admin viewed the albums as a member (read only)', {
    as: viewer ? viewer.id_user : VISITOR,
    open: summary.open,
  });
  return { member, notFound: false, rows: items, paging, summary, q, show };
};
