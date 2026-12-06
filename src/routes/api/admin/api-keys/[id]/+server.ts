import { json } from '@sveltejs/kit';
import { internalErrorResponse } from '#lib/server/route-errors.ts';

import type { RequestHandler } from './$types';
import {
  deleteApiKey,
  isAlbumScope,
  listApiKeys,
  rescopeApiKey,
  scopeRefusal,
} from '#lib/db/api-keys.ts';
import { getDatabase } from '#lib/db/database.ts';
import { expiryOf } from '#lib/server/api-key-input.ts';
import { logEvent } from '#lib/server/logs.ts';
import { requireScope } from '#lib/server/permissions.ts';

import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-api-keys-id');

/**
 * PATCH /api/admin/api-keys/[id] (admin) - rescopes a key: the albums it reads, and when it expires.
 * Body: `{ albumScope: 'open' | 'list' | 'preview' | null, albumIds?: string[], expiresInDays?: number | null }`.
 * `expiresInDays` absent KEEPS the key's expiry; `null` clears it (the explicit "no end date" choice).
 * `albumScope: null` makes the key unscoped again (it reads every album). A scoped key holds the
 * `read` scope only, and is refused otherwise.
 */
export const PATCH: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  try {
    const id = Number(event.params.id);
    const key = id ? listApiKeys().find((k) => k.id === id) : undefined;
    if (!key) {
      return json({ error: 'Not Found' }, { status: 404 });
    }
    const body = (await event.request.json()) as {
      albumScope?: unknown;
      albumIds?: unknown;
      expiresInDays?: unknown;
    };
    if (body.albumScope !== null && !isAlbumScope(body.albumScope)) {
      return json({ error: 'albumScope is open, list, preview or null' }, { status: 400 });
    }
    const albumScope = body.albumScope;
    const albumIds = Array.isArray(body.albumIds) ? body.albumIds.map(String) : [];
    const scopes = (key.scopes || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const refusal = scopeRefusal(scopes, albumScope, albumIds);
    if (refusal) {
      log.warn('api key rescope refused', { id, refusal });
      return json({ error: refusal }, { status: 400 });
    }
    const known = getDatabase().prepare('SELECT 1 FROM albums WHERE id = ?');
    if (albumIds.some((albumId) => !known.get(albumId))) {
      return json({ error: 'A listed album is not one this gallery holds' }, { status: 400 });
    }
    // No `expiresInDays` KEEPS the stored expiry; an explicit null is the "sans date de fin" choice.
    const expiry = body.expiresInDays === undefined ? undefined : expiryOf(body.expiresInDays);
    if (expiry === 'invalid') {
      return json(
        { error: 'expiresInDays is a whole number of days from 1 to 3650' },
        { status: 400 }
      );
    }
    rescopeApiKey(id, { albumScope, albumIds, expiresAt: expiry });
    await logEvent(event, 'update', 'api_key', String(id), {
      from: {
        albumScope: key.album_scope,
        albums: key.album_ids.length,
        expires_at: key.expires_at,
      },
      to: {
        albumScope,
        albums: albumIds.length,
        expires_at: expiry === undefined ? key.expires_at : expiry,
      },
    });
    return json({ success: true });
  } catch (e: unknown) {
    return internalErrorResponse(log, 'PATCH /api/admin/api-keys/:id error', e);
  }
};

export const DELETE: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  try {
    const id = Number(event.params.id);
    const key = id ? listApiKeys().find((k) => k.id === id) : undefined;
    if (!key) {
      log.warn('api key delete: not found', { id: event.params.id });
      return json({ error: 'Not Found' }, { status: 404 });
    }

    const changes = deleteApiKey(id);
    if (changes === 0) {
      return json({ error: 'Not Found' }, { status: 404 });
    }
    // The key is gone for good: the journal keeps what it was (never the secret, which is not stored).
    await logEvent(event, 'delete', 'api_key', String(id), {
      label: key.label,
      scopes: key.scopes,
      albumScope: key.album_scope,
      albums: key.album_ids.length,
      expires_at: key.expires_at,
      owner: key.owner_name,
    });
    return json({ success: true, changes });
  } catch (e: unknown) {
    return internalErrorResponse(log, 'DELETE /api/admin/api-keys/:id error', e);
  }
};
