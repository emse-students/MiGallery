import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { logEvent } from '#lib/server/logs.ts';
import { requireScope } from '#lib/server/permissions.ts';
import { parseAudienceDefault } from '#lib/association-audience.ts';
import { getAudienceDefault, setAudienceDefault } from '#lib/server/association-audience.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-association-audience');

/** GET /api/admin/associations/[id]/audience (PLATFORM ADMIN ONLY): `{ formations, promoBack }`. */
export const GET: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  return json({ success: true, ...getAudienceDefault(getDatabase(), event.params.id) });
};

/**
 * PUT /api/admin/associations/[id]/audience (PLATFORM ADMIN ONLY). Body `{ formations: string[],
 * promoBack: 0..8 }`: replaces the association's default audience. Refusals are codes the page
 * words itself: 400 `audience-invalid`, 404 `association-unknown`.
 */
export const PUT: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  let raw: unknown;
  try {
    raw = await event.request.json();
  } catch (e) {
    log.warn('audience default body is not JSON', (e as Error).message);
    return json({ error: 'audience-invalid' }, { status: 400 });
  }
  const audience = parseAudienceDefault(raw);
  if (!audience) {
    log.warn('audience default refused: invalid shape');
    return json({ error: 'audience-invalid' }, { status: 400 });
  }
  const result = setAudienceDefault(getDatabase(), event.params.id, audience);
  if (!result.ok) {
    return json({ error: result.refusal }, { status: 404 });
  }
  logEvent(event, 'association_audience_set', 'association', event.params.id, {
    formations: audience.formations,
    promoBack: audience.promoBack,
  });
  return json({ success: true, ...result.audience });
};
