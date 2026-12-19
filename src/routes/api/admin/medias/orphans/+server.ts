import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireScope } from '#lib/server/permissions.ts';
import { getOrphanPage } from '#lib/server/media-anomalies.ts';

/**
 * GET /api/admin/medias/orphans?cursor=C
 *
 * One page (100) of assets that belong to no album, straight from upstream - no cache, because an
 * orphan stops being one the moment someone files it. `cursor` is the opaque `nextCursor` of the
 * previous answer (absent: the first page); Immich v4 has no page numbers and no total, so the
 * page shows "previous / next" and never a count of pages.
 */
export const GET: RequestHandler = async (event) => {
  await requireScope(event, 'admin');

  const raw = event.url.searchParams.get('cursor');
  if (raw !== null && (raw.length === 0 || raw.length > 512)) {
    throw error(400, 'cursor must be the cursor of a previous answer');
  }

  return json(await getOrphanPage(event.fetch, raw));
};
