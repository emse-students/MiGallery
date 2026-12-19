import { json, error as svelteError } from '@sveltejs/kit';
import type { ImmichAlbum, AlbumRow } from '#lib/types/api.ts';
import type { RequestHandler } from './$types';
import { env } from '#lib/server/env.ts';
import { assertAlbumOwned, ownAlbumByDefault } from '#lib/db/album-owner-migration.ts';
import { resolveNewAlbumOwner } from '#lib/db/memberships.ts';
import { getDatabase } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { logEvent } from '#lib/server/logs.ts';
import { requireScope, requireRight } from '#lib/server/permissions.ts';
import { ensureError } from '#lib/ts-utils.ts';
import { isAlbumListed } from '#lib/albums.ts';
import { keyMayReadAlbum } from '#lib/server/key-album-scope.ts';
import { actorOf, isVisibility, syncLinksToVisibility } from '#lib/server/album-links.ts';
import { parseCampusList } from '#lib/campus.ts';
import {
  defaultCampusForAssociation,
  replaceAlbumCampuses,
  replaceCampusGrants,
} from '#lib/server/album-campuses.ts';

import { createLogger } from '#lib/server/logger.ts';
import { logRouteFailure } from '#lib/server/route-errors.ts';
import { ImmichNotConfiguredError, requireImmichBaseUrl } from '#lib/immich/not-configured.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';

const log = createLogger('albums');
const IMMICH_API_KEY = env.IMMICH_API_KEY ?? '';

function normalizePromos(values: unknown[] | undefined): number[] {
  if (!Array.isArray(values)) {
    return [];
  }
  const out = new Set<number>();
  for (const value of values) {
    const n = typeof value === 'number' ? value : Number.parseInt(String(value), 10);
    if (Number.isFinite(n)) {
      out.add(n);
    }
  }
  return [...out].sort((a, b) => a - b);
}

