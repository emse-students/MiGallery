/**
 * Who may read ONE photo that is asked for by its id alone - through the Immich proxy, the external
 * media route or a download. The album routes name their album and have their own guard
 * (album-asset-access.ts); this is the rule for a request that names none.
 *
 * A key reads any photo, and so does the staff, as before. A member's session reads a photo when
 * one of these holds, each read from DURABLE state on every request, never from a cache:
 *
 * - a face of the photo is THEIRS: a `face_matches` row of theirs that is not rejected - shown, or
 *   waiting for their yes or no (the whole photograph behind a face they are asked about);
 * - a face of the photo is shown as a member's who AUTHORISED them (`photo_access_permissions`);
 * - the photo is in an album they may open (`explainAlbumAccess`, the one rule of the album pages);
 * - the request carries the SHARE LINK of an unlisted album that holds the photo (`?album=` and
 *   `?k=`, {@link ShareContext}). A bare photo id never opens a photo through an unlisted album:
 *   the album's link is what does, and it must name the album.
 *
 * A key reads any photo when it is unscoped; a scoped key reads the photos of the albums its scope
 * names (`key-album-scope.ts`).
 *
 * Only the last one needs Immich, which alone knows what albums hold a photo. That answer is kept
 * for a minute per photo; when Immich does not give it, the photo is answered 503 - not known is
 * not refused, and it is not served either (S6c: this holds for a `see_all` member too, unless
 * their right covers every album AND every owner of an unfiled photo, which needs no answer).
 *
 * A photo no known album holds is read with `see_all` ONLY in its owning association
 * (`asset_owners`: the uploader's association at upload time, MiTV when no row - asset-owners.ts).
 */

import { isSystemAlbumId } from '#lib/server/system-album-guard.ts';
import { error, type RequestEvent } from '@sveltejs/kit';
import { env } from '#lib/server/env.ts';
import { getDatabase } from '#lib/db/database.ts';
import { explainAlbumAccess, getAlbumById } from '#lib/albums.ts';
import { keyMayReadAlbum } from '#lib/server/key-album-scope.ts';
import { isPlatformAdmin, memberHasRight } from '#lib/db/memberships.ts';
import { holdsRightOverEveryPhoto, mayActOnUnfiledAsset } from '#lib/server/asset-owners.ts';
import { onAlbumMembershipChanged } from '#lib/server/membership-invalidation.ts';
import { FACE_MODEL } from '#lib/face-embedding.ts';
import { VISIBLE_MATCH_SQL } from '#lib/server/face-photos.ts';
import { assertImmichId, isImmichId } from '#lib/server/immich-id.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';
import type { AuthResult } from '#lib/server/permissions.ts';
import { createLogger } from '#lib/server/logger.ts';
import { registerShutdown } from '#lib/server/shutdown.ts';

const log = createLogger('asset-access');

/** How long Immich's answer on one photo's albums is kept, and the window of one refusal line. */
const WINDOW_MS = 60_000;
/** A grid asks for hundreds of photos at once; past this the oldest entry goes. */
const MAX_ENTRIES = 2000;

const albumsOfAsset = new Map<string, { ids: string[]; expires: number }>();
/** How many photo ids one refusal line names. */
const REFUSAL_SAMPLE = 5;
/** The refusals of each viewer that wait for their one line. */
const pendingRefusals = new Map<string, { count: number; sample: string[] }>();
let refusalFlush: ReturnType<typeof setTimeout> | null = null;

/**
 * Writes the ONE line each viewer's refusals of the window get - how many, and the first few
 * photos - and empties the window. Run by the window's timer and at shutdown; a test calls it.
 */
export function flushAssetRefusals(): void {
  if (refusalFlush !== null) {
    clearTimeout(refusalFlush);
    refusalFlush = null;
  }
  for (const [viewer, { count, sample }] of pendingRefusals) {
    log.warn('photo reads refused', { viewer, count, firstAssetIds: sample });
  }
  pendingRefusals.clear();
}
registerShutdown('photo refusal log', flushAssetRefusals);

// MiGallery adding or removing a photo of an album drops what was cached of that photo's albums.
onAlbumMembershipChanged((_albumId, assetIds) => {
  for (const assetId of assetIds) {
    albumsOfAsset.delete(assetId.toLowerCase());
  }
});

/** Test hook: forget what Immich said and which refusals were logged. */
export function clearAssetAccessCache(): void {
  albumsOfAsset.clear();
  pendingRefusals.clear();
  if (refusalFlush !== null) {
    clearTimeout(refusalFlush);
    refusalFlush = null;
  }
}

/** `map.set`, dropping the oldest entry once the map holds {@link MAX_ENTRIES}. */
function setBounded<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.size >= MAX_ENTRIES && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
  map.set(key, value);
}

