<script lang="ts">
  import { isStaffRole } from '#lib/roles.ts';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { Trash2, X, SquareCheck, Square, ArrowLeft, ImageOff } from '@lucide/svelte';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';

  const section = adminEntry('corbeille');
  import EmptyState from '#lib/components/EmptyState.svelte';
  import LoadingState from '#lib/components/LoadingState.svelte';
  import ErrorState from '#lib/components/ErrorState.svelte';
  import LazyImage from '#lib/components/LazyImage.svelte';
  import PhotoModal from '#lib/components/PhotoModal.svelte';
  import Modal from '#lib/components/Modal.svelte';
  import { groupByDay } from '#lib/photos.svelte.ts';
  import type { User, ImmichAsset } from '#lib/types/api.ts';
  import type { Asset } from '#lib/photos.svelte.ts';
  import { toast } from '#lib/toast.ts';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { purgeDate } from '#lib/admin/trash.ts';

  let loading = $state(false);
  let error = $state<string | null>(null);
  let assets = $state<Asset[]>([]);
  let selectedAssets = $state<string[]>([]);
  let selecting = $state(false);
  let showPhotoModal = $state(false);
  let modalAssetId = $state<string>('');

  // The bin's retention and each item's origin albums, read after the items (a failure only leaves
  // those lines out: the items themselves stay usable).
  let trashDays = $state<number | null>(null);
  let originAlbums = $state<Record<string, string[]>>({});
  let missing = $state<Record<string, boolean>>({});

  let progress = $state<number>(0);
  let totalToLoad = $state<number>(0);

  let showConfirmModal = $state(false);
  let confirmModalConfig = $state<{
    title: string;
    message: string;
    confirmText?: string;
    onConfirm: () => void;
  } | null>(null);

  let userRole = $derived((page.data.session?.user as User)?.role || 'user');
  let canAccess = $derived(isStaffRole(userRole));

  async function fetchTrashedAssets() {
    loading = true;
    error = null;
    assets = [];
    progress = 0;
    totalToLoad = 0;

    try {
      const bucketsRes = await fetch('/api/immich/timeline/buckets?isTrashed=true&size=MONTH');
      if (!bucketsRes.ok) {
        console.error('Buckets fetch failed:', bucketsRes.statusText);
        throw new Error(m.trash_load_error());
      }

      const buckets = (await bucketsRes.json()) as { timeBucket: string; count: number }[];
      if (!Array.isArray(buckets) || buckets.length === 0) {
        assets = [];
        return;
      }

      const allAssetIds: string[] = [];
      for (const bucket of buckets) {
        try {
          const bucketRes = await fetch(
            `/api/immich/timeline/bucket?timeBucket=${bucket.timeBucket}&isTrashed=true&size=MONTH`
          );
          if (!bucketRes.ok) {
            console.warn(`Bucket ${bucket.timeBucket} fetch failed:`, bucketRes.statusText);
            continue;
          }
          const bucketData = (await bucketRes.json()) as { id: string[] };
          if (Array.isArray(bucketData.id) && bucketData.id.length > 0) {
            allAssetIds.push(...bucketData.id);
          }
        } catch (e: unknown) {
          console.warn('Bucket fetch error', bucket, e);
        }
      }

      totalToLoad = allAssetIds.length;
      if (totalToLoad === 0) {
        assets = [];
        return;
      }

      const concurrency = 8;
      const results: ImmichAsset[] = [];

      for (let i = 0; i < allAssetIds.length; i += concurrency) {
        const batch = allAssetIds.slice(i, i + concurrency);
        const promises = batch.map(async (id) => {
          try {
            const res = await fetch(`/api/immich/assets/${id}`);
            if (!res.ok) {
              console.warn('Asset fetch failed', id, res.status);
              return null;
            }
            const data = (await res.json()) as ImmichAsset;
            return data;
          } catch (e: unknown) {
            console.warn('Asset fetch error', id, e);
            return null;
          } finally {
            progress = progress + 1;
          }
        });

        const batchResults = await Promise.all(promises);
        results.push(...(batchResults.filter((r) => r) as ImmichAsset[]));
      }

      assets = results.map((it) => ({
        ...it,
        date: it.deletedAt || it.takenAt || it.fileCreatedAt || it.updatedAt || null,
      }));
      void loadContext(assets.map((a) => a.id));
    } catch (err: unknown) {
      console.error('Error:', err);
      error = err instanceof Error ? err.message : m.common_unknown_error();
    } finally {
      loading = false;
    }
  }

  const dayFormat = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleDateString(getLocale(), { dateStyle: 'long' }) : '';

  async function loadContext(ids: string[]) {
    console.debug('[corbeille] loading the origin albums', ids.length);
    for (let i = 0; i < ids.length; i += 50) {
      try {
        const res = await fetch('/api/admin/trash-context', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: ids.slice(i, i + 50) }),
        });
        if (!res.ok) {
          console.warn('[corbeille] trash context refused', res.status);
          continue;
        }
        const ctx = (await res.json()) as { trashDays: number; albums: Record<string, string[]> };
        trashDays = ctx.trashDays;
        originAlbums = { ...originAlbums, ...ctx.albums };
      } catch (e: unknown) {
        console.warn('[corbeille] trash context failed', e);
      }
    }
  }

  function handlePhotoClick(id: string, event?: Event) {
    if (selecting) {
      event?.preventDefault();
      const isSelected = selectedAssets.includes(id);
      toggleSelect(id, !isSelected);
    } else {
      modalAssetId = id;
      showPhotoModal = true;
    }
  }

  function toggleSelect(id: string, checked: boolean) {
    if (checked) {
      if (!selectedAssets.includes(id)) {
        selectedAssets = [...selectedAssets, id];
        if (!selecting) selecting = true;
      }
    } else {
      selectedAssets = selectedAssets.filter((x) => x !== id);
      if (selectedAssets.length === 0) selecting = false;
    }
  }

  function selectAll() {
    selectedAssets = assets.map((a) => a.id);
  }

  function deselectAll() {
    selectedAssets = [];
    selecting = false;
  }

  async function restoreAssets(assetIds: string[]) {
    confirmModalConfig = {
      title: m.trash_restore_title(),
      message: m.trash_restore_confirm({ count: assetIds.length }),
      confirmText: m.trash_restore(),
      onConfirm: async () => {
        showConfirmModal = false;
        try {
          const res = await fetch('/api/immich/trash/restore/assets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: assetIds }),
          });

          if (!res.ok && res.status !== 204) {
            const errText = await res.text().catch(() => res.statusText);
            console.error('Restore error:', { status: res.status, body: errText });
            throw new Error(errText || m.trash_restore_failed());
          }

          assets = assets.filter((a) => !assetIds.includes(a.id));
          selectedAssets = [];
          selecting = false;

          toast.success(m.trash_restore_success({ count: assetIds.length }));
        } catch (e: unknown) {
          toast.error(m.common_error_detail({ error: (e as Error).message }));
        }
      },
    };
    showConfirmModal = true;
  }

  async function deleteAssetsPermanently(assetIds: string[]) {
    confirmModalConfig = {
      title: m.trash_delete_perm(),
      message: m.trash_delete_confirm({ count: assetIds.length }),
      confirmText: m.trash_delete_perm(),
      onConfirm: async () => {
        showConfirmModal = false;
        try {
          const uuidRe =
            /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
          for (const id of assetIds) {
            if (!uuidRe.test(id)) {
              throw new Error(m.trash_delete_failed());
            }
          }

          const res = await fetch('/api/immich/assets', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ids: assetIds,
              force: true,
            }),
          });

          if (!res.ok && res.status !== 204) {
            const errText = await res.text().catch(() => res.statusText);
            console.error('Permanent delete error:', { status: res.status, body: errText });
            throw new Error(errText || m.trash_delete_failed());
          }

          assets = assets.filter((a) => !assetIds.includes(a.id));
          selectedAssets = [];
          selecting = false;

          toast.success(m.trash_delete_success({ count: assetIds.length }));
        } catch (e: unknown) {
          toast.error(m.common_error_detail({ error: (e as Error).message }));
        }
      },
    };
    showConfirmModal = true;
  }

  function getAspectRatio(asset: Asset): number {
    if (asset.exifInfo?.exifImageWidth && asset.exifInfo?.exifImageHeight) {
      return asset.exifInfo.exifImageWidth / asset.exifInfo.exifImageHeight;
    }
    if (asset._raw?.exifInfo?.exifImageWidth && asset._raw?.exifInfo?.exifImageHeight) {
      return asset._raw.exifInfo.exifImageWidth / asset._raw.exifInfo.exifImageHeight;
    }
    if (asset._raw?.width && asset._raw?.height) {
      return asset._raw.width / asset._raw.height;
    }
    return 3 / 2;
  }

  onMount(() => {
    if (!canAccess) {
      goto('/');
      return;
    }
    fetchTrashedAssets();
  });
