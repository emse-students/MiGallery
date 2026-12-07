import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireScope } from '#lib/server/permissions.ts';
import { readJsonBody } from '#lib/server/route-errors.ts';
import { loadTrashContext } from '#lib/server/trash-context.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-trash-context');
const MAX_IDS = 50;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * POST /api/admin/trash-context { ids: string[] } (at most 50)
 * The origin albums of trashed items and the bin's retention, for the trash page. Admin scope.
 */
export const POST: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  const { ids } = await readJsonBody<{ ids?: unknown }>(event.request);
  if (!Array.isArray(ids) || ids.length > MAX_IDS || !ids.every((i) => UUID.test(String(i)))) {
    log.warn('trash context refused: bad ids');
    throw error(400, 'ids must be at most 50 UUIDs');
  }
  return json(await loadTrashContext(event.fetch, ids as string[]));
};
