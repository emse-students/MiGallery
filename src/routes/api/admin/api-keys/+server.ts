import { json } from '@sveltejs/kit';
import { internalErrorResponse } from '#lib/server/route-errors.ts';

import { ensureError } from '#lib/ts-utils.ts';
import type { RequestHandler } from './$types';
import { createApiKey, isAlbumScope, listApiKeys, scopeRefusal } from '#lib/db/api-keys.ts';
import { getDatabase } from '#lib/db/database.ts';
import { logEvent } from '#lib/server/logs.ts';
import { expiryOf } from '#lib/server/api-key-input.ts';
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
    return internalErrorResponse(log, 'GET /api/admin/api-keys error', err);
  }
};

export const POST: RequestHandler = async (event) => {
  const auth = await requireScope(event, 'admin');
  try {
    const body = (await event.request.json()) as {
      label?: string;
      scopes?: string[];
      albumScope?: unknown;
      albumIds?: unknown;
      expiresInDays?: unknown;
    };
    const { label } = body;
    const scopes = Array.isArray(body.scopes) ? body.scopes : undefined;
    if (
      body.albumScope !== undefined &&
      body.albumScope !== null &&
      !isAlbumScope(body.albumScope)
    ) {
      return json({ error: 'albumScope is open, list, preview or avatars' }, { status: 400 });
    }
    const albumScope = isAlbumScope(body.albumScope) ? body.albumScope : null;
    const albumIds = Array.isArray(body.albumIds) ? body.albumIds.map(String) : [];
    const refusal = scopeRefusal(scopes ?? [], albumScope, albumIds);
    if (refusal) {
      log.warn('api key creation refused', { refusal });
      return json({ error: refusal }, { status: 400 });
    }
    const known = getDatabase().prepare('SELECT 1 FROM albums WHERE id = ?');
    if (albumIds.some((albumId) => !known.get(albumId))) {
      return json({ error: 'A listed album is not one this gallery holds' }, { status: 400 });
    }
    const expiry = expiryOf(body.expiresInDays);
    if (expiry === 'invalid') {
      return json(
        { error: 'expiresInDays is a whole number of days from 1 to 3650' },
        { status: 400 }
      );
    }
    // The owner is the admin who made the key: the session's account, never a body field.
    const ownerId = auth.user?.id_user ?? (auth.apiKey ? `key:${auth.apiKey.id}` : null);
    const { id, rawKey } = createApiKey(label, scopes, {
      ownerId,
      expiresAt: expiry,
      albumScope,
      albumIds,
    });
    await logEvent(event, 'create', 'api_key', String(id), {
      label: label ?? null,
      scopes: scopes ?? [],
      albumScope,
      albums: albumIds.length,
      expires_at: expiry,
    });
    return json({ success: true, id, rawKey });
  } catch (e: unknown) {
    const err = ensureError(e);
    return internalErrorResponse(log, 'POST /api/admin/api-keys error', err);
  }
};
