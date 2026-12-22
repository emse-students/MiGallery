import { effectiveVisibility } from '#lib/albums.ts';
import { json } from '@sveltejs/kit';

import { getDatabase } from '#lib/db/database.ts';
import type { RequestHandler } from '@sveltejs/kit';
import { requireAlbumRight } from '#lib/server/permissions.ts';
import { mayActOnAlbum } from '#lib/db/memberships.ts';
import { readCampusGrants } from '#lib/server/album-campuses.ts';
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

    const usersRows = db
      .prepare("SELECT value FROM album_permissions WHERE album_id = ? AND kind = 'user'")
      .all(id) as { value: string }[];

    const formationsRows = db
      .prepare(
        "SELECT value FROM album_permissions WHERE album_id = ? AND kind = 'formation' ORDER BY value ASC"
      )
      .all(id) as { value: string }[];

    const promosRows = db
      .prepare(
        "SELECT value FROM album_permissions WHERE album_id = ? AND kind = 'promo' ORDER BY CAST(value AS INTEGER) ASC"
      )
      .all(id) as { value: string }[];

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
      users: usersRows.map((r) => r.value),
      formations: formationsRows.map((r) => r.value),
      promos: promosRows.map((r) => Number(r.value)),
      // The campuses the album is opened to (a real access rule: everyone of that campus).
      campusAccess: readCampusGrants(db, id),
      // Co-ownership: who owns it now, and every association that may be added (all owners are equal).
      owners: readAlbumOwners(db, id),
      associations: listAllAssociations(db),
      // Opening to a whole campus asks for the right to publish beyond the association (as PATCH does).
      mayOpenToCampus: auth.viaApiKey || mayActOnAlbum(auth.user, id, 'publish_outside'),
    });
  } catch (err: unknown) {
    return internalErrorResponse(log, 'Error loading album info:', err);
  }
};
