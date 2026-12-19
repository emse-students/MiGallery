import type { PageServerLoad } from './$types';
import { requireAdminPage } from '#lib/server/auth.ts';
import { filterMultiAlbum } from '#lib/admin/multi-album-filter.ts';
import { paginate, parsePage } from '#lib/admin/paging.ts';
import { getScanState, loadScanSnapshot } from '#lib/server/media-anomalies.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-medias');

/**
 * Only the LAST SCAN is read here, from memory or its disk snapshot: it costs no upstream request.
 * Everything else on the page (inventory, orphans) is fetched once mounted, because a slow Immich
 * must not turn the page itself into an error. The scan's multi-album list is searched and cut into
 * pages HERE (`?q=`, `?page=`), so a result of thousands of assets never rides in the page.
 */
export const load: PageServerLoad = ({ locals, cookies, url }) => {
  requireAdminPage({ locals, cookies }, url);

  const result = getScanState().result ?? loadScanSnapshot();
  const q = (url.searchParams.get('q') ?? '').trim();
  const kept = filterMultiAlbum(result?.multiAlbum ?? [], q);
  const { items, ...paging } = paginate(kept, parsePage(url.searchParams.get('page')));
  log.debug('multi-album page', { scanned: !!result, kept: kept.length, page: paging.page });

  return { multi: items, paging, q, scanned: result !== null };
};
