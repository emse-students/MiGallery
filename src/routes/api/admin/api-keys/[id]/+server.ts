import { json } from '@sveltejs/kit';
import { internalErrorResponse } from '#lib/server/route-errors.ts';

import type { RequestHandler } from './$types';
import { deleteApiKey } from '#lib/db/api-keys.ts';
import { requireScope } from '#lib/server/permissions.ts';

import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-api-keys-id');
export const DELETE: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  try {
    const id = Number(event.params.id);
    if (!id) {
      return json({ error: 'Not Found' }, { status: 404 });
    }

    const changes = deleteApiKey(id);
    if (changes === 0) {
      return json({ error: 'Not Found' }, { status: 404 });
    }
    return json({ success: true, changes });
  } catch (e: unknown) {
    log.error('DELETE /api/admin/api-keys/:id error', e);
    return internalErrorResponse('/api/admin/api-keys/[id]', e);
  }
};