/** Why a face of the photo lets `viewerId` read it, or null when none does. */
export function faceReadReason(viewerId: string, assetId: string): 'own_face' | 'granted' | null {
  const db = getDatabase();
  const own = db
    .prepare(
      `SELECT 1 FROM face_matches WHERE asset_id = ? AND model = ? AND user_id = ?
        AND state != 'rejected' LIMIT 1`
    )
    .get(assetId, FACE_MODEL, viewerId);
  if (own) {
    return 'own_face';
  }
  const granted = db
    .prepare(
      `SELECT 1 FROM face_matches
        JOIN photo_access_permissions p ON p.owner_id = face_matches.user_id
        WHERE asset_id = ? AND model = ? AND p.authorized_id = ? AND ${VISIBLE_MATCH_SQL} LIMIT 1`
    )
    .get(assetId, FACE_MODEL, viewerId);
  return granted ? 'granted' : null;
}

/** The ids of the Immich albums holding `assetId`, or null when Immich did not say. */
export async function albumsHolding(
  fetchFn: typeof fetch,
  assetId: string
): Promise<string[] | null> {
  const cached = albumsOfAsset.get(assetId);
  if (cached && Date.now() < cached.expires) {
    return cached.ids;
  }
  const base = env.IMMICH_BASE_URL?.replace(/\/$/, '');
  if (!base) {
    log.error('albums of a photo not read: Immich is not configured');
    return null;
  }
  try {
    const res = await fetchFn(`${base}/api/albums?assetId=${assetId}`, {
      signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
      headers: { 'x-api-key': env.IMMICH_API_KEY ?? '', accept: 'application/json' },
    });
    if (!res.ok) {
      log.error('albums of a photo not read: Immich answered an error', { status: res.status });
      return null;
    }
    const body: unknown = await res.json();
    if (!Array.isArray(body)) {
      log.error('albums of a photo not read: Immich answered something that is not a list');
      return null;
    }
    const ids = body
      .map((album) => (album as { id?: unknown } | null)?.id)
      .filter((id): id is string => typeof id === 'string');
    setBounded(albumsOfAsset, assetId, { ids, expires: Date.now() + WINDOW_MS });
    return ids;
  } catch (e) {
    log.error('albums of a photo not read: Immich did not answer', e);
    return null;
  }
}

/** The share link a request carries for a photo: the album it names and that album's token. */
export interface ShareContext {
  albumId: string;
  token: string | null;
}

/**
 * The share link of a proxied request, read from `?album=<id>&k=<token>`, or null when it names no
 * album (or one that is not an Immich id). The two parameters are the gallery's own: the proxy
 * removes them before it forwards the query to Immich.
 */
export function shareContextOf(url: URL): ShareContext | null {
  const albumId = url.searchParams.get('album');
  if (!albumId || !isImmichId(albumId)) {
    return null;
  }
  return { albumId: albumId.toLowerCase(), token: url.searchParams.get('k') };
}

/** The query string the proxy forwards to Immich: the request's own, without the gallery's `album` and `k`. */
export function forwardedSearch(url: URL): string {
  if (!url.searchParams.has('album') && !url.searchParams.has('k')) {
    return url.search || '';
  }
  const params = new URLSearchParams(url.searchParams);
  params.delete('album');
  params.delete('k');
  const query = params.toString();
  return query ? `?${query}` : '';
}

/**
 * Whether `assetId` is a photo of the shared link the request carries: Immich lists it in the album
 * the link names, and that album is `unlisted` and opens to the link (a live token, or the bare id
 * of an album made before tokens). The album is named by the LINK and checked against Immich, never
 * guessed from the photo. Null when Immich did not say.
 */
export async function isSharedLinkPhoto(
  fetchFn: typeof fetch,
  assetId: string,
  share: ShareContext
): Promise<boolean | null> {
  const albumIds = await albumsHolding(fetchFn, assetId.toLowerCase());
  if (albumIds === null) {
    return null;
  }
  // A system album (PhotoCV) is never opened by a link: its portraits are not shareable.
  if (isSystemAlbumId(share.albumId)) {
    log.warn('shared-link read refused: the link names a system album', { albumId: share.albumId });
    return false;
  }
  const album = albumIds.includes(share.albumId) ? getAlbumById(share.albumId) : null;
  const shared =
    !!album &&
    explainAlbumAccess(null, album, { shareToken: share.token, namedInUrl: true }).allowed;
  log.debug('shared-link read judged', { shared, albums: albumIds.length });
  return shared;
}

/**
 * Counts a refusal towards the viewer's one line of the window ({@link flushAssetRefusals}): a
 * grid of refused tiles is one line with its count, not a line per tile. The timer only decides
 * WHEN that line is written; no decision reads it.
 */
function logRefusal(viewerId: string, assetId: string): void {
  const pending = pendingRefusals.get(viewerId);
  if (pending) {
    pending.count++;
    if (pending.sample.length < REFUSAL_SAMPLE && !pending.sample.includes(assetId)) {
      pending.sample.push(assetId);
    }
  } else {
    setBounded(pendingRefusals, viewerId, { count: 1, sample: [assetId] });
  }
  if (refusalFlush === null) {
    refusalFlush = setTimeout(flushAssetRefusals, WINDOW_MS);
    refusalFlush.unref?.();
  }
}