function extractPromoYearsFromLegacyTags(tags: string[]): number[] {
  const out = new Set<number>();
  for (const rawTag of tags) {
    const match = String(rawTag)
      .trim()
      .match(/^promo\s+(\d{4})$/i);
    if (match) {
      out.add(Number.parseInt(match[1], 10));
    }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * GET /api/albums
 * Fetches the list of albums from the local database (not directly from Immich)
 * Only albums registered in MiGallery are returned
 */
export const GET: RequestHandler = async (event) => {
  const auth = await requireScope(event, 'read', { allowScopedKey: true });
  const grant = auth.apiKey;
  if (grant && (grant.albumScope === 'preview' || grant.albumScope === 'avatars')) {
    // Never an empty 200: a key that reads no album is told so.
    log.warn('album list refused: this key reads no album list', {
      key: grant.id,
      scope: grant.albumScope,
    });
    throw svelteError(403, `This key is scoped to ${grant.albumScope}`);
  }
  // An unscoped key sees every album; a scoped key sees what its scope names; a session sees the
  // ones the albums page lists for it (`isAlbumListed`: members who see all included).
  const all = grant ? grant.albumScope === null : false;

  try {
    const db = getDatabase();
    const albums = db
      .prepare("SELECT * FROM albums WHERE name != 'PhotoCV' ORDER BY date DESC, name ASC")
      .all() as AlbumRow[];

    const listed = all
      ? albums
      : grant
        ? albums.filter((album) => keyMayReadAlbum(grant, album).allowed)
        : albums.filter((album) => isAlbumListed(auth.user, album));

    const formattedAlbums = listed.map((album) => ({
      id: album.id,
      albumName: album.name,
      description: album.location || '',
      createdAt: album.date || '',
      updatedAt: album.date || '',
      assetCount: 0, // Not available from the local database
      date: album.date,
      location: album.location,
      visibility: album.visibility,
      visible: album.visible,
    }));

    return json(formattedAlbums);
  } catch (err: unknown) {
    const e = ensureError(err);
    log.error('Error in /api/albums GET:', e);
    throw svelteError(500, e.message);
  }
};

/**
 * POST /api/albums
 * Creates a new album in Immich and in the local database
 *
 * Body: {
 *   albumName: string,
 *   date?: string,
 *   location?: string,
 *   visibility?: 'private' | 'authenticated' | 'unlisted',
 *   visible?: boolean,
 *   formations?: string[],
 *   promos?: number[],
 *   tags?: string[], // legacy support
 *   allowedUsers?: string[],
 *   associationId?: string, // the owning association (the wizard's step 2); default: the creator's first
 *   campuses?: string[], // the campus LABEL (metadata, grants nothing); default: the association's campus
 *   campusAccess?: string[] // opens the album to every member of these campuses (private only; needs publish_outside)
 * }
 *
 * Refusals carry `{ error: <code> }`: `grants_need_private`, `grants_half_pair`, `owner_invalid` (400);
 * `owner_unknown` (400, admin only); `owner_no_right`, `owner_not_offered`, `owner_cannot_publish` (403);
 * `campus_invalid`, `campus_label_required` (400); `campus_needs_publish` (403: a campus grant is wider than
 * the association, so it asks for the same right as publishing beyond it).
 */
export const POST: RequestHandler = async (event) => {
  const auth = await requireRight(event, 'manage_albums');

  try {
    const body = (await event.request.json()) as {
      albumName?: string;
      date?: string | null;
      location?: string | null;
      visibility?: 'private' | 'authenticated' | 'unlisted';
      visible?: boolean;
      formations?: string[];
      promos?: number[];
      tags?: string[];
      allowedUsers?: string[];
      associationId?: string | null;
      campuses?: unknown;
      campusAccess?: unknown;
    };
    const {
      albumName,
      date,
      location,
      visibility = 'private',
      visible = true,
      formations = [],
      promos = [],
      tags = [],
      allowedUsers = [],
      associationId: requestedOwner = null,
      campuses: rawLabels,
      campusAccess: rawAccess = [],
    } = body;

    const normalizedFormations = [
      ...new Set(formations.map((f) => String(f).trim()).filter(Boolean)),
    ];
    const normalizedPromos = normalizePromos([...promos, ...extractPromoYearsFromLegacyTags(tags)]);

    if (!albumName || typeof albumName !== 'string') {
      throw svelteError(400, 'albumName is required');
    }
    if (!isVisibility(visibility)) {
      throw svelteError(400, 'visibility is private, authenticated or unlisted');
    }
    // Grants only mean something on a private album, and the album rule opens it only to a
    // formation AND a promo together: refuse what the creation wizard can never send, with a
    // code the client words, before Immich is asked.
    const campusAccess = parseCampusList(rawAccess);
    if (campusAccess === null) {
      log.warn('album creation refused: unknown campus in campusAccess');
      return json({ error: 'campus_invalid' }, { status: 400 });
    }
    let labels = null as ReturnType<typeof parseCampusList>;
    if (rawLabels !== undefined) {
      labels = parseCampusList(rawLabels);
      if (labels === null) {
        log.warn('album creation refused: unknown campus in campuses');
        return json({ error: 'campus_invalid' }, { status: 400 });
      }
      if (labels.length === 0) {
        log.warn('album creation refused: no campus label');
        return json({ error: 'campus_label_required' }, { status: 400 });
      }
    }
    const hasGrants =
      normalizedFormations.length > 0 ||
      normalizedPromos.length > 0 ||
      allowedUsers.length > 0 ||
      campusAccess.length > 0;
    if (visibility !== 'private' && hasGrants) {
      log.warn('album creation refused: grants on a non-private album', { visibility });
      return json({ error: 'grants_need_private' }, { status: 400 });
    }
    if (normalizedFormations.length > 0 !== normalizedPromos.length > 0) {
      log.warn('album creation refused: a formation without a promo, or the reverse', {
        formations: normalizedFormations.length,
        promos: normalizedPromos.length,
      });
      return json({ error: 'grants_half_pair' }, { status: 400 });
    }
    // Before Immich is asked: creation never does what editing the same album would refuse. A
    // member who may not publish beyond the association cannot create an album beyond private.
    if (requestedOwner !== null && typeof requestedOwner !== 'string') {
      log.warn('album creation refused: associationId is not a string');
      return json({ error: 'owner_invalid' }, { status: 400 });
    }
    // A campus grant is wider than the promos: it is treated like publishing beyond the association
    // (the same right, in the owning association), and refused with its own code.
    const opensToCampus = campusAccess.length > 0;
    const choice = resolveNewAlbumOwner(
      auth.user,
      opensToCampus ? 'campus' : visibility,
      requestedOwner
    );
    if (!choice.ok) {
      log.warn('album creation refused: no association lets this member create it', {
        viewer: auth.user?.id_user ?? null,
        visibility,
        reason: choice.reason,
      });
      // The refusal's code is the typed reason the client words; `unknown` is told (400) only to
      // who may name any association, so a member cannot probe which ids exist.
      const code =
        opensToCampus &&
        visibility === 'private' &&
        (choice.reason === 'cannot_publish' || choice.reason === 'no_right')
          ? 'campus_needs_publish'
          : `owner_${choice.reason}`;
      return json({ error: code }, { status: choice.reason === 'unknown' ? 400 : 403 });
    }
    const owner = choice.associationId;

    const immichRes = await event.fetch(`${requireImmichBaseUrl()}/api/albums`, {
      signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
      method: 'POST',
      headers: {
        'x-api-key': IMMICH_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        albumName: albumName.trim(),
        description: 'Created via MiGallery',
      }),
    });

    if (!immichRes.ok) {
      const errorText = await immichRes.text();
      throw svelteError(immichRes.status, `Failed to create album in Immich: ${errorText}`);
    }

    const immichAlbum = (await immichRes.json()) as ImmichAlbum;
    const albumId = immichAlbum.id;

    if (!albumId) {
      throw svelteError(500, 'No album ID returned from Immich');
    }

    try {
      const db = getDatabase();
      const stmt = db.prepare(
        'INSERT OR IGNORE INTO albums (id, name, date, location, visibility, visible) VALUES (?, ?, ?, ?, ?, ?)'
      );
      // The album and its owner are ONE write: an album must never exist without its owner.
      // It is owned by the creator's association (MiTV when the creator has none: an admin, a
      // key); an album already local without an owner gets it here too (idempotent).
      const created = inTransaction(db, () => {
        const inserted = stmt.run(
          albumId,
          albumName.trim(),
          date || null,
          location || null,
          visibility,
          visible ? 1 : 0
        ).changes;
        ownAlbumByDefault(db, albumId, owner);
        // An album never commits without its owner: a throw here rolls the album back too.
        assertAlbumOwned(db, albumId);
        // ...nor without a campus label (metadata: it grants nothing). Named, else the owning
        // association's campus, else Saint-Etienne.
        replaceAlbumCampuses(db, albumId, labels ?? [defaultCampusForAssociation(db, owner)]);
        return inserted;
      });
      if (created > 0) {
        // An album born `unlisted` is born with a share token, never with the bare-id link.
        syncLinksToVisibility({
          albumId,
          before: null,
          after: visibility,
          actor: actorOf(auth),
        });
      }

      if (Array.isArray(tags) && tags.length > 0) {
        const tagStmt = db.prepare(
          "INSERT OR IGNORE INTO album_permissions (album_id, kind, value) VALUES (?, 'tag', ?)"
        );
        for (const tag of tags) {
          const trimmedTag = String(tag).trim();
          if (trimmedTag) {
            tagStmt.run(albumId, trimmedTag);
          }
        }
      }

      if (normalizedFormations.length > 0) {
        const formationStmt = db.prepare(
          "INSERT OR IGNORE INTO album_permissions (album_id, kind, value) VALUES (?, 'formation', ?)"
        );
        for (const formation of normalizedFormations) {
          formationStmt.run(albumId, formation);
        }
      }

      if (normalizedPromos.length > 0) {
        const promoStmt = db.prepare(
          "INSERT OR IGNORE INTO album_permissions (album_id, kind, value) VALUES (?, 'promo', ?)"
        );
        for (const promo of normalizedPromos) {
          promoStmt.run(albumId, String(promo));
        }
      }

      if (campusAccess.length > 0) {
        replaceCampusGrants(db, albumId, campusAccess);
      }

      if (Array.isArray(allowedUsers) && allowedUsers.length > 0) {
        const userStmt = db.prepare(
          "INSERT OR IGNORE INTO album_permissions (album_id, kind, value) VALUES (?, 'user', ?)"
        );
        for (const userId of allowedUsers) {
          const trimmedUserId = String(userId).trim();
          if (trimmedUserId) {
            userStmt.run(albumId, trimmedUserId);
          }
        }
      }
    } catch (dbErr) {
      log.error('Error saving album to local DB:', dbErr);
    }

    try {
      await logEvent(event, 'create', 'album', albumId, { name: albumName, visibility });
    } catch (logErr) {
      log.warn('logEvent failed (albums POST):', logErr);
    }

    return json({ ...immichAlbum, id: albumId });
  } catch (err) {
    const e = err as Error;
    if (err instanceof ImmichNotConfiguredError) {
      throw svelteError(503, err.message);
    }
    logRouteFailure(log, 'POST /api/albums', e);
    if (e && typeof e === 'object' && 'status' in e) {
      throw e;
    }
    throw svelteError(500, e instanceof Error ? e.message : 'Internal server error');
  }
};