</script>

<svelte:head>
  <title>{section.label()} - {m.adm_page_title()}</title>
</svelte:head>

<AdminPage
  title={section.label()}
  subtitle={section.summary()}
  icon={section.icon}
  maxWidth="1200px"
>
  {#if error}
    <ErrorState title={error} onRetry={fetchTrashedAssets} />
  {/if}

  {#if loading}
    <LoadingState label={m.trash_loading()} />
  {/if}

  {#if !loading && !error && assets.length === 0}
    <EmptyState icon={Trash2} title={m.trash_empty()} size="md" />
  {/if}

  {#if assets.length > 0}
    <div class="toolbar">
      <div class="items-count">
        <strong>{assets.length}</strong>
        {m.trash_items_in_bin({ count: assets.length })}
      </div>

      <div class="toolbar-actions">
        <button
          type="button"
          onclick={() => (selecting = !selecting)}
          class="rounded-lg px-3 py-2 {selecting
            ? 'bg-gray-600 hover:bg-gray-700'
            : 'bg-blue-600 hover:bg-blue-700'} flex cursor-pointer items-center gap-2 border-0 text-white"
        >
          {#if selecting}
            <X size={16} />
          {:else}
            <SquareCheck size={16} />
          {/if}
          {selecting ? m.common_cancel() : m.trash_select()}
        </button>
      </div>
    </div>

    {#if selecting && selectedAssets.length > 0}
      <div class="selection-toolbar">
        <div class="selection-count">
          <SquareCheck size={18} />
          {m.pg_selected_count({ count: selectedAssets.length })}
        </div>
        <div class="selection-actions">
          <button type="button" onclick={selectAll} class="px-2 py-2">
            <SquareCheck size={16} />
            {m.pg_select_all()}
          </button>
          <button type="button" onclick={deselectAll} class="bg-gray-400 px-2 py-2">
            <Square size={16} />
            {m.pg_deselect_all()}
          </button>
          <button
            type="button"
            onclick={() => restoreAssets(selectedAssets)}
            class="bg-emerald-600 px-2 py-2 hover:bg-emerald-700"
          >
            <ArrowLeft size={16} />
            {m.trash_restore_count({ count: selectedAssets.length })}
          </button>
          <button
            type="button"
            onclick={() => deleteAssetsPermanently(selectedAssets)}
            class="btn-delete-selection px-2 py-2 text-white"
          >
            <Trash2 size={16} />
            {m.trash_delete_perm_count({ count: selectedAssets.length })}
          </button>
        </div>
      </div>
    {/if}

    {#each Object.entries(groupByDay(assets)) as [dayLabel, items] (dayLabel)}
      <h3 class="day-label">{dayLabel}</h3>
      <div class="photos-flex {selecting ? 'selection-mode' : ''}">
        {#each items as asset (asset.id)}
          {@const aspectRatio = getAspectRatio(asset)}
          {@const flexBasis = aspectRatio * 220}
          {@const flexGrow = aspectRatio * 100}
          <div
            class="photo-card surface {selectedAssets.includes(asset.id) ? 'selected' : ''}"
            style="flex-basis: {flexBasis}px; flex-grow: {flexGrow};"
            role="button"
            tabindex="0"
            onclick={(e) => handlePhotoClick(asset.id, e)}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handlePhotoClick(asset.id, e);
              }
            }}
          >
            <div class="selection-checkbox {selectedAssets.includes(asset.id) ? 'checked' : ''}">
              <input
                type="checkbox"
                checked={selectedAssets.includes(asset.id)}
                onchange={(e) => toggleSelect(asset.id, (e.target as HTMLInputElement).checked)}
                onclick={(e) => e.stopPropagation()}
              />
            </div>

            {#if !selecting}
              <button
                type="button"
                class="restore-btn"
                title={m.trash_restore()}
                onclick={(e) => {
                  e.stopPropagation();
                  restoreAssets([asset.id]);
                }}
              >
                <ArrowLeft size={16} />
              </button>
              <button
                type="button"
                class="delete-permanent-btn"
                title={m.trash_delete_perm()}
                onclick={(e) => {
                  e.stopPropagation();
                  deleteAssetsPermanently([asset.id]);
                }}
              >
                <Trash2 size={16} />
              </button>
            {/if}

            {#if missing[asset.id]}
              <div class="missing-media" data-testid="trash-missing-media">
                <ImageOff size={28} />
                <span>{m.trash_media_missing()}</span>
              </div>
            {:else}
              <LazyImage
                src={`/api/immich/assets/${asset.id}/thumbnail?size=thumbnail`}
                alt={asset.originalFileName || m.common_photo()}
                isVideo={asset.type === 'VIDEO'}
                onError={() => (missing = { ...missing, [asset.id]: true })}
              />
            {/if}

            <div class="photo-info" title={asset.originalFileName || asset.id}>
              <span class="photo-name">{asset.originalFileName || asset.id}</span>
              <span class="photo-meta" data-testid="trash-origin">
                {originAlbums[asset.id]?.length
                  ? m.trash_origin({ albums: originAlbums[asset.id].join(', ') })
                  : m.trash_origin_unknown()}
              </span>
              {#if asset.deletedAt}
                <span class="photo-meta"
                  >{m.trash_deleted_on({ date: dayFormat(asset.deletedAt) })}</span
                >
              {/if}
              {#if trashDays !== null && purgeDate(asset.deletedAt, trashDays)}
                <span class="photo-meta">
                  {m.trash_purge_on({ date: dayFormat(purgeDate(asset.deletedAt, trashDays)) })}
                </span>
              {/if}
            </div>
          </div>
        {/each}
        <div class="flex-spacer"></div>
        <div class="flex-spacer"></div>
        <div class="flex-spacer"></div>
      </div>
    {/each}
  {/if}

  {#if showPhotoModal && modalAssetId}
    <PhotoModal
      assetId={modalAssetId}
      {assets}
      onClose={() => {
        showPhotoModal = false;
        modalAssetId = '';
        assets = [...assets];
      }}
      onAssetDeleted={(id) => {
        assets = assets.filter((a) => a.id !== id);
      }}
    />
  {/if}

  {#if showConfirmModal && confirmModalConfig}
    <Modal
      bind:show={showConfirmModal}
      title={confirmModalConfig.title}
      type="confirm"
      confirmText={confirmModalConfig.confirmText}
      onConfirm={confirmModalConfig.onConfirm}
      onCancel={() => (showConfirmModal = false)}
    >
      <p style="white-space: pre-wrap;">{confirmModalConfig.message}</p>
    </Modal>
  {/if}
</AdminPage>

<style>
  .toolbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 1.5rem;
    flex-wrap: wrap;
    gap: 1rem;
  }

  .toolbar-actions {
    display: flex;
    gap: 0.5rem;
  }

  .selection-toolbar {
    background: rgba(255, 255, 255, 0.05);
    border-radius: var(--radius-md);
    padding: 1rem 1.5rem;
    margin-bottom: 1.5rem;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 1rem;
  }

  .selection-count {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-weight: 600;
    color: var(--text-primary);
  }

  .selection-actions {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .selection-actions button {
    padding: 0.5rem 1rem;
    border: none;
    border-radius: var(--radius-xs);
    font-weight: 500;
    cursor: pointer;
    transition: all 0.2s;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    color: white;
  }

  .items-count {
    margin-bottom: 2rem;
    font-size: 0.9375rem;
    color: var(--text-secondary);
  }

  .day-label {
    margin-top: 3rem;
    margin-bottom: 1.5rem;
    font-size: 0.9375rem;
    font-weight: 600;
    color: var(--text-secondary);
    text-transform: uppercase;
    letter-spacing: 0.1em;
    opacity: 0.6;
  }

  .day-label:first-of-type {
    margin-top: 0;
  }

  /* Masonry layout like Mes photos */
  .photos-flex {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-bottom: 2rem;
  }

  .photos-flex::after {
    content: '';
    flex-grow: 999999999;
  }

  .flex-spacer {
    content: '';
    flex-grow: 999999999;
    margin: 0;
    padding: 0;
    height: 0;
  }

  .photo-card {
    position: relative;
    margin: 2px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.06);
    border-radius: var(--radius-xs);
    overflow: hidden;
    transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
    cursor: pointer;
    user-select: none;
    border: 2px solid transparent;
    will-change: transform;
    height: 220px;
    opacity: 0;
    animation: photoFadeIn 0.5s ease-out forwards;
  }

  /* Flat (ui-redesign #25): no lift on hover, and a selected card is a solid ring, not a glow. */
  .photo-card:hover {
    border-color: var(--surface-border-hover);
    z-index: 10;
  }

  .photo-card.selected {
    border-color: var(--accent);
    outline: 3px solid color-mix(in srgb, var(--accent) 30%, transparent);
  }

  @keyframes photoFadeIn {
    from {
      opacity: 0;
      transform: scale(0.95) translateY(10px);
    }
    to {
      opacity: 1;
      transform: scale(1) translateY(0);
    }
  }

  .photo-card :global(.lazy-image-container) {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
  }

  .photo-card :global(.lazy-image) {
    transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
    object-fit: cover;
  }

  .photo-card:hover :global(.lazy-image) {
    transform: scale(1.05);
  }

  .photo-info {
    padding: 0.75rem;
    font-size: 0.75rem;
    color: white;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    background: linear-gradient(to top, rgba(0, 0, 0, 0.8), transparent);
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    /* always shown: the origin and the purge date matter, and a phone has no hover */
    pointer-events: none;
  }

  .restore-btn {
    position: absolute;
    top: 0.625rem;
    right: 0.625rem;
    z-index: 10;
    padding: 0.5rem;
    width: 36px;
    height: 36px;
    background: color-mix(in srgb, var(--success) 90%, transparent);
    border: none;
    border-radius: var(--radius-sm, 6px);
    color: white;
    cursor: pointer;
    opacity: 0;
    transition: all 0.2s ease;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .photo-card:hover .restore-btn {
    opacity: 1;
  }

  .restore-btn:hover {
    background: var(--success);
    transform: scale(1.1);
  }

  .delete-permanent-btn {
    position: absolute;
    bottom: 0.625rem;
    right: 0.625rem;
    z-index: 10;
    padding: 0.5rem;
    width: 36px;
    height: 36px;
    background: color-mix(in srgb, var(--error-hover) 90%, transparent);
    border: none;
    border-radius: var(--radius-sm, 6px);
    color: white;
    cursor: pointer;
    opacity: 0;
    transition: all 0.2s ease;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .photo-card:hover .delete-permanent-btn {
    opacity: 1;
  }

  .delete-permanent-btn:hover {
    background: var(--error-hover);
    transform: scale(1.1);
  }

  .selection-checkbox {
    position: absolute;
    top: 0.625rem;
    left: 0.625rem;
    z-index: 5;
    opacity: 0;
    transition: opacity 0.2s ease;
  }

  .selection-mode .selection-checkbox,
  .photo-card:hover .selection-checkbox {
    opacity: 1;
  }

  .selection-checkbox.checked {
    opacity: 1;
  }

  .selection-checkbox input[type='checkbox'] {
    width: 1.25rem;
    height: 1.25rem;
    cursor: pointer;
    accent-color: var(--accent);
  }

  .photo-card.selected {
    outline: 3px solid var(--accent, #3b82f6);
    outline-offset: -3px;
  }

  .btn-delete-selection {
    background: var(--error-hover) !important;
  }

  .btn-delete-selection:hover:not(:disabled) {
    background: var(--error-hover) !important;
  }

  @media (max-width: 768px) {
    .photos-flex {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
      gap: 0.75rem;
    }

    .photo-card {
      margin: 0;
      height: 160px;
    }

    .flex-spacer {
      display: none;
    }
  }

  @media (max-width: 480px) {
    .photos-flex {
      grid-template-columns: repeat(2, 1fr);
    }
  }

  .missing-media {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    min-height: 8rem;
    padding: 1rem;
    color: var(--text-muted);
    font-size: 0.85rem;
    text-align: center;
    background: var(--bg-tertiary);
  }
  .photo-name {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .photo-meta {
    display: block;
    font-size: 0.75rem;
    color: rgba(255, 255, 255, 0.85);
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
