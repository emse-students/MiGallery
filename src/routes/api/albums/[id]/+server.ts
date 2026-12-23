import { json, error } from '@sveltejs/kit';
import { ensureError } from '#lib/ts-utils.ts';
import type { ImmichAlbum } from '#lib/types/api.ts';
import type { RequestHandler } from './$types';
import { env } from '#lib/server/env.ts';
import { getDatabase } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { mayChangeVisibility, requireAlbumRight } from '#lib/server/permissions.ts';
import { actorOf, isVisibility, syncLinksToVisibility } from '#lib/server/album-links.ts';
import { DEFAULT_OWNER, mayPublishOnAlbum } from '#lib/db/memberships.ts';
import { effectiveVisibility } from '#lib/albums.ts';
import {
  readSelection,
  replaceSelection,
  selectionFromBody,
  type SelectionBody,
} from '#lib/server/album-selection.ts';
import {
  AlbumOwnerError,
  OWNER_ERROR_STATUS,
  changeAlbumOwners,
  readAlbumOwners,
  parseAssociationIds,
  type OwnerChange,
} from '#lib/server/album-owners.ts';
import { requireViewerOfAlbum } from '#lib/server/album-asset-access.ts';
import { assertImmichId } from '#lib/server/immich-id.ts';
import { logEvent } from '#lib/server/logs.ts';
import { albumChangeDetails, readAlbumAuditState } from '#lib/server/audit-changes.ts';
import { fetchAlbumAssets } from '#lib/immich/album-assets.ts';
import { getStoredCover, pruneAlbumCovers } from '#lib/server/album-cover.ts';

import { createLogger } from '#lib/server/logger.ts';
import { logRouteFailure } from '#lib/server/route-errors.ts';
import { ImmichNotConfiguredError, requireImmichBaseUrl } from '#lib/immich/not-configured.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';

const log = createLogger('albums-id');

/** A refusal decided inside the edit transaction: nothing was written, the route answers its code. */
class SelectionRefusal extends Error {
  constructor(
    readonly code: string,
    readonly status: number
  ) {
    super(code);
  }
}
const IMMICH_BASE_URL = env.IMMICH_BASE_URL;
const IMMICH_API_KEY = env.IMMICH_API_KEY ?? '';

/**
 * GET /api/albums/[id]
 * Fetches the details of an album with its assets
 *
 * Cache: Albums are cached via the /api/immich proxy
 */
