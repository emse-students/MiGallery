/**
 * What the generic Immich proxy (`src/routes/api/immich/[...path]`) may forward: an ALLOWLIST of
 * methods and paths, the ones MiGallery's own pages use. The proxy speaks to Immich with the
 * server's key, so a path that is not listed here is never forwarded, whoever asks - a new Immich
 * endpoint, or one MiGallery never needed, stays out until it is added on purpose with its test
 * (tests/immich-proxy-allowlist.test.ts). No person, face or search route is listed (lot A6):
 * face-access.ts refuses those for everyone on top, and every JSON answer loses its face fields.
 *
 * ONE PATH FOR EVERY DECISION. The proxy computes {@link canonicalProxiedPath} once, and that one
 * string is what the public-asset exception, this list, the face rule, the audit
 * and the URL sent to Immich all read. A check on one spelling and a request on another is how a
 * dot segment (`%2e%2e`, decoded once by the router and resolved by the URL parser) would walk out
 * of a path that was judged.
 */

import { error } from '@sveltejs/kit';
import { createLogger } from '#lib/server/logger.ts';
import type { AuthResult } from '#lib/server/permissions.ts';
import {
  albumExists,
  isPlatformAdmin,
  mayActOnAlbum,
  memberHasRight,
} from '#lib/db/memberships.ts';
import { uploadedAllOf } from '#lib/server/asset-uploads.ts';
import { holdsRightOverEveryPhoto, mayActOnUnfiledAsset } from '#lib/server/asset-owners.ts';

const log = createLogger('immich-proxy-allowlist');

/** An Immich id: the proxy forwards no other shape of id in a path. */
export const IMMICH_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID = IMMICH_ID;

/** One allowed route. `admin`: the caller must also hold the admin scope. */
export interface ProxyRule {
  methods: readonly string[];
  path: RegExp;
  /** Further condition on the query string, when the route is allowed only for one use. */
  query?: (q: URLSearchParams) => boolean;
  admin?: boolean;
}

/** Every route the proxy forwards, each with the page that needs it. */
export const PROXY_ALLOWLIST: readonly ProxyRule[] = [
  // The viewer, the grids, the profile pages: one asset, its picture, its file, its video.
  { methods: ['GET', 'HEAD'], path: new RegExp(`^assets/${UUID}$`) },
  {
    methods: ['GET', 'HEAD'],
    path: new RegExp(`^assets/${UUID}/(thumbnail|original|video/playback)$`),
  },
  // Uploads (simple and chunked), the resume probe of a chunked upload, and bulk deletion (who may
  // delete what is decided by the proxy: assertProxiedDeleteAllowed).
  { methods: ['POST', 'DELETE'], path: /^assets$/ },
  { methods: ['GET'], path: /^assets$/, query: (q) => q.has('chunk-status') },
  // The admin trash page.
  { methods: ['GET'], path: /^timeline\/buckets?$/, admin: true },
  { methods: ['POST'], path: /^trash\/restore\/assets$/, admin: true },
];

/**
 * The path Immich will actually route for the decoded proxy path `path`, the ONE string every
 * decision of the proxy reads: `.` and `%2e` segments resolved as the URL parser resolves them,
 * case folded and repeated slashes collapsed as Immich's router does. Null - refused - when the
 * path carries a `?` or `#` of its own (decoded from `%3F` / `%23`), a `%` after resolution (a
 * second level of encoding, which no page sends and which the forwarded URL would read
 * differently), or resolves outside `/api/`.
 */
