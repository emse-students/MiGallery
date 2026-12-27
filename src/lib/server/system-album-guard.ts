import { error } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { getDatabase } from '#lib/db/database.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('system-album-guard');

/**
 * A SYSTEM album (PhotoCV, `system_albums`) is never an ordinary album: it has `albums` and
 * `album_owners` rows only so that governance can read who runs it. Every album list, the album
 * page and the generic `/api/albums/<id>` routes exclude it through THIS file, so a new consumer
 * has one predicate to reuse and never a name to hard-code.
 */

/**
 * SQL condition (no leading AND) keeping only ordinary albums, for the album-id column `column`.
 * `column` is a trusted code literal, never user input.
 */
export function ordinaryAlbumSql(column: string): string {
  return `${column} NOT IN (SELECT id FROM system_albums)`;
}

/** Is `albumId` the durable id of a system album. */
export function isSystemAlbumId(albumId: string | null | undefined): boolean {
  if (!albumId) {
    return false;
  }
  const row = getDatabase()
    .prepare('SELECT 1 FROM system_albums WHERE id = ? LIMIT 1')
    .get(albumId);
  return Boolean(row);
}

/** Throws the 404 of an unknown album when `albumId` is a system album. */
export function refuseSystemAlbum(albumId: string | null | undefined): void {
  if (isSystemAlbumId(albumId)) {
    log.warn('ordinary album route refused: the id is a system album', { albumId });
    throw error(404, 'Album not found');
  }
}

/** The album id an `/api/albums/<id>[/...]` path names, null for any other path. */
export function albumIdOfApiPath(pathname: string): string | null {
  const match = /^\/api\/albums\/([^/]+)(?:\/|$)/.exec(pathname);
  if (!match) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Hook: every `/api/albums/<id>/...` route (read, edit, delete, visibility, permissions, share
 * link, photos, covers) answers 404 for a system album, as for an unknown one. ONE place, so a
 * route added later is covered without remembering to ask.
 */
export const systemAlbumHandler: Handle = async ({ event, resolve }) => {
  const albumId = albumIdOfApiPath(event.url.pathname);
  if (albumId && isSystemAlbumId(albumId)) {
    log.warn('API album route refused: the id is a system album', {
      albumId,
      method: event.request.method,
    });
    return new Response(JSON.stringify({ error: 'Album not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  }
  return resolve(event);
};
