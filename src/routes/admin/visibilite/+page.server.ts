import type { PageServerLoad } from './$types';
import { requireAdminPage } from '#lib/server/auth.ts';
import { summarize, visibilityReport } from '#lib/server/admin-visibility.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-visibilite');

/** S1: who may open each album, read only. Nothing here writes. */
export const load: PageServerLoad = ({ locals, cookies, url }) => {
  requireAdminPage({ locals, cookies }, url);
  const rows = visibilityReport();
  log.debug('visibility page', { albums: rows.length });
  return { rows, summary: summarize(rows) };
};
