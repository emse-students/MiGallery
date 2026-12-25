import { error, isHttpError } from '@sveltejs/kit';
import { env } from '#lib/server/env.ts';
import { createLogger } from '#lib/server/logger.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';
import { requireImmichBaseUrl } from '#lib/immich/not-configured.ts';
import type { ImmichAsset } from '#lib/types/api.ts';

const log = createLogger('immich-search');
const IMMICH_API_KEY = env.IMMICH_API_KEY ?? '';

/**
 * The one way this server asks Immich "which assets match?".
 *
 * `POST /api/search/metadata` is the only listing endpoint left since Immich v3 stopped inlining
 * `assets` in album details. Every search here speaks the STRUCTURED body of Immich v4/v5,
 * `{ filter, orderBy, cursor, size }` (the flat fields - `albumIds`, `isNotInAlbum`, `page`,
 * `withDeleted` - are deprecated and one of them next to `filter` is a 400):
 *
 * - the caller gives the `filter` object ONLY (`{ albumIds: { any: [id] } }`); this module wraps it;
 * - paging is by the opaque `assets.nextCursor`, handed back as `cursor`; there is no page number to
 *   jump to and NO `total` (v4 dropped it): a count needs a walk to the end;
 * - the structured filter INCLUDES trashed assets, unlike the flat form. A caller that wants the
 *   live library says `trashedAt: { eq: null }` in its filter; one that wants the bin too says nothing.
 *
 * `orderBy` is never sent: its grammar was not measured on a live Immich (docs/wiki/immich-proxy.md),
 * so a walk relies on the cursor alone.
 */
export interface AssetSearchPage {
  items: ImmichAsset[];
  /** The cursor of the next page, or null when this was the last one. */
  nextCursor: string | null;
}

interface SearchMetadataResponse {
  assets?: {
    items?: ImmichAsset[];
    nextCursor?: string | null;
  };
}

/**
 * Fetch exactly one page of results: the first when `cursor` is null, else the one the cursor of
 * the previous page names.
 *
 * Every failure is classified HERE, and none of them is the member's: the search is built by this
 * server. Immich not configured throws `ImmichNotConfiguredError` (the route answers 503). Immich
 * answering an error status - a 4xx included, since it refuses OUR request - or an answer that is
 * not JSON is a 502; Immich not answering in time a 504, and not reachable at all a 502. Immich's
 * own text is logged, never sent to the client.
 */
