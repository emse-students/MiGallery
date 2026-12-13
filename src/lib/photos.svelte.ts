import { untrack } from 'svelte';
import { downloadInBatches } from '#lib/immich/download.ts';
import { withShareLink, withShareToken } from '#lib/share-link.ts';
import type { ImmichAsset } from '#lib/types/api.ts';
import { ensureError } from '#lib/ts-utils.ts';
import { consumeNDJSONStream } from '#lib/streaming.ts';
import { showConfirm } from '#lib/confirm.ts';
import { toast } from '#lib/toast.ts';
import { photosFailureMessage } from '#lib/photos-failure.ts';
import { m } from '#lib/paraglide/messages.js';
import {
  enterSelection,
  exitSelection,
  setInSelection,
  toggleAllInSelection,
  toggleInSelection,
  type Selection,
} from '#lib/selection.ts';

export type Asset = {
  id: string;
  originalFileName?: string;
  type?: string;
  date?: string | null;
  width?: number;
  height?: number;
  fileCreatedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  /** When Immich put the item in its bin (trash page only). */
  deletedAt?: string;
  isFavorite?: boolean;
  exifInfo?: {
    exifImageWidth?: number;
    exifImageHeight?: number;
  } | null;
  _raw?: ImmichAsset;
};

/** A grid entry from an asset-ndjson line; the layout reads `_raw.width/height`. */
function streamedAsset(asset: ImmichAsset): Asset {
  return {
    ...asset,
    date: asset.fileCreatedAt || asset.createdAt || asset.updatedAt || null,
    isFavorite: false,
    _raw: asset,
  };
}

