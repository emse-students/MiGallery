import { env } from '#lib/server/env.ts';
import { createLogger } from '#lib/server/logger.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';

const log = createLogger('trash-context');

/** Immich's own default retention, used only when its configuration cannot be read (and logged). */
export const DEFAULT_TRASH_DAYS = 30;

export interface TrashContext {
  /** Days a deleted item stays in Immich's bin before it is purged for good. */
  trashDays: number;
  /** For each asked id, the names of the albums it belonged to (empty when unknown). */
  albums: Record<string, string[]>;
}

async function immichJson<T>(
  fetchFn: typeof fetch,
  route: string,
  quiet = false
): Promise<T | null> {
  const base = env.IMMICH_BASE_URL;
  if (!base) {
    if (!quiet) log.warn('Immich is not configured: no trash context');
    return null;
  }
  try {
    const res = await fetchFn(`${base}${route}`, {
      signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
      headers: { 'x-api-key': env.IMMICH_API_KEY ?? '' },
    });
    if (!res.ok) {
      if (!quiet) log.warn(`Immich answered ${res.status} for ${route.split('?')[0]}`);
      return null;
    }
    return (await res.json()) as T;
  } catch (e: unknown) {
    if (!quiet) log.warn(`Immich call failed for ${route.split('?')[0]}`, e);
    return null;
  }
}

/**
 * What the trash page shows next to an item that Immich's asset record does not carry: the
 * retention of the bin and the albums each item was in. Immich records NO deleter, so none is
 * claimed. Never throws: a failed lookup yields the default retention and empty album lists.
 */
export async function loadTrashContext(
  fetchFn: typeof fetch,
  ids: string[]
): Promise<TrashContext> {
  log.debug('loading trash context', { count: ids.length });
  const config = await immichJson<{ trashDays?: number }>(fetchFn, '/api/server/config', true);
  const trashDays =
    typeof config?.trashDays === 'number' && config.trashDays > 0
      ? config.trashDays
      : DEFAULT_TRASH_DAYS;
  if (typeof config?.trashDays !== 'number') {
    log.warn('trash retention unreadable, using the default', { trashDays });
  }

  const albums: Record<string, string[]> = {};
  // A down photo server fails every id the same way: the first failure is logged, the rest are
  // counted into one line, so a 50-id page does not write 50 identical warnings.
  let albumFailures = 0;
  await Promise.all(
    ids.map(async (id) => {
      const list = await immichJson<{ albumName?: string }[]>(
        fetchFn,
        `/api/albums?assetId=${encodeURIComponent(id)}`,
        true
      );
      if (list === null) albumFailures += 1;
      albums[id] = (list ?? []).map((a) => a.albumName ?? '').filter(Boolean);
    })
  );
  if (albumFailures > 0) {
    log.warn('album lookup failed for some items', { failed: albumFailures, asked: ids.length });
  }
  return { trashDays, albums };
}
