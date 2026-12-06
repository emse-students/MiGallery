import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '#lib/server/env.ts';
import path from 'node:path';
import sharp from '#lib/server/sharp-config.ts';
import { requireCoverAccess } from '#lib/server/album-asset-access.ts';
import { resolveCover } from '#lib/server/album-cover.ts';
import { ensureCacheDir, readCacheFile, writeCacheFileAtomic } from '#lib/server/disk-cache.ts';

import { createLogger } from '#lib/server/logger.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';

const log = createLogger('albums-id-og-cover');
const CACHE_DIR = path.resolve('data/cache/og-covers');

/**
 * GET /api/albums/[id]/og-cover
 *
 * Serves the album cover resized to Open Graph format (1200×630 WebP).
 * Used for link previews in Canari.
 *
 * Gated like the square variant (`requireCoverAccess`). An external unfurler holds no cookie and no
 * key, so an `authenticated` album's cover stays open and an unlisted album's is reached through
 * the link the page's `og:image` carries (`?k=`, or the bare id while `legacy_link_open`); a private
 * album's page emits no `og:image`, yet its cover stays open as a known, accepted exception (Canari
 * builds a keyless URL for it; docs/wiki/legacy-compatibility.md has the exit plan).
 *
 * The image is cached to disk for subsequent requests.
 */
export const GET: RequestHandler = async (event) => {
  const { params, fetch } = event;
  const { id } = params;
  if (!id) {
    throw error(400, 'Missing album ID');
  }

  await requireCoverAccess(event, id);

  const cacheFile = path.join(CACHE_DIR, `${id}.webp`);
  const cached = readCacheFile(cacheFile);
  if (cached) {
    return new Response(new Uint8Array(cached), {
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'private, max-age=86400',
      },
    });
  }

  const apiKey = env.IMMICH_API_KEY;
  const baseUrl = env.IMMICH_BASE_URL;
  if (!apiKey || !baseUrl) {
    throw error(500, 'Media backend not configured');
  }

  // Same persisted cover as the square variant, so both formats always show
  // the same photo and neither re-asks the backend which asset that is.
  const cover = await resolveCover(id, fetch);
  if (!cover) {
    throw error(404, 'Album has no cover image');
  }
  const assetId = cover.assetId;

  const thumbRes = await fetch(`${baseUrl}/api/assets/${assetId}/thumbnail?size=preview`, {
    signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
    headers: { 'x-api-key': apiKey },
  });
  if (!thumbRes.ok) {
    throw error(500, 'Failed to fetch thumbnail from Immich');
  }

  const buf = Buffer.from(await thumbRes.arrayBuffer());

  try {
    const processed = await sharp(buf)
      .resize(1200, 630, { fit: 'cover', position: 'center' })
      .webp({ quality: 70 })
      .toBuffer();

    try {
      // `ensureCacheDir` HERE, not once at import. `mkdir -p` is a no-op when the directory is
      // already there, so the cost is nothing, and it is the only version that survives the
      // directory going away under a running process - a volume remount, a cleanup job, a
      // `data/` wiped by hand. Doing it at import instead means the write throws for the rest of
      // the process's life and every request re-downloads and re-processes an image that was
      // already computed, with nothing but a log line to say so. `media-anomalies.ts` was already
      // written this way; these three were not. Found while writing `tests/face-crop.test.ts`.
      ensureCacheDir(CACHE_DIR);
      writeCacheFileAtomic(cacheFile, processed);
    } catch (e) {
      log.error('Cache write failed', e);
    }

    return new Response(new Uint8Array(processed), {
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'private, max-age=86400',
      },
    });
  } catch (e) {
    log.error('Sharp processing failed, returning raw', e);
    return new Response(new Uint8Array(buf), {
      headers: { 'Content-Type': 'image/jpeg' },
    });
  }
};
