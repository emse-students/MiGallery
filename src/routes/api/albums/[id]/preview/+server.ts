import { effectiveVisibility } from '#lib/albums.ts';
import { env } from '#lib/server/env.ts';
import { computeCoverSignature } from '#lib/server/cover-signature.ts';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { assertImmichId } from '#lib/server/immich-id.ts';
import { requireViewerOfAlbum } from '#lib/server/album-asset-access.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('albums-id-preview');

/** The `code` of the 404 this route answers for an album the gallery does not know. */
const ALBUM_NOT_FOUND = 'album_not_found';

/** What a link-preview card says about an album, and nothing more. */
export interface AlbumPreview {
  name: string;
  date: string | null;
  location: string | null;
  visibility: string;
  /**
   * The wide cover, SIGNED (`?sig=`, cover-signature.ts): the one URL that shows a private album's
   * cover without a session. Absent when the server holds no signing key. Additive: a caller that
   * ignores it keeps the keyless `og-cover` URL, which serves `authenticated` and unlisted-by-link
   * albums as before.
   */
  coverUrl?: string;
}

/**
 * GET /api/albums/[id]/preview
 *
 * The card of an album as an unfurler draws it - name, date, place, visibility - for EVERY
 * visibility, private included. Read by Canari's link-preview service with its read-scoped key.
 *
 * It exists because `/info`, which Canari used to read, also returns the album's grant lists and
 * became the staff's in v2.23.1: a read key got a 403 and every album link in Canari lost its card.
 * The card needs none of those lists, so this route answers what it needs under the album READ
 * rule (`requireViewerOfAlbum`): a key with the `read` scope, or a session that may open the album.
 * Never the grant lists, never the photos. The covers it does not name are already public for every
 * album (`/cover`, `/og-cover`); `/og-preview` stays the anonymous variant, refusing private albums.
 *
 * @returns 200 with {@link AlbumPreview}; 400 for an id that is not an Immich id; 401 without a key
 *   or session; 403 for a key without a read scope or a member who may not open the album; 404 for
 *   an album the gallery does not know, carrying `code: 'album_not_found'`.
 */
export const GET: RequestHandler = async (event) => {
  const id = assertImmichId(event.params.id, 'album');
  await requireViewerOfAlbum(event, id, { preview: true });

  const row = getDatabase()
    .prepare('SELECT name, date, location, visibility FROM albums WHERE id = ?')
    .get(id) as
    | { name: string; date?: string | null; location?: string | null; visibility?: string | null }
    | undefined;

  if (!row) {
    // Reached by a key only: a session is answered 404 by `requireViewerOfAlbum` already.
    // The `code` is what tells a caller THIS route answered "no such album" from a 404 meaning
    // "no such route" (a MiGallery older than this file): Canari reads it, never the message.
    log.debug('album preview: unknown album', { albumId: id });
    return json({ code: ALBUM_NOT_FOUND, message: 'Album not found' }, { status: 404 });
  }

  const preview: AlbumPreview = {
    name: row.name,
    date: row.date || null,
    location: row.location || null,
    // The one default every reader applies (effectiveVisibility): an album with no stated visibility is private.
    visibility: effectiveVisibility(row.visibility),
  };
  const signingKey = env.AVATAR_SIGNING_KEY ?? '';
  if (signingKey) {
    preview.coverUrl = `${event.url.origin}/api/albums/${id}/og-cover?sig=${computeCoverSignature(signingKey, id)}`;
  }
  log.debug('album preview served', { albumId: id, visibility: preview.visibility });
  return json(preview);
};
