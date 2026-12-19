import { env } from '#lib/server/env.ts';
import { createLogger } from '#lib/server/logger.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';

const log = createLogger('immich-album-delete');
const IMMICH_BASE_URL = env.IMMICH_BASE_URL ?? '';
const IMMICH_API_KEY = env.IMMICH_API_KEY ?? '';
const DELETE_BATCH_SIZE = 100;

/** One album of `GET /api/albums?assetId=`: only its id is read. */
interface ImmichAlbumRef {
  id?: string;
}

export interface OrphanedAssetDeleteResult {
  checked: number;
  deleted: number;
  skipped: number;
  verificationFailures: number;
  deleteError?: string;
}

/**
 * Deletes only assets that no longer belong to another Immich album.
 * Asset membership is checked after the requested album has been deleted, by asking Immich which
 * albums hold the asset (`GET /api/albums?assetId=`). Until 2026-12 it read an `albums` field of
 * `GET /api/assets/{id}`, which Immich never returns (v3 and v4 alike): every asset was reported
 * "albums missing" and nothing was ever deleted. An answer that is not a list is still a
 * verification failure: the asset is kept, never guessed orphaned. The deletion has no `force`, so
 * an orphan goes to Immich's bin (the admin "Corbeille"), recoverable there.
 */
export async function deleteOrphanedAlbumAssets(
  fetchFn: typeof fetch,
  albumId: string,
  assetIds: string[],
  baseUrl = IMMICH_BASE_URL,
  apiKey = IMMICH_API_KEY
): Promise<OrphanedAssetDeleteResult> {
  const uniqueAssetIds = [...new Set(assetIds.filter((id) => typeof id === 'string' && id))];
  const result: OrphanedAssetDeleteResult = {
    checked: uniqueAssetIds.length,
    deleted: 0,
    skipped: 0,
    verificationFailures: 0,
  };

  if (!baseUrl || uniqueAssetIds.length === 0) {
    return result;
  }

  const base = baseUrl.replace(/\/$/, '');
  const orphanedIds: string[] = [];

  for (const assetId of uniqueAssetIds) {
    try {
      const response = await fetchFn(`${base}/api/albums?assetId=${encodeURIComponent(assetId)}`, {
        signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
        headers: { 'x-api-key': apiKey, Accept: 'application/json' },
      });
      if (!response.ok) {
        result.verificationFailures++;
        result.skipped++;
        log.warn(`Could not verify album membership for asset ${assetId}: ${response.status}`);
        continue;
      }

      const albums = (await response.json()) as unknown;
      if (!Array.isArray(albums)) {
        result.verificationFailures++;
        result.skipped++;
        log.warn(`Could not verify album membership for asset ${assetId}: not a list of albums`);
        continue;
      }

      // Any entry that is not the deleted album keeps the asset, an entry without a readable id
      // included: a photo is only deleted on proof that no other album holds it.
      const belongsToAnotherAlbum = (albums as ImmichAlbumRef[]).some(
        (album) => album?.id !== albumId
      );
      if (belongsToAnotherAlbum) {
        result.skipped++;
      } else {
        orphanedIds.push(assetId);
      }
    } catch (error) {
      result.verificationFailures++;
      result.skipped++;
      log.warn(`Could not verify album membership for asset ${assetId}:`, error);
    }
  }

  for (let offset = 0; offset < orphanedIds.length; offset += DELETE_BATCH_SIZE) {
    const ids = orphanedIds.slice(offset, offset + DELETE_BATCH_SIZE);
    try {
      const response = await fetchFn(`${base}/api/assets`, {
        signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
        method: 'DELETE',
        headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      if (!response.ok) {
        result.deleteError = `Immich asset deletion failed: ${response.status}`;
        log.warn(result.deleteError);
        break;
      }
      result.deleted += ids.length;
    } catch (error) {
      result.deleteError = error instanceof Error ? error.message : 'Immich asset deletion failed';
      log.warn(result.deleteError, error);
      break;
    }
  }

  return result;
}