export const GET: RequestHandler = async (event) => {
  const { id } = event.params;
  try {
    assertImmichId(id, 'album');
    // Immich's own record of the album: a signed-in read, on a shared link too.
    await requireViewerOfAlbum(event, id);
    const { fetch } = event;

    const res = await fetch(`${requireImmichBaseUrl()}/api/albums/${id}`, {
      signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
      headers: {
        'x-api-key': IMMICH_API_KEY,
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      const errorText = await res.text();
      throw error(res.status, `Failed to fetch album: ${errorText}`);
    }

    const album = (await res.json()) as ImmichAlbum;
    const assetList = await fetchAlbumAssets(fetch, IMMICH_BASE_URL, IMMICH_API_KEY, id);
    return json({ ...album, assets: assetList });
  } catch (e: unknown) {
    if (e instanceof ImmichNotConfiguredError) {
      throw error(503, e.message);
    }
    logRouteFailure(log, `GET /api/albums/${id}`, e);
    if (e && typeof e === 'object' && 'status' in e) {
      throw e;
    }
    throw error(500, 'Internal Server Error');
  }
};

/**
 * DELETE /api/albums/[id]
 * Deletes an album robustly:
 * 1. ALWAYS deletes from the local database (source of truth for us)
 * 2. Attempts to delete the album and its unshared assets from Immich (non-critical)
 */
export const DELETE: RequestHandler = async (event) => {
  await requireAlbumRight(event, event.params.id, 'manage_albums');
  assertImmichId(event.params.id, 'album');
  try {
    const { id } = event.params;
    const { fetch } = event;
    let immichDeleteSuccess = true;
    let immichDeleteError: string | null = null;
    let albumName: string | null = null;

    try {
      const db = getDatabase();
      // Read the cover before the row is gone: it is what tells us which
      // cached image just lost its last reference.
      const cover = id ? getStoredCover(id) : null;
      // The name too: once the row is gone the audit row is the only place left that says it.
      albumName =
        (
          db.prepare('SELECT name FROM albums WHERE id = ?').get(id) as
            | { name?: string }
            | undefined
        )?.name ?? null;
      db.prepare('DELETE FROM albums WHERE id = ?').run(id);
      db.prepare('DELETE FROM album_permissions WHERE album_id = ?').run(id);
      if (id) {
        pruneAlbumCovers(id, cover?.assetId);
      }
    } catch (dbErr: unknown) {
      log.error('Error deleting album from local DB:', dbErr);
      throw error(500, 'Failed to delete album from database');
    }

    if (!IMMICH_BASE_URL) {
      log.warn('IMMICH_BASE_URL not configured, skipping Immich deletion');
    } else {
      try {
        const res = await fetch(`${IMMICH_BASE_URL}/api/albums/${id}`, {
          signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
          method: 'DELETE',
          headers: {
            'x-api-key': IMMICH_API_KEY,
          },
        });

        if (!res.ok) {
          const errorText = await res.text();
          immichDeleteSuccess = false;
          immichDeleteError = errorText;
          log.warn(`Immich deletion failed for album ${id}: ${errorText}`);
        }
      } catch (immichErr: unknown) {
        const err = ensureError(immichErr);
        immichDeleteSuccess = false;
        immichDeleteError = err.message;
        log.warn('Error deleting album from Immich:', err);
      }
    }

    // The album's photos are NOT deleted with it: the dialog promises they stay in the library,
    // and a photo in no album keeps its owning association (S6c, owner decision 2026-12-18).
    // Deleting a photo is the `moderate` right's, which deleting an album does not require.

    try {
      await logEvent(event, 'delete', 'album', event.params.id, {
        name: albumName,
        immichDeleted: immichDeleteSuccess,
        immichError: immichDeleteError,
      });
    } catch (logErr) {
      log.warn('logEvent failed (albums DELETE):', logErr);
    }

    return json({
      success: true,
      localDbDeleted: true,
      immichDeleted: immichDeleteSuccess,
      immichError: immichDeleteError,
    });
  } catch (e: unknown) {
    logRouteFailure(log, `DELETE /api/albums/${event.params.id}`, e);
    if (e && typeof e === 'object' && 'status' in e) {
      throw e;
    }
    throw error(500, 'Internal Server Error');
  }
};

/**
 * PATCH /api/albums/[id]
 * Updates the local metadata of an album in the database
 * (date, location, visibility, visible, tags, who may open it)
 *
 * Immich albums and our database are independent (linked only by ID)
 *
 * Body: {
 *   name?: string,
 *   date?: string | null,
 *   location?: string | null,
 *   visibility?: 'private' | 'authenticated' | 'unlisted',
 *   visible?: boolean,
 *   selection?: { campuses?, formations?, promos?, pairs?: {formation, promo}[], users? }, // who may open a private album (replaces the whole selection)
 *   formations?: string[], promos?: number[], // legacy: with each other, the cross product, stored as pair rows
 *   tags?: string[], // legacy support
 *   allowedUsers?: string[], // legacy: named people
 *   campusAccess?: string[], // the campuses the album is opened to; ADDING one needs publish_outside
 *   ownersAdd?: string[], // associations to add as co-owners (any existing association)
 *   ownersRemove?: string[] // owning associations to remove (never the last one)
 * }
 *
 * Owners: ALL OWNERS ARE EQUAL. Whoever may edit the album (`manage_albums` in ANY owning association,
 * a key with `write`, the platform admin) may add any association or remove an owning one, their
 * own included; a delta, not a list. Refusals `owner_last` (409), `owner_unknown`, `owner_invalid`
 * (400), nothing written. Each change writes an `album_owner_added` / `album_owner_removed` row.
 *
 * Refusals: `selection_invalid`, `grants_half_pair` (legacy fields, creation only), `campus_invalid`, `grants_need_private` (400: ADDING a campus
 * grant to a non-private album), `campus_needs_publish` (403), `selection_inexpressible` (409: the legacy
 * `formations` + `promos` fields cannot describe the stored pair rows; send `selection`).
 */
export const PATCH: RequestHandler = async (event) => {
  const auth = await requireAlbumRight(event, event.params.id, 'manage_albums');
  try {
    const { id } = event.params;
    const body = (await event.request.json()) as {
      name?: string;
      date?: string | null;
      location?: string | null;
      visibility?: 'private' | 'authenticated' | 'unlisted';
      visible?: boolean;
      formations?: unknown;
      promos?: unknown;
      tags?: unknown;
      allowedUsers?: unknown;
      campusAccess?: unknown;
      selection?: unknown;
      ownersAdd?: unknown;
      ownersRemove?: unknown;
    };
    const { name, date, location, visibility, visible, tags } = body;
    const ownersAdd = body.ownersAdd === undefined ? [] : parseAssociationIds(body.ownersAdd);
    const ownersRemove =
      body.ownersRemove === undefined ? [] : parseAssociationIds(body.ownersRemove);
    if (ownersAdd === null || ownersRemove === null) {
      log.warn('album update refused: owners are not lists of ids', { albumId: id });
      return json({ error: 'owner_invalid' }, { status: 400 });
    }

    if (visibility !== undefined && !isVisibility(visibility)) {
      throw error(400, 'visibility is private, authenticated or unlisted');
    }

    const db = getDatabase();

    // Read BEFORE the write: the audit row says what each field was, not only what it became.
    const before = readAlbumAuditState(db, id);
    if (!before) {
      throw error(404, 'Album not found in the local database');
    }
    // A KEY changing owners must leave MiTV (the only association a key owns an album in) an owner:
    // the creation rule, on edit too. (A key limited to some albums never gets here: `requireScope`
    // refuses a scoped key on a route that does not apply its scope, default deny.)
    if (auth.apiKey && (ownersAdd.length > 0 || ownersRemove.length > 0)) {
      const after = new Set(readAlbumOwners(db, id).map((o) => o.id));
      ownersAdd.forEach((o) => after.add(o));
      ownersRemove.forEach((o) => after.delete(o));
      if (!after.has(DEFAULT_OWNER)) {
        log.warn('owner change refused: a key may not leave an album without MiTV', {
          albumId: id,
          key: auth.apiKey.id,
        });
        return json({ error: 'owner_key_needs_mitv' }, { status: 403 });
      }
    }
    if (visibility !== undefined && !mayChangeVisibility(auth, id, before.visibility, visibility)) {
      throw error(403, 'Publishing outside the association is not allowed');
    }
    // ALL the local rows of the edit (the album row, tags, the selection and the owners) commit together or not at all. There is no Immich call in this
    // route, so nothing has to run between them. The share links join the same transaction.
    let ownerChange: OwnerChange = { added: [], removed: [] };
    try {
      inTransaction(db, () => {
        // Who may open the album is read and judged INSIDE the write lock: the legacy fields are
        // compared with the rows as they are now, not as they were a moment ago.
        const stored = readSelection(db, id);
        const read = selectionFromBody(body as SelectionBody, stored);
        if (!read.ok) {
          log.warn('album update refused: the selection is not usable', {
            albumId: id,
            code: read.code,
          });
          throw new SelectionRefusal(
            read.code,
            read.code === 'selection_inexpressible' ? 409 : 400
          );
        }
        const selection = read.selection;
        // Opening an album to a whole campus is wider than the promos: ADDING a campus grant asks for
        // the right to publish beyond the association (removing one, or saving the stored list back as
        // the editor does, asks for nothing more). A key with `write` and the platform admin pass.
        if (selection !== undefined) {
          const held = new Set<string>(stored.campuses);
          const adding = selection.campuses.filter((c) => !held.has(c));
          // A campus grant only means something on a private album (as on creation): ADDING one to an
          // album that is, or becomes, non-private is refused. Re-saving the stored list and removing
          // stay accepted, because the editor sends the stored lists whatever the visibility.
          if (
            adding.length > 0 &&
            effectiveVisibility(visibility ?? before.visibility) !== 'private'
          ) {
            log.warn('campus grant refused: the album is not private', { albumId: id, adding });
            throw new SelectionRefusal('grants_need_private', 400);
          }
          if (adding.length > 0 && !auth.viaApiKey && !mayPublishOnAlbum(auth.user, id)) {
            log.warn('campus grant refused: the member may not publish outside the association', {
              viewer: auth.user?.id_user ?? null,
              albumId: id,
              adding,
            });
            throw new SelectionRefusal('campus_needs_publish', 403);
          }
        }
        // The owners first: a refusal (the last owner, an unknown association) writes nothing at all.
        if (ownersAdd.length > 0 || ownersRemove.length > 0) {
          ownerChange = changeAlbumOwners(db, id, ownersAdd, ownersRemove);
          // The journal rows commit WITH the change (same connection, the transaction is re-entrant):
          // a change never exists without its trace, nor a trace without its change.
          for (const a of ownerChange.added) {
            logEvent(event, 'album_owner_added', 'album', id, {
              associationId: a.id,
              name: a.name,
            });
          }
          for (const a of ownerChange.removed) {
            logEvent(event, 'album_owner_removed', 'album', id, {
              associationId: a.id,
              name: a.name,
            });
          }
        }
        if (
          name !== undefined ||
          date !== undefined ||
          location !== undefined ||
          visibility !== undefined ||
          visible !== undefined
        ) {
          const updates: string[] = [];
          const values: unknown[] = [];

          if (name !== undefined) {
            updates.push('name = ?');
            values.push(name);
          }
          if (date !== undefined) {
            updates.push('date = ?');
            values.push(date);
          }
          if (location !== undefined) {
            updates.push('location = ?');
            values.push(location);
          }
          if (visibility !== undefined) {
            updates.push('visibility = ?');
            values.push(visibility);
          }
          if (visible !== undefined) {
            updates.push('visible = ?');
            values.push(visible ? 1 : 0);
          }

          if (updates.length > 0) {
            values.push(id); // For the WHERE clause
            const stmt = db.prepare(`UPDATE albums SET ${updates.join(', ')} WHERE id = ?`);
            stmt.run(...values);
          }
        }

        if (selection !== undefined) {
          replaceSelection(db, id, selection);
        }

        if (tags && Array.isArray(tags)) {
          const existingTags = db
            .prepare("SELECT value FROM album_permissions WHERE album_id = ? AND kind = 'tag'")
            .all(id) as { value: string }[];
          const existingTagNames = existingTags.map((t) => t.value);

          const tagsToAdd = tags.filter((t) => !existingTagNames.includes(t));
          for (const tag of tagsToAdd) {
            db.prepare(
              "INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'tag', ?)"
            ).run(id, tag);
          }

          const tagsToRemove = existingTagNames.filter((t) => !tags.includes(t));
          for (const tag of tagsToRemove) {
            db.prepare(
              "DELETE FROM album_permissions WHERE album_id = ? AND kind = 'tag' AND value = ?"
            ).run(id, tag);
          }
        }

        // The share links move in the SAME transaction as the visibility (they join it): both commit
        // or neither, so an album never leaves `unlisted` with its tokens still live.
        if (visibility !== undefined) {
          syncLinksToVisibility({
            albumId: id,
            before: before.visibility,
            after: visibility,
            actor: actorOf(auth),
          });
        }
      });
    } catch (changeErr) {
      if (changeErr instanceof SelectionRefusal) {
        return json({ error: changeErr.code }, { status: changeErr.status });
      }
      if (changeErr instanceof AlbumOwnerError) {
        return json({ error: changeErr.code }, { status: OWNER_ERROR_STATUS[changeErr.code] });
      }
      throw changeErr;
    }
    const updated = db
      .prepare('SELECT id, name, date, location, visibility, visible FROM albums WHERE id = ?')
      .get(id);

    try {
      const after = readAlbumAuditState(db, id);
      const details = after ? albumChangeDetails(before, after) : null;
      if (details) {
        await logEvent(event, 'update', 'album', id, details);
      }
    } catch (logErr) {
      log.warn('logEvent failed (albums PATCH):', logErr);
    }

    return json({
      success: true,
      album: updated,
    });
  } catch (e: unknown) {
    logRouteFailure(log, `PATCH /api/albums/${event.params.id}`, e);
    if (e && typeof e === 'object' && 'status' in e) {
      throw e;
    }
    throw error(500, 'Internal Server Error');
  }
};