export async function searchAssetPage(
  fetchFn: typeof fetch,
  filter: Record<string, unknown>,
  cursor: string | null,
  size: number
): Promise<AssetSearchPage> {
  const base = requireImmichBaseUrl();
  log.debug('asset search page', { hasCursor: cursor !== null, size });

  try {
    const res = await fetchFn(`${base}/api/search/metadata`, {
      signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
      method: 'POST',
      headers: { 'x-api-key': IMMICH_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(cursor === null ? { filter, size } : { filter, cursor, size }),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => res.statusText);
      log.error('Immich refused the search', {
        status: res.status,
        hasCursor: cursor !== null,
        size,
        upstream: txt.slice(0, 300),
      });
      throw error(502, 'Immich refused the search');
    }

    let data: SearchMetadataResponse;
    try {
      data = (await res.json()) as SearchMetadataResponse;
    } catch (e) {
      log.error('Immich answered the search with something that is not JSON', {
        hasCursor: cursor !== null,
        message: (e as Error).message,
      });
      throw error(502, 'Immich answered the search with something unreadable');
    }
    const items = data.assets?.items ?? [];
    const nextCursor = data.assets?.nextCursor;

    return { items, nextCursor: typeof nextCursor === 'string' && nextCursor ? nextCursor : null };
  } catch (e: unknown) {
    if (isHttpError(e)) {
      throw e;
    }
    // What is left is the transport: fetch rejected. The deadline is told apart by the error's
    // NAME, the type the abort signal throws, never by its message.
    const timedOut = e instanceof Error && e.name === 'TimeoutError';
    log.error(
      timedOut ? 'Immich did not answer the search in time' : 'Immich could not be reached',
      {
        hasCursor: cursor !== null,
        size,
        name: e instanceof Error ? e.name : typeof e,
        message: e instanceof Error ? e.message : String(e),
      }
    );
    throw timedOut
      ? error(504, 'Immich did not answer in time')
      : error(502, 'Immich could not be reached');
  }
}

export interface SearchAllOptions {
  /** Results per request. */
  size?: number;
  /** Hard stop, so a pagination bug upstream cannot loop forever. */
  maxPages?: number;
}

/**
 * Walk every page of a search and collect the assets.
 *
 * Throws 502 when the page cap stops a walk that still had results pending. The page cap is a backstop against an upstream that keeps handing back a
 * `nextCursor`, not a business limit - pick it from what the caller can actually
 * hold in memory. A caller that only needs one page at a time (a long scan that
 * tallies as it goes) should loop on `searchAssetPage` instead of collecting a
 * result set it means to discard.
 */
export async function searchAllAssets(
  fetchFn: typeof fetch,
  filter: Record<string, unknown>,
  { size = 1000, maxPages = 100 }: SearchAllOptions = {}
): Promise<ImmichAsset[]> {
  const all: ImmichAsset[] = [];
  let cursor: string | null = null;
  let fetched = 0;

  do {
    const result: AssetSearchPage = await searchAssetPage(fetchFn, filter, cursor, size);
    fetched++;
    if (result.items.length === 0) {
      cursor = null;
      break;
    }
    all.push(...result.items);
    cursor = result.nextCursor;
  } while (cursor !== null && fetched < maxPages);

  if (cursor !== null) {
    // Never hand back a truncated list as if it were whole: the caller acts on "everything".
    log.error(`search hit the ${maxPages}-page cap with more results pending`, { filter });
    throw error(502, 'The search result is too large to read in full');
  }

  return all;
}

/** Ids asked per request of {@link searchAssetsByIds}: one page each. */
export const ASSET_ID_BATCH = 250;

/**
 * The assets of the given ids, fetched BY ID in batches of {@link ASSET_ID_BATCH}: one
 * `POST /api/search/metadata` per batch with `filter: { or: [{ id: { eq }, trashedAt: { eq: null } }, ...] }`.
 * Assets Immich no longer has (deleted, trashed) are absent from the answer. NOT BY DEFAULT: the
 * structured `filter` form INCLUDES trashed assets, unlike the flat form (measured on Immich v4,
 * 2026-12-19: an `or` of a live and a trashed id answers both), so every branch carries
 * `trashedAt: { eq: null }`; without it a photo put in the bin stayed on the face-matched pages.
 *
 * THE ANSWER IS CHECKED, NOT TRUSTED. An Immich that ignored the filter would answer an arbitrary
 * page of the library, and the caller would show a member photos that are not theirs. So every
 * asset returned must be one that was asked for; one that was not throws (502), classified here,
 * and nothing of that batch is used. A batch that announces more results (a `nextCursor`) throws for the same reason: the filter was not applied as written.
 */
export async function searchAssetsByIds(
  fetchFn: typeof fetch,
  ids: readonly string[]
): Promise<ImmichAsset[]> {
  const out: ImmichAsset[] = [];
  for (let start = 0; start < ids.length; start += ASSET_ID_BATCH) {
    const batch = ids.slice(start, start + ASSET_ID_BATCH);
    const asked = new Set(batch);
    const page = await searchAssetPage(
      fetchFn,
      { or: batch.map((id) => ({ id: { eq: id }, trashedAt: { eq: null } })) },
      null,
      // One more than asked: an honoured answer can never fill the page, so a next page is
      // never legitimately announced.
      ASSET_ID_BATCH + 1
    );
    const stranger = page.items.find((asset) => !asked.has(asset.id));
    if (stranger || page.nextCursor !== null) {
      log.error('search by id answered assets that were not asked for: the filter was ignored', {
        asked: batch.length,
        answered: page.items.length,
        nextCursor: page.nextCursor !== null,
      });
      throw error(502, 'Search by id was not honoured');
    }
    out.push(...page.items);
  }
  log.debug('assets fetched by id', { asked: ids.length, found: out.length });
  return out;
}

/**
 * Throws 409 unless EVERY id is in the bin (`trashedAt` not null): the guard of a permanent
 * deletion (`DELETE assets` with `force: true`), so a client that skips the trash cannot erase a
 * live photo. Read by id with `{ or: [{ id: { eq }, trashedAt: { ne: null } }, ...] }`; an id the
 * answer does not hold (live, unknown, or not visible to the key) refuses the whole batch, and
 * nothing is deleted. A search that fails throws its own 5xx, which also deletes nothing.
 */
export async function assertAllTrashed(
  fetchFn: typeof fetch,
  ids: readonly string[]
): Promise<void> {
  const wanted = [...new Set(ids)];
  log.debug('permanent deletion: checking the bin', { count: wanted.length });
  for (let start = 0; start < wanted.length; start += ASSET_ID_BATCH) {
    const batch = wanted.slice(start, start + ASSET_ID_BATCH);
    const page = await searchAssetPage(
      fetchFn,
      { or: batch.map((id) => ({ id: { eq: id }, trashedAt: { ne: null } })) },
      null,
      ASSET_ID_BATCH + 1
    );
    const inBin = new Set(page.items.map((asset) => asset.id));
    const live = batch.filter((id) => !inBin.has(id));
    if (live.length > 0) {
      log.warn('permanent deletion refused: ids not in the bin', {
        asked: batch.length,
        notInBin: live.length,
      });
      throw error(409, 'Only assets in the bin can be deleted for good');
    }
  }
}

/** What a direct read of one asset can tell (see {@link assetPresence}). */
export type AssetPresence = 'present' | 'trashed' | 'unknown';

/**
 * What `GET /api/assets/{id}` says of one asset, whatever its visibility (a search applies its
 * default visibility and misses an archived or hidden photo). Only a 200 is an answer: `present`,
 * or `trashed` (`isTrashed`). EVERYTHING ELSE IS `unknown`, never "gone": Immich 3.3.3 checks
 * access first and answers the SAME 400 for an asset deleted for good, one the key's user cannot
 * see, and a LOCKED one (an API key never holds the elevated session locked assets need) - so a
 * 400 cannot tell a deleted photo from a locked one (re-review of #433, 2026-11-01). Deletion is
 * known only from Immich's own table, which the one-off run reads (`present`). Never throws.
 */
export async function assetPresence(
  fetchFn: typeof fetch,
  assetId: string
): Promise<AssetPresence> {
  const base = requireImmichBaseUrl();
  let res: Response;
  try {
    res = await fetchFn(`${base}/api/assets/${encodeURIComponent(assetId)}`, {
      signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
      headers: { 'x-api-key': IMMICH_API_KEY, Accept: 'application/json' },
    });
  } catch (e) {
    log.warn('asset check: no answer from Immich, unknown', { message: (e as Error).message });
    return 'unknown';
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    log.info('asset check: not readable, unknown (400 is deleted, unseen or locked)', {
      status: res.status,
    });
    return 'unknown';
  }
  const asset = (await res.json().catch(() => null)) as { id?: string; isTrashed?: boolean } | null;
  if (asset?.id !== assetId) {
    log.error('asset check answered another asset, or no JSON; unknown');
    return 'unknown';
  }
  return asset.isTrashed === true ? 'trashed' : 'present';
}