export function formatDayLabel(dateStr: string | null) {
  if (!dateStr) {
    return m.albums_no_date();
  }
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) {
    return m.albums_no_date();
  }

  const year = d.getFullYear();
  const month = d.getMonth();
  const day = d.getDate();

  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const today = new Date();
  const todayYear = today.getFullYear();
  const todayMonth = today.getMonth();
  const todayDay = today.getDate();

  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const dMid = new Date(year, month, day);
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const tMid = new Date(todayYear, todayMonth, todayDay);
  const diff = Math.round((tMid.getTime() - dMid.getTime()) / (1000 * 60 * 60 * 24));

  if (diff === 0) {
    return m.photos_today();
  }
  if (diff === 1) {
    return m.photos_yesterday();
  }
  return dMid.toLocaleDateString(undefined, {
    weekday: 'long',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function groupByDay(list: Asset[]) {
  const out: Record<string, Asset[]> = {};
  for (const a of list) {
    const key = formatDayLabel(a.date || null);
    out[key] = out[key] || [];
    out[key].push(a);
  }
  return out;
}

export class PhotosState {
  #assets = $state<Asset[]>([]);
  #selectedAssets = $state<string[]>([]);
  #selecting = $state(false);
  #loading = $state(false);
  #hasLoaded = $state(false);
  #error = $state<string | null>(null);
  #imageUrl = $state<string | null>(null);
  #_prevImageUrl = $state<string | null>(null);
  #personName = $state<string>('');
  #memberId = $state<string>('');
  /** The album this state shows, when it shows one: a download reads the photos as that album's. */
  albumId: string | null = null;
  /** The `k` of the share link the album was opened with: downloads and the photo stream present it. */
  shareToken: string | null = null;
  #isDownloading = $state(false);
  #downloadProgress = $state(0);
  currentDownloadController: AbortController | null = null;

  get assets() {
    return this.#assets;
  }
  set assets(value) {
    this.#assets = value;
  }

  get selectedAssets() {
    return this.#selectedAssets;
  }
  set selectedAssets(value) {
    this.#selectedAssets = value;
  }

  get selecting() {
    return this.#selecting;
  }
  set selecting(value) {
    this.#selecting = value;
  }

  get loading() {
    return this.#loading;
  }
  set loading(value) {
    // Read UNTRACKED: a load is started from an effect (the album page), and a tracked read
    // here made that effect depend on `loading`, so every settle restarted the load - an
    // endless refetch with the spinner restarting every few frames.
    if (untrack(() => this.#loading) && !value) this.#hasLoaded = true;
    this.#loading = value;
  }

  /**
   * Whether a load has settled at least once (successfully or not). Before that, `loading` is
   * false and `assets` empty although nothing is known yet: the server render, and the first
   * frame before a page's effect starts its load. An empty state must wait for this, or it is
   * what a page shows first (R5 of docs/wiki/responsive-readings.md: "0 photos, this album is
   * empty" on every album opened from a link).
   */
  get hasLoaded() {
    return this.#hasLoaded;
  }

  get error() {
    return this.#error;
  }
  set error(value) {
    this.#error = value;
  }

  get imageUrl() {
    return this.#imageUrl;
  }
  set imageUrl(value) {
    this.#imageUrl = value;
  }

  get _prevImageUrl() {
    return this.#_prevImageUrl;
  }
  set _prevImageUrl(value) {
    this.#_prevImageUrl = value;
  }

  get personName() {
    return this.#personName;
  }
  set personName(value) {
    this.#personName = value;
  }

  /** The member whose photos are shown (their user id). */
  get memberId() {
    return this.#memberId;
  }
  set memberId(value) {
    this.#memberId = value;
  }

  get isDownloading() {
    return this.#isDownloading;
  }
  set isDownloading(value) {
    this.#isDownloading = value;
  }

  get downloadProgress() {
    return this.#downloadProgress;
  }
  set downloadProgress(value) {
    this.#downloadProgress = value;
  }

  /**
   * Loads ALL of a member's photos EXCEPT those in the PhotoCV album (lot A6: their face matches,
   * read by user id). Used by: "Mes photos" page.
   *
   * `profile.version` is the profile photo's asset id: when set, the header shows MiGallery's own
   * square crop (/api/users/{id}/avatar) and the id busts the browser cache so a freshly changed
   * photo shows immediately; without one there is no header photo.
   */
  async loadMember(userId: string, profile?: { name?: string | null; version?: string | null }) {
    if (!userId) {
      this.error = m.photos_no_profile();
      return;
    }

    this.loading = true;
    this.error = null;
    this.assets = [];
    this.imageUrl = null;
    this.personName = profile?.name ?? '';
    this.memberId = userId;

    try {
      const favoritesPromise = this.loadFavoritesSet();

      if (this._prevImageUrl) {
        URL.revokeObjectURL(this._prevImageUrl);
        this._prevImageUrl = null;
      }
      this.imageUrl = profile?.version
        ? `/api/users/${encodeURIComponent(userId)}/avatar?v=${encodeURIComponent(profile.version)}`
        : null;

      const res = await fetch(
        `/api/users/${encodeURIComponent(userId)}/photos-stream?in_album=false`
      );
      if (!res.ok) {
        throw new Error(photosFailureMessage(res.status, `HTTP ${res.status}`));
      }

      // eslint-disable-next-line svelte/prefer-svelte-reactivity
      const assetsMap = new Map<string, Asset>();

      try {
        await consumeNDJSONStream<{ asset: ImmichAsset }>(
          res,
          ({ asset }) => {
            assetsMap.set(asset.id, streamedAsset(asset));
          },
          undefined,
          () => {
            this.assets = Array.from(assetsMap.values());
            if (assetsMap.size > 0) {
              this.loading = false;
            }
          }
        );
      } catch (streamErr) {
        // The stream can be cut mid-way (e.g. a reverse-proxy idle timeout on
        // a saturated uplink). Photos already received must not be discarded:
        // only surface the error when nothing loaded.
        if (assetsMap.size === 0) {
          throw streamErr;
        }
        console.warn('photos-stream interrupted, keeping partial results', streamErr);
      }

      const favoriteSet = await favoritesPromise;
      this.assets = this.assets.map((a) => ({
        ...a,
        isFavorite: favoriteSet.has(a.id),
      }));

      this.loading = false;
    } catch (e: unknown) {
      this.error = (e as Error).message;
      this.loading = false;
    }
  }

  /**
   * Loads a member's photos IN the PhotoCV album (their face matches, lot A6).
   * Used by: Photos CV page ("Mes photos CV" tab)
   */
  async loadMyPhotosCV(userId: string): Promise<void> {
    if (!userId) {
      this.error = m.photos_no_profile();
      return;
    }

    this.loading = true;
    this.error = null;
    this.assets = [];

    try {
      // The same NDJSON stream as /mes-photos (loadMember), with in_album=true to keep the
      // PhotoCV portraits.
      const res = await fetch(
        `/api/users/${encodeURIComponent(userId)}/photos-stream?in_album=true`
      );

      if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        throw new Error(photosFailureMessage(res.status, text || `HTTP ${res.status}`));
      }

      // eslint-disable-next-line svelte/prefer-svelte-reactivity
      const assetsMap = new Map<string, Asset>();
      await consumeNDJSONStream<{ asset: ImmichAsset }>(
        res,
        ({ asset }) => {
          assetsMap.set(asset.id, streamedAsset(asset));
        },
        undefined,
        () => {
          this.assets = Array.from(assetsMap.values());
          if (assetsMap.size > 0) {
            this.loading = false;
          }
        }
      );

      this.loading = false;
    } catch (e: unknown) {
      this.error = (e as Error).message;
      this.loading = false;
    }
  }

  /**
   * Loads the first page of photos IN the PhotoCV album (pagination, 100 by default)
   * Used by: Photos CV page ("Toutes les photos CV" tab - mitvistes/admins only)
   */
  async loadAllPhotosCV(limit: number = 100): Promise<void> {
    this.loading = true;
    this.error = null;
    this.assets = [];
    this.photoCVCurrentPage = 1;

    try {
      const res = await fetch(`/api/people/album?page=1&limit=${limit}`);

      if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        throw new Error(text || `HTTP ${res.status}`);
      }

      const data = (await res.json()) as {
        assets?: ImmichAsset[];
        hasMore?: boolean;
        totalCount?: number;
        currentPage?: number;
      };
      const allAssets = data.assets || [];

      this.assets = allAssets.map((it) => ({
        ...it,
        date: it.fileCreatedAt || it.createdAt || it.updatedAt || null,
        isFavorite: false,
        _raw: it,
      }));
      this.photoCVHasMore = data.hasMore ?? false;
      this.photoCVTotalCount = data.totalCount ?? 0;
      this.photoCVCurrentPage = data.currentPage ?? 1;
    } catch (e: unknown) {
      this.error = (e as Error).message;
    } finally {
      this.loading = false;
    }
  }

  /**
   * Loads the next page of PhotoCV photos
   */
  async loadNextPagePhotosCV(limit: number = 100): Promise<void> {
    const nextPage = this.photoCVCurrentPage + 1;
    this.loading = true;
    this.error = null;

    try {
      const res = await fetch(`/api/people/album?page=${nextPage}&limit=${limit}`);

      if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        throw new Error(text || `HTTP ${res.status}`);
      }

      const data = (await res.json()) as {
        assets?: ImmichAsset[];
        hasMore?: boolean;
        totalCount?: number;
        currentPage?: number;
      };
      const pageAssets = data.assets || [];

      const newAssets = pageAssets.map((it) => ({
        ...it,
        date: it.fileCreatedAt || it.createdAt || it.updatedAt || null,
        isFavorite: false,
        _raw: it,
      }));
      this.assets = newAssets;
      this.photoCVHasMore = data.hasMore ?? false;
      this.photoCVTotalCount = data.totalCount ?? 0;
      this.photoCVCurrentPage = nextPage;
    } catch (e: unknown) {
      this.error = (e as Error).message;
    } finally {
      this.loading = false;
    }
  }

  /**
   * Loads the previous page of PhotoCV photos
   */
  async loadPrevPagePhotosCV(limit: number = 100): Promise<void> {
    const prevPage = Math.max(1, this.photoCVCurrentPage - 1);
    if (prevPage === this.photoCVCurrentPage) {
      return;
    }
    this.loading = true;
    this.error = null;

    try {
      const res = await fetch(`/api/people/album?page=${prevPage}&limit=${limit}`);

      if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        throw new Error(text || `HTTP ${res.status}`);
      }

      const data = (await res.json()) as {
        assets?: ImmichAsset[];
        hasMore?: boolean;
        totalCount?: number;
        currentPage?: number;
      };
      const pageAssets = data.assets || [];

      const newAssets = pageAssets.map((it) => ({
        ...it,
        date: it.fileCreatedAt || it.createdAt || it.updatedAt || null,
        isFavorite: false,
        _raw: it,
      }));
      this.assets = newAssets;
      this.photoCVHasMore = data.hasMore ?? false;
      this.photoCVTotalCount = data.totalCount ?? 0;
      this.photoCVCurrentPage = prevPage;
    } catch (e: unknown) {
      this.error = (e as Error).message;
    } finally {
      this.loading = false;
    }
  }

  /** The selection as one value, for the pure transitions of `#lib/selection.ts`. */
  get selection(): Selection {
    return { active: this.#selecting, ids: this.#selectedAssets };
  }
  set selection(value: Selection) {
    this.#selecting = value.active;
    this.#selectedAssets = value.ids;
  }

  /** Enters selection mode, with `id` already picked when a long-press started it. */
  enterSelection(id?: string) {
    this.selection = enterSelection(this.selection, id);
  }

  /** Leaves selection mode; the selection is cleared with it. */
  exitSelection() {
    this.selection = exitSelection();
  }

  /** Sets one tile's state explicitly (the desktop hover check). */
  toggleSelect(id: string, checked: boolean) {
    this.selection = setInSelection(this.selection, id, checked);
  }

  /** A tap on a tile while selecting: picks it or un-picks it; the mode stays on. */
  toggleInSelection(id: string) {
    this.selection = toggleInSelection(this.selection, id);
  }

  /** "Tout sélectionner": every id SHOWN, or none of them when all already are. */
  toggleAll(shownIds: readonly string[]) {
    this.selection = toggleAllInSelection(this.selection, shownIds);
  }

  async downloadSingle(id: string) {
    const asset = this.assets.find((x) => x.id === id);
    const res = await fetch(
      withShareLink(`/api/immich/assets/${id}/original`, {
        albumId: this.albumId,
        shareToken: this.shareToken,
      })
    );
    if (!res.ok) {
      throw new Error('Download error');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = asset?.originalFileName || id;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async downloadSelected(skipConfirm?: boolean) {
    if (this.selectedAssets.length === 0) {
      toast.error(m.photos_none_selected());
      return;
    }
    if (!skipConfirm) {
      const ok = await showConfirm(
        m.pg_download_archive_confirm({ count: this.selectedAssets.length }),
        m.common_download()
      );
      if (!ok) {
        return;
      }
    }

    if (this.currentDownloadController) {
      this.currentDownloadController.abort();
      this.currentDownloadController = null;
    }
    const controller = new AbortController();
    this.currentDownloadController = controller;
    this.isDownloading = true;
    this.downloadProgress = 0;
    try {
      await downloadInBatches(this.selectedAssets, 'mes-photos', {
        onProgress: (p) => {
          this.downloadProgress = p;
        },
        signal: controller.signal,
        albumId: this.albumId ?? undefined,
        shareToken: this.shareToken,
      });
      this.exitSelection();
    } catch (e: unknown) {
      const err = e as { name?: string; message?: string };
      if (err.name !== 'AbortError') {
        toast.error(m.photos_error({ message: err.message || m.common_unknown_error() }));
      }
    } finally {
      this.isDownloading = false;
      this.downloadProgress = 0;
      this.currentDownloadController = null;
    }
  }

  /**
   * Loads an album's assets with streaming and client cache
   * Used by: /albums/[id]
   */
  async loadAlbumWithStreaming(
    albumId: string,
    albumName?: string,
    visibility?: string,
    shareToken?: string | null
  ): Promise<void> {
    this.loading = true;
    this.error = null;
    this.assets = [];
    this.personName = albumName || 'Album';
    // A reload of the same album (after an upload, a change) keeps the link it was opened with.
    const token =
      shareToken !== undefined ? shareToken : this.albumId === albumId ? this.shareToken : null;
    this.albumId = albumId;
    this.shareToken = token;

    try {
      const qp = visibility ? `?visibility=${encodeURIComponent(visibility)}` : '';
      const res = await fetch(withShareToken(`/api/albums/${albumId}/assets-stream${qp}`, token));

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      // eslint-disable-next-line svelte/prefer-svelte-reactivity
      const assetsMap = new Map<string, Asset>();

      await consumeNDJSONStream<{ asset: ImmichAsset }>(
        res,
        ({ asset }) => {
          assetsMap.set(asset.id, streamedAsset(asset));
        },
        undefined,
        () => {
          this.assets = Array.from(assetsMap.values());
          if (assetsMap.size > 0) {
            this.loading = false;
          }
        }
      );

      this.loading = false;
    } catch (e: unknown) {
      this.error = (e as Error).message;
      this.loading = false;
    }
  }

  /**
   * Toggles the favorite status of an asset (stored locally per user)
   * @param assetId - Asset ID
   * @returns The new favorite status
   */
  async toggleFavorite(assetId: string): Promise<boolean> {
    const asset = this.assets.find((a) => a.id === assetId);
    if (!asset) {
      throw new Error('Asset not found');
    }

    const newFavoriteStatus = !asset.isFavorite;

    try {
      const res = await fetch('/api/favorites', {
        method: newFavoriteStatus ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetId }),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        throw new Error(text || `HTTP ${res.status}`);
      }

      this.assets = this.assets.map((a) =>
        a.id === assetId ? { ...a, isFavorite: newFavoriteStatus } : a
      );

      return newFavoriteStatus;
    } catch (e: unknown) {
      const err = ensureError(e);
      throw err;
    }
  }

  /**
   * Loads the user's favorites and returns a Set
   * Useful for loading in parallel with streaming
   */
  async loadFavoritesSet(): Promise<Set<string>> {
    try {
      const res = await fetch('/api/favorites');
      if (!res.ok) {
        // eslint-disable-next-line svelte/prefer-svelte-reactivity
        return new Set();
      }

      const data = (await res.json()) as { favorites: string[] };
      // eslint-disable-next-line svelte/prefer-svelte-reactivity
      return new Set(data.favorites);
    } catch (e: unknown) {
      console.warn('Error loading favorites:', e);
      // eslint-disable-next-line svelte/prefer-svelte-reactivity
      return new Set();
    }
  }

  /**
   * Returns the favorite assets
   */
  get favorites(): Asset[] {
    return this.assets.filter((a) => a.isFavorite);
  }

  /**
   * Returns the non-favorite assets
   */
  get nonFavorites(): Asset[] {
    return this.assets.filter((a) => !a.isFavorite);
  }

  #photoCVCurrentPage = $state(1);
  #photoCVHasMore = $state(false);
  #photoCVTotalCount = $state(0);

  get photoCVCurrentPage() {
    return this.#photoCVCurrentPage;
  }
  set photoCVCurrentPage(value) {
    this.#photoCVCurrentPage = value;
  }

  get photoCVHasMore() {
    return this.#photoCVHasMore;
  }
  set photoCVHasMore(value) {
    this.#photoCVHasMore = value;
  }

  get photoCVTotalCount() {
    return this.#photoCVTotalCount;
  }
  set photoCVTotalCount(value) {
    this.#photoCVTotalCount = value;
  }

  cleanup() {
    if (this.currentDownloadController) {
      this.currentDownloadController.abort();
      this.currentDownloadController = null;
    }
    if (this._prevImageUrl) {
      URL.revokeObjectURL(this._prevImageUrl);
      this._prevImageUrl = null;
    }
  }
}