/**
 * Throws unless `auth` may read the photo `assetId` (the rule at the top of this file).
 *
 * @param share the share link the request carries, when it does (`?album=`, `?k=`)
 * @throws 400 for an id that is not an Immich id, 403 when no rule lets the viewer in, 503 when
 *   only an album could and Immich did not say which albums hold the photo
 */
export async function requireAssetRead(
  event: RequestEvent,
  auth: AuthResult,
  assetId: string,
  share: ShareContext | null = null
): Promise<void> {
  const id = assertImmichId(assetId, 'asset').toLowerCase();
  if (auth.apiKey && auth.apiKey.albumScope !== null) {
    await requireScopedKeyAssetRead(event, auth, id);
    return;
  }
  if (auth.viaApiKey || isPlatformAdmin(auth.user?.role)) {
    return;
  }
  const viewer = auth.user;
  if (!viewer) {
    log.error('photo read reached its rule without a caller; refused');
    throw error(401, 'Authentication required');
  }
  // A member who sees all in SOME association: scoped to the albums that hold the photo below
  // (the album rule's `see_all` step). A photo no known album holds is scoped to its owning
  // association (S6c, asset-owners.ts); a photo whose albums Immich did not name is refused 503.
  const seesAllSomewhere = memberHasRight(viewer, 'see_all');
  const face = faceReadReason(viewer.id_user, id);
  if (face) {
    log.debug('photo read by a face rule', { reason: face });
    return;
  }
  // Deterministic short-circuit: `see_all` associations that together own every album AND every
  // possible owner of an unfiled photo (today's production: MiTV owns all) leave nothing able to
  // refuse, so Immich is not asked which albums hold the photo.
  if (seesAllSomewhere && holdsRightOverEveryPhoto(viewer, 'see_all')) {
    log.debug('photo read by see_all over every album and every unfiled owner');
    return;
  }
  const albumIds = await albumsHolding(event.fetch, id);
  if (albumIds === null) {
    // Immich did not name the albums: the photo may sit in an album of an association the viewer
    // has no right in, so a `see_all` member is NOT let in on a guess (it was, before S6c). Today's
    // data never reaches this for a member who sees all: the short-circuit above has answered.
    log.error('photo read not decided: Immich did not name the albums; answered 503', {
      assetId: id,
      seesAllSomewhere,
    });
    throw error(503, 'Photo access could not be checked');
  }
  let known = 0;
  for (const albumId of albumIds) {
    const album = getAlbumById(albumId);
    if (!album) {
      continue;
    }
    known++;
    // The link counts for the one album it names, never for another that holds the same photo.
    const credential =
      share && share.albumId === albumId && !isSystemAlbumId(albumId)
        ? { shareToken: share.token, namedInUrl: true }
        : {};
    const verdict = explainAlbumAccess(viewer, album, credential);
    if (verdict.allowed) {
      log.debug('photo read through an album the viewer may open', { rule: verdict.rule });
      return;
    }
  }
  if (known === 0 && seesAllSomewhere) {
    // An unfiled photo: its owning association decides (S6c), never any association.
    if (mayActOnUnfiledAsset(viewer, id, 'see_all')) {
      log.debug('unfiled photo read by see_all in its owning association');
      return;
    }
    log.warn('unfiled photo read refused: see_all is held outside its owning association', {
      assetId: id,
    });
  }
  logRefusal(viewer.id_user, id);
  throw error(403, 'No access to this photo');
}

/**
 * The photo read of a key with an album scope: the photo must sit in an album the scope names. A
 * `preview` key reads no photo at all.
 */
async function requireScopedKeyAssetRead(
  event: RequestEvent,
  auth: AuthResult,
  id: string
): Promise<void> {
  const grant = auth.apiKey!;
  if (grant.albumScope === 'preview' || grant.albumScope === 'avatars') {
    // A deterministic refusal: no album can lift it, so Immich is never asked. Asking first made a
    // preview key's read answer 503 ("try again") whenever the lookup failed, and the caller retried.
    log.warn('photo read refused: this key reads no photo', {
      key: grant.id,
      assetId: id,
      scope: grant.albumScope,
    });
    throw error(
      403,
      grant.albumScope === 'preview'
        ? 'This key reads link previews only'
        : 'This key reads avatars only'
    );
  }
  const albumIds = await albumsHolding(event.fetch, id);
  if (albumIds === null) {
    throw error(503, 'Photo access could not be checked');
  }
  for (const albumId of albumIds) {
    const album = getAlbumById(albumId);
    if (album && !isSystemAlbumId(albumId) && keyMayReadAlbum(grant, album).allowed) {
      return;
    }
  }
  log.warn('photo read refused: outside the key scope', { key: grant.id, assetId: id });
  throw error(403, 'No access to this photo');
}

/** {@link requireAssetRead} for every id of a list, stopping at the first that is not readable. */
export async function requireAssetsRead(
  event: RequestEvent,
  auth: AuthResult,
  assetIds: readonly string[],
  share: ShareContext | null = null
): Promise<void> {
  for (const id of assetIds) {
    await requireAssetRead(event, auth, id, share);
  }
}
