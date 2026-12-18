import { effectiveVisibility } from '#lib/albums.ts';
import { requireCoverAccess } from '#lib/server/album-asset-access.ts';
import { withShareLink } from '#lib/share-link.ts';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '#lib/server/env.ts';
import { getDatabase } from '#lib/db/database.ts';
import { requireAlbumRight } from '#lib/server/permissions.ts';
import {
  getCoverImage,
  getStoredCover,
  resolveCover,
  storeCover,
} from '#lib/server/album-cover.ts';
import { logEvent } from '#lib/server/logs.ts';
import { createLogger } from '#lib/server/logger.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';

const log = createLogger('albums-id-cover');

function albumVisibility(albumId: string): string | null {
  const db = getDatabase();
  const row = db.prepare('SELECT visibility FROM albums WHERE id = ?').get(albumId) as
    | { visibility?: string }
    | undefined;
  return row ? effectiveVisibility(row.visibility) : null;
}

/**
 * GET /api/albums/[id]/cover
 *
 * Serves the album's square cover (400x400 WebP), persisted on disk.
 *
 * The URL is stable per album, so the gallery can render it on first paint
 * without asking which asset the cover is. Callers append `?v=<assetId>` to
 * bust the cache when the cover changes; that versioned form is `immutable`,
 * the bare form revalidates via ETag (an unversioned URL must never go stale).
 *
 * Gated by `requireCoverAccess`: an `authenticated` album's cover stays open (link previews fetch it
 * anonymously and must never break), an unlisted album's needs its link (`?k=`, or its bare id while
 * `legacy_link_open`), a private album's stays open (known, accepted exception: Canari's keyless URLs,
 * docs/wiki/legacy-compatibility.md), and a signed URL (`?sig=`) opens any gated one.
 * It is cached `private`: a shared cache must not hand it to anyone else.
 */
export const GET: RequestHandler = async (event) => {
  const { params, url, request, fetch } = event;
  const albumId = params.id;
  if (!albumId) {
    throw error(400, 'Missing album ID');
  }

  await requireCoverAccess(event, albumId);

  const cover = await resolveCover(albumId, fetch);
  if (!cover) {
    throw error(404, 'Album has no cover');
  }

  const versioned = url.searchParams.get('v') === cover.assetId;
  const etag = `"${cover.assetId}"`;
  if (!versioned && request.headers.get('if-none-match') === etag) {
    return new Response(null, {
      status: 304,
      headers: { ETag: etag, 'Cache-Control': 'private, no-cache' },
    });
  }

  const image = await getCoverImage(cover.assetId, fetch);
  if (!image) {
    // Queue saturated or source unavailable: fall back to the proxied
    // thumbnail rather than hold a native buffer under burst.
    if (!env.IMMICH_BASE_URL) {
      throw error(500, 'Media backend not configured');
    }
    return new Response(null, {
      status: 307,
      headers: {
        Location: withShareLink(`/api/immich/assets/${cover.assetId}/thumbnail?size=preview`, {
          albumId,
          shareToken: url.searchParams.get('k'),
        }),
        'Cache-Control': 'no-store',
      },
    });
  }

  return new Response(new Uint8Array(image), {
    headers: {
      'Content-Type': 'image/webp',
      ETag: etag,
      'Cache-Control': versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    },
  });
};

/**
 * PUT /api/albums/[id]/cover
 *
 * Body: { assetId: string }
 *
 * Pins an asset as the album cover: updates the media backend, persists the
 * choice locally, and prunes the image of the cover it replaces.
 */
export const PUT: RequestHandler = async (event) => {
  const { params, request, fetch } = event;
  const albumId = params.id;

  await requireAlbumRight(event, event.params.id, 'manage_albums');

  if (!albumId) {
    throw error(400, 'Missing album ID');
  }
  if (!albumVisibility(albumId)) {
    throw error(404, 'Album not found');
  }

  const body = (await request.json().catch(() => null)) as { assetId?: string } | null;
  const assetId = body?.assetId;
  if (!assetId) {
    throw error(400, 'assetId is required');
  }

  const baseUrl = (env.IMMICH_BASE_URL || '').replace(/\/$/, '');
  const apiKey = env.IMMICH_API_KEY || '';
  if (!baseUrl) {
    throw error(500, 'Media backend not configured');
  }

  const res = await fetch(`${baseUrl}/api/albums/${albumId}`, {
    signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
    method: 'PATCH',
    headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ albumThumbnailAssetId: assetId }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    log.warn(`Failed to set cover for album ${albumId}: ${detail}`);
    throw error(res.status, 'Failed to update the album cover');
  }

  const type =
    (
      (await res.json().catch(() => null)) as {
        assets?: Array<{ id: string; type?: string }>;
      } | null
    )?.assets?.find((a) => a.id === assetId)?.type || 'IMAGE';

  // Which cover this one replaces, read before it is overwritten: a cover change used to leave no
  // trace at all, so a member asking who changed the covers could not be answered.
  const previous = getStoredCover(albumId);
  storeCover(albumId, { assetId, type });
  if (previous?.assetId !== assetId) {
    logEvent(event, 'update', 'album', albumId, {
      action: 'set_cover',
      from: previous?.assetId ?? null,
      to: assetId,
    });
  }

  return json({ success: true, assetId });
};
