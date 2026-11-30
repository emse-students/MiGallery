import { json } from '@sveltejs/kit';
import { internalErrorResponse } from '#lib/server/route-errors.ts';

import { ensureError } from '#lib/ts-utils.ts';
import type { RequestHandler } from './$types';
import { createApiKey, listApiKeys } from '#lib/db/api-keys.ts';
import { requireScope } from '#lib/server/permissions.ts';

import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-api-keys');
export const GET: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  try {
    const rows = listApiKeys();
    return json({ success: true, keys: rows });
  } catch (e: unknown) {
    const err = ensureError(e);
    log.error('GET /api/admin/api-keys error', err);
    return internalErrorResponse('/api/admin/api-keys', err);
  }
};

export const POST: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  try {
    const body = (await event.request.json()) as { label?: string; scopes?: string[] };
    const { label, scopes } = body;
    const { id, rawKey } = createApiKey(label, Array.isArray(scopes) ? scopes : undefined);
    return json({ success: true, id, rawKey });
  } catch (e: unknown) {
    const err = ensureError(e);
    log.error('POST /api/admin/api-keys error', err);
    return internalErrorResponse('/api/admin/api-keys', err);
  }
};
