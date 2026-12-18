import { json } from '@sveltejs/kit';

import { getDatabase } from '#lib/db/database.ts';
import type { RequestHandler } from '@sveltejs/kit';
import { mayChangeVisibility, requireAlbumRight } from '#lib/server/permissions.ts';
import { actorOf, isVisibility, syncLinksToVisibility } from '#lib/server/album-links.ts';
import { logEvent } from '#lib/server/logs.ts';
import { albumChangeDetails, readAlbumAuditState } from '#lib/server/audit-changes.ts';

import { createLogger } from '#lib/server/logger.ts';
import { internalErrorResponse } from '#lib/server/route-errors.ts';

const log = createLogger('albums-id-metadata');
/**
 * PUT /api/albums/[id]/metadata
 * Updates the local metadata of an album (name, date, location, visibility, visible)
 * Tags and authorized users are managed via the /api/albums/[id]/permissions/* endpoints
 *
 * Body: {
 *   name?: string,
 *   date?: string | null,
 *   location?: string | null,
 *   visibility?: 'private' | 'authenticated' | 'unlisted',
 *   visible?: boolean
 * }
 */
export const PUT: RequestHandler = async (event) => {
  const auth = await requireAlbumRight(event, event.params.id, 'manage_albums');
  try {
    const { id } = event.params;
    if (!id) {
      return json({ error: 'Missing album ID' }, { status: 400 });
    }

    const body = (await event.request.json()) as Record<string, unknown>;

    const name = typeof body.name === 'string' ? body.name : null;
    const date =
      typeof body.date === 'string' || body.date === null ? (body.date as string | null) : null;
    const location =
      typeof body.location === 'string' || body.location === null
        ? (body.location as string | null)
        : null;
    const visibility = typeof body.visibility === 'string' ? body.visibility : 'private';
    const visible = typeof body.visible === 'boolean' ? body.visible : true;

    if (!name || typeof name !== 'string' || !name.trim()) {
      return json({ error: 'Album name is required' }, { status: 400 });
    }
    if (!isVisibility(visibility)) {
      return json({ error: 'visibility is private, authenticated or unlisted' }, { status: 400 });
    }

    const db = getDatabase();

    const before = readAlbumAuditState(db, id);
    if (!before) {
      return json({ error: 'Album not found' }, { status: 404 });
    }
    if (!mayChangeVisibility(auth, id, before.visibility, visibility)) {
      return json({ error: 'Publishing outside the association is not allowed' }, { status: 403 });
    }

    const stmt = db.prepare(
      'UPDATE albums SET name = ?, date = ?, location = ?, visibility = ?, visible = ? WHERE id = ?'
    );
    const info = stmt.run(name.trim(), date, location, visibility, visible ? 1 : 0, id);

    if (info.changes === 0) {
      return json({ error: 'Failed to update the album' }, { status: 500 });
    }
    syncLinksToVisibility({
      albumId: id,
      before: before.visibility,
      after: visibility,
      actor: actorOf(auth),
    });

    const updated = db
      .prepare('SELECT id, name, date, location, visibility, visible FROM albums WHERE id = ?')
      .get(id);

    const after = readAlbumAuditState(db, id);
    const details = after ? albumChangeDetails(before, after) : null;
    if (details) {
      logEvent(event, 'update', 'album', id, details);
    }

    return json({
      success: true,
      album: updated,
    });
  } catch (e: unknown) {
    return internalErrorResponse(log, `Error PUT /api/albums/${event.params.id}/metadata:`, e);
  }
};
