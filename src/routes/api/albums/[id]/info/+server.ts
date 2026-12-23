import { effectiveVisibility } from '#lib/albums.ts';
import { json } from '@sveltejs/kit';

import { getDatabase } from '#lib/db/database.ts';
import type { RequestHandler } from '@sveltejs/kit';
import { requireAlbumRight } from '#lib/server/permissions.ts';
import { mayPublishOnAlbum } from '#lib/db/memberships.ts';
import { legacyPairView } from '#lib/album-selection.ts';
import { readSelection } from '#lib/server/album-selection.ts';
import { listAllAssociations, readAlbumOwners } from '#lib/server/album-owners.ts';

import { createLogger } from '#lib/server/logger.ts';
import { internalErrorResponse } from '#lib/server/route-errors.ts';

const log = createLogger('albums-id-info');
export const GET: RequestHandler = async (event) => {
  const { id } = event.params;
  if (!id) {
    return json({ error: 'Missing album ID' }, { status: 400 });
  }
  // The grant lists of an album are the staff's to read: the album editor is their only reader.
  // Before the try: a refusal keeps its own status, never the 500 of the catch below.
  const auth = await requireAlbumRight(event, event.params.id, 'manage_albums');
  try {
    const db = getDatabase();

    const albumRow = db
      .prepare('SELECT id, name, date, location, visibility, visible FROM albums WHERE id = ?')
      .get(id) as
      | {
          id: number;
          name: string;
          date?: string | null;
          location?: string | null;
          visibility?: string;
          visible?: boolean | number;
        }
      | undefined;

    if (!albumRow) {
      return json({ error: 'Album not found in the local database' }, { status: 404 });
    }

    const tagsRows = db
      .prepare("SELECT value FROM album_permissions WHERE album_id = ? AND kind = 'tag'")
      .all(id) as { value: string }[];

    const selection = readSelection(db, id);
    // What an editor of before the one-question model can draw: the pairs only when they are exactly
    // a formations x promos cross product (else empty lists, and a legacy write over them is refused).
    const legacyView = legacyPairView(selection) ?? { formations: [], promos: [] };

    return json({
      success: true,
      album: {
        id: albumRow.id,
        name: albumRow.name,
        date: albumRow.date || null,
        location: albumRow.location || null,
        visibility: effectiveVisibility(albumRow.visibility),
        visible: albumRow.visible,
      },
      tags: tagsRows.map((r) => r.value),
      // WHO MAY OPEN A PRIVATE ALBUM: one row each, OR between rows (a pair is formation AND promo).
      selection,
      // The same rows as the editor of before the one-question model read them: `formations` and
      // `promos` are the cross product of the stored pairs (empty when the pairs are not one, the
      // whole-formation and whole-promo rows are only in `selection`).
      users: selection.users,
      formations: legacyView.formations,
      promos: legacyView.promos,
      campusAccess: selection.campuses,
      // Co-ownership: who owns it now, and every association that may be added (all owners are equal).
      owners: readAlbumOwners(db, id),
      associations: listAllAssociations(db),
      // Opening to a whole campus asks for the right to publish beyond the association (as PATCH does).
      mayOpenToCampus: auth.viaApiKey || mayPublishOnAlbum(auth.user, id),
    });
  } catch (err: unknown) {
    return internalErrorResponse(log, 'Error loading album info:', err);
  }
};
