import type { PageServerLoad } from './$types';
import { requireAdminPage } from '#lib/server/auth.ts';
import { summarize, visibilityReport } from '#lib/server/admin-visibility.ts';
import { filterAlbums, parseVisibilityFilter } from '#lib/admin/visibility-filter.ts';
import { paginate, parsePage } from '#lib/admin/paging.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-visibilite');

/**
 * S1: who may open each album, read only. Nothing here writes. The page carries the five counts of
 * the WHOLE catalogue and one page of the albums a search and a filter keep, never every album.
 */
export const load: PageServerLoad = ({ locals, cookies, url }) => {
  requireAdminPage({ locals, cookies }, url);
  const all = visibilityReport();
  const q = (url.searchParams.get('q') ?? '').trim();
  const filter = parseVisibilityFilter(url.searchParams.get('f'));
  const paged = paginate(filterAlbums(all, { q, filter }), parsePage(url.searchParams.get('page')));
  log.debug('visibility page', { albums: all.length, kept: paged.total, filter, page: paged.page });
  const { items, ...paging } = paged;
  return { rows: items, paging, summary: summarize(all), q, filter };
};
