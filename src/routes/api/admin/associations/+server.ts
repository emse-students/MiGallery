import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { isCampus } from '#lib/campus.ts';
import { logEvent } from '#lib/server/logs.ts';
import { requireScope } from '#lib/server/permissions.ts';
import { createAssociation } from '#lib/server/association-members.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-associations-create');

/**
 * POST /api/admin/associations (PLATFORM ADMIN ONLY). Body `{ name, campus }`: creates an
 * association with no member, its id made from its name. Refusals are codes the page words itself:
 * 400 `name-invalid` / `campus-invalid`, 409 `association-exists`.
 */
export const POST: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  let body: { name?: unknown; campus?: unknown };
  try {
    body = (await event.request.json()) as typeof body;
  } catch (e) {
    log.warn('association create body is not JSON', (e as Error).message);
    return json({ error: 'name-invalid' }, { status: 400 });
  }
  if (typeof body.name !== 'string') {
    log.warn('association create refused: name is not a string');
    return json({ error: 'name-invalid' }, { status: 400 });
  }
  if (!isCampus(body.campus)) {
    log.warn('association create refused: unknown campus');
    return json({ error: 'campus-invalid' }, { status: 400 });
  }
  const result = createAssociation(getDatabase(), body.name, body.campus);
  if (!result.ok) {
    return json(
      { error: result.refusal },
      { status: result.refusal === 'association-exists' ? 409 : 400 }
    );
  }
  logEvent(event, 'association_created', 'association', result.id, {
    name: body.name.trim(),
    campus: body.campus,
  });
  return json({ success: true, id: result.id });
};
