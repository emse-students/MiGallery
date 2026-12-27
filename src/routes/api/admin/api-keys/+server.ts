import { ordinaryAlbumSql } from '#lib/server/system-album-guard.ts';
import { json } from '@sveltejs/kit';
import { internalErrorResponse } from '#lib/server/route-errors.ts';

import { ensureError } from '#lib/ts-utils.ts';
import type { RequestHandler } from './$types';
import { createApiKey, isAlbumScope, listApiKeys, scopeRefusal } from '#lib/db/api-keys.ts';
import { getDatabase } from '#lib/db/database.ts';
import { logEvent } from '#lib/server/logs.ts';
import {
  expiryForNewKey,
  KEY_NOTE_MAX,
  KEY_USED_BY_MAX,
  noteOf,
  parseScopes,
} from '#lib/server/api-key-input.ts';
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
      usedBy?: unknown;
      note?: unknown;
    };
    const { label } = body;
    // The scopes are an allowlist of exact names; the cap and scopeRefusal below read the PARSED list.
    const scopes = parseScopes(body.scopes);
    if (scopes === 'invalid') {
      log.warn('api key creation refused: scopes are not read, write or admin');
      return json({ error: 'scopes is a list of read, write or admin' }, { status: 400 });
    }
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
    const known = getDatabase().prepare(
      `SELECT 1 FROM albums WHERE id = ? AND ${ordinaryAlbumSql('id')}`
    );
    if (albumIds.some((albumId) => !known.get(albumId))) {
      return json({ error: 'A listed album is not one this gallery holds' }, { status: 400 });
    }
    // Absent days take the default (30 days for an admin key, a year for the others), null is
    // "jamais" (refused for an admin key): see api-key-input.ts.
    const chosen = expiryForNewKey(body.expiresInDays, (scopes ?? []).includes('admin'));
    if ('error' in chosen) {
      log.warn('api key creation refused', { refusal: chosen.error });
      return json({ error: chosen.error }, { status: 400 });
    }
    const expiry = chosen.expiresAt;
    const usedBy = noteOf(body.usedBy, KEY_USED_BY_MAX);
    const note = noteOf(body.note, KEY_NOTE_MAX);
    if (usedBy === 'invalid' || note === 'invalid') {
      return json({ error: 'usedBy and note are short texts' }, { status: 400 });
    }
    // The owner is the admin who made the key: the session's account, never a body field.
    const ownerId = auth.user?.id_user ?? (auth.apiKey ? `key:${auth.apiKey.id}` : null);
    const { id, rawKey } = createApiKey(label, scopes, {
      ownerId,
      expiresAt: expiry,
      albumScope,
      albumIds,
      usedBy: usedBy ?? null,
      note: note ?? null,
    });
    await logEvent(event, 'create', 'api_key', String(id), {
      label: label ?? null,
      scopes: scopes ?? [],
      albumScope,
      albums: albumIds.length,
      expires_at: expiry,
      used_by: usedBy ?? null,
    });
    return json({ success: true, id, rawKey });
  } catch (e: unknown) {
    const err = ensureError(e);
    return internalErrorResponse(log, 'POST /api/admin/api-keys error', err);
  }
};