export function canonicalProxiedPath(path: string): string | null {
  if (/[?#]/.test(path)) {
    return null;
  }
  const resolved = new URL(`/api/${path}`, 'http://immich.invalid').pathname.replace(
    /\/{2,}/g,
    '/'
  );
  if (!resolved.startsWith('/api/') || resolved.includes('%')) {
    return null;
  }
  return resolved.slice('/api/'.length).toLowerCase();
}

/**
 * The rule allowing `method` on the CANONICAL path `clean` with `query`, or null when the proxy
 * must refuse it.
 */
export function findProxyRule(
  method: string,
  clean: string,
  query: URLSearchParams
): ProxyRule | null {
  const rule = PROXY_ALLOWLIST.find(
    (r) => r.methods.includes(method) && r.path.test(clean) && (!r.query || r.query(query))
  );
  if (!rule) {
    log.warn('proxied route outside the allowlist refused', { method, path: clean });
    return null;
  }
  return rule;
}

/** The public-asset exception: an anonymous read of one asset's picture, file or video. */
const PUBLIC_ASSET = new RegExp(`^assets/(${UUID})/(thumbnail|original|video/playback)$`);

/** The asset id of a canonical path the public exception may serve, or null. */
export function publicAssetId(clean: string): string | null {
  return PUBLIC_ASSET.exec(clean)?.[1] ?? null;
}

const ONE_ASSET = new RegExp(`^assets/(${UUID})(?:/(?:thumbnail|original|video/playback))?$`);

/** The asset id of a canonical path that reads ONE asset - its record, picture, file or video. */
export function proxiedAssetId(clean: string): string | null {
  return ONE_ASSET.exec(clean)?.[1] ?? null;
}

/** Which Immich albums hold an asset (`albumsHolding` in asset-access.ts, passed in: no import cycle), null when unknown. */
export type AlbumsOf = (assetId: string) => Promise<string[] | null>;

/** How many photos are placed at once: a 300-photo deletion never opens 300 Immich calls together. */
export const PLACEMENT_CONCURRENCY = 8;

/** What one photo's placement came to: the member may moderate it, may not, or it could not be told. */
type Placement = 'moderated' | 'refused' | 'unknown';

/**
 * The placement of ONE photo, classified explicitly and logged on every non-trivial branch. A lookup
 * that throws or answers null is `unknown` (never guessed as allowed); a photo no known album
 * holds is moderated only in its owning association (S6c, asset-owners.ts).
 */
async function placePhoto(
  user: { id_user: string; role?: string | null },
  id: string,
  albumsOf: AlbumsOf
): Promise<Placement> {
  let albumIds: string[] | null;
  try {
    albumIds = await albumsOf(id.toLowerCase());
  } catch (err) {
    log.warn('proxied deletion: the albums lookup of a photo failed', {
      id,
      error: err instanceof Error ? err.message : String(err),
    });
    return 'unknown';
  }
  if (albumIds === null) {
    log.warn('proxied deletion: Immich did not name the albums of a photo', { id });
    return 'unknown';
  }
  const known = albumIds.filter((albumId) => albumExists(albumId));
  if (known.length > 0 && !known.some((albumId) => mayActOnAlbum(user, albumId, 'moderate'))) {
    log.warn(
      'proxied deletion refused: no owning association of its albums lets this member moderate',
      { id }
    );
    return 'refused';
  }
  if (known.length === 0 && !mayActOnUnfiledAsset(user, id, 'moderate')) {
    log.warn('proxied deletion refused: an unfiled photo is moderated in its owning association', {
      id,
    });
    return 'refused';
  }
  return 'moderated';
}

/**
 * Does `user` hold `moderate` in an association that owns an album holding EACH of `ids`?
 *
 * Deterministic short-circuit first: when the member's `moderate` associations together own every
 * album and every possible owner of an unfiled photo (today's production), no placement can refuse, so no Immich call is made at all - a bulk
 * deletion behaves as before. Otherwise the photos are placed with bounded parallelism
 * ({@link PLACEMENT_CONCURRENCY}); a photo Immich could not place is refused (the batch is not
 * forwarded on a guess), and the first refused chunk ends the work.
 */
async function moderatesEvery(
  user: { id_user: string; role?: string | null },
  ids: string[],
  albumsOf: AlbumsOf
): Promise<boolean> {
  if (holdsRightOverEveryPhoto(user, 'moderate')) {
    log.debug('proxied deletion: moderate covers every album and unfiled owner, no placement', {
      count: ids.length,
    });
    return true;
  }
  for (let i = 0; i < ids.length; i += PLACEMENT_CONCURRENCY) {
    const chunk = ids.slice(i, i + PLACEMENT_CONCURRENCY);
    const placements = await Promise.all(chunk.map((id) => placePhoto(user, id, albumsOf)));
    if (placements.some((p) => p !== 'moderated')) {
      log.warn('proxied deletion not moderated', {
        unknown: placements.filter((p) => p === 'unknown').length,
        refused: placements.filter((p) => p === 'refused').length,
      });
      return false;
    }
  }
  return true;
}

/**
 * Throws unless `auth` may delete every asset of the `DELETE assets` body `body` (`{ ids: [...] }`):
 * a session of the platform admin or of a member holding `moderate`, an admin API key, or a member deleting only assets they uploaded
 * themselves (asset-uploads.ts - the settings page's selfie cleanup). Anyone else is refused (403),
 * and a body without ids is a 400.
 */
export async function assertProxiedDeleteAllowed(
  auth: AuthResult,
  body: unknown,
  albumsOf: AlbumsOf
): Promise<void> {
  const ids = (body as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string')) {
    log.warn('proxied asset deletion refused: no ids');
    throw error(400, 'ids required');
  }
  if (
    (auth.viaApiKey && auth.grantedScope === 'admin') ||
    (!auth.viaApiKey && isPlatformAdmin(auth.user?.role))
  ) {
    return;
  }
  if (
    !auth.viaApiKey &&
    memberHasRight(auth.user, 'moderate') &&
    (await moderatesEvery(auth.user!, ids as string[], albumsOf))
  ) {
    return;
  }
  if (auth.user && uploadedAllOf(ids as string[], auth.user.id_user)) {
    log.debug('member deletes their own uploads', { count: ids.length });
    return;
  }
  log.warn('proxied asset deletion refused', {
    viewer: auth.user?.id_user ?? null,
    count: ids.length,
  });
  throw error(403, 'Not allowed to delete these assets');
}
