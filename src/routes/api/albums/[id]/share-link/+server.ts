import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireAlbumRight } from '#lib/server/permissions.ts';
import { mayPublishOnAlbum } from '#lib/db/memberships.ts';
import { assertImmichId } from '#lib/server/immich-id.ts';
import { effectiveVisibility, getAlbumById } from '#lib/albums.ts';
import {
  createShareToken,
  isLegacyLinkOpen,
  listLiveShareTokens,
  revokeShareTokens,
  type ShareTokenRow,
} from '#lib/db/share-tokens.ts';
import { actorOf } from '#lib/server/album-links.ts';
import { logEvent } from '#lib/server/logs.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('albums-share-link');
const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest a share link may be given to live. */
const MAX_EXPIRY_DAYS = 365;

function present(row: ShareTokenRow, token?: string) {
  return {
    id: row.id,
    // Only a link just made carries its token: the database holds a hash, so it cannot be shown again.
    ...(token ? { token } : {}),
    createdAt: row.created_at,
    createdBy: row.created_by,
    expiresAt: row.expires_at,
  };
}

function requireAlbum(id: string) {
  assertImmichId(id, 'album');
  const album = getAlbumById(id);
  if (!album) {
    throw error(404, 'Album not found');
  }
  return album;
}

/**
 * GET /api/albums/[id]/share-link (staff) - the album's live share links (never their token: only a
 * hash is stored, the link is shown once when it is made), and whether the album
 * still answers to its bare id (`legacy`: made before tokens, its link not rotated yet).
 */
export const GET: RequestHandler = async (event) => {
  await requireAlbumRight(event, event.params.id, 'manage_albums');
  const album = requireAlbum(event.params.id);
  log.debug('share links read', { albumId: album.id });
  return json({
    unlisted: effectiveVisibility(album.visibility) === 'unlisted',
    legacy: isLegacyLinkOpen(album.id),
    links: listLiveShareTokens(album.id).map((row) => present(row)),
  });
};

/**
 * POST /api/albums/[id]/share-link (staff) - mints a share token for an `unlisted` album.
 * Body: `{ rotate?: boolean, expiresInDays?: number | null }`. `rotate` revokes every earlier link
 * of the album, including the bare-id link of an album made before tokens: the old links stop
 * working at once. `expiresInDays` (1 to 365) bounds the new link; absent or null, it never expires.
 */
export const POST: RequestHandler = async (event) => {
  const auth = await requireAlbumRight(event, event.params.id, 'publish_outside');
  const album = requireAlbum(event.params.id);
  if (!auth.viaApiKey && !mayPublishOnAlbum(auth.user, album.id)) {
    log.warn('share link refused: publish_outside without manage_albums in one association', {
      albumId: album.id,
    });
    throw error(403, 'Association right required');
  }
  if (effectiveVisibility(album.visibility) !== 'unlisted') {
    log.warn('share link refused: the album is not unlisted', { albumId: album.id });
    throw error(409, 'Only an unlisted album has a share link');
  }
  const body = (await event.request.json().catch(() => ({}))) as {
    rotate?: unknown;
    expiresInDays?: unknown;
  };
  let expiresAt: number | null = null;
  if (body.expiresInDays !== undefined && body.expiresInDays !== null) {
    const days = body.expiresInDays;
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
      throw error(400, `expiresInDays is a whole number of days from 1 to ${MAX_EXPIRY_DAYS}`);
    }
    expiresAt = Date.now() + days * DAY_MS;
  }
  const rotate = body.rotate === true;
  const row = createShareToken({
    albumId: album.id,
    createdBy: actorOf(auth),
    expiresAt,
    rotate,
  });
  await logEvent(event, 'update', 'album', album.id, {
    action: rotate ? 'share_link_rotate' : 'share_link_create',
    expires_at: expiresAt,
  });
  return json({ success: true, link: present(row, row.token) });
};

/**
 * DELETE /api/albums/[id]/share-link (staff) - revokes every share link of the album, the bare-id
 * link included: nobody opens it without an account that may.
 */
export const DELETE: RequestHandler = async (event) => {
  await requireAlbumRight(event, event.params.id, 'manage_albums');
  const album = requireAlbum(event.params.id);
  const revoked = revokeShareTokens(album.id);
  await logEvent(event, 'update', 'album', album.id, { action: 'share_link_revoke', revoked });
  return json({ success: true, revoked });
};
