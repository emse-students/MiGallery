<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import { SvelteSet } from 'svelte/reactivity';
  import { ImageOff, RotateCcw, Trash2 } from '#lib/icons.ts';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import AdminPager from '#lib/components/AdminPager.svelte';
  import AdminRow from '#lib/components/AdminRow.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import ErrorState from '#lib/components/ErrorState.svelte';
  import LoadingState from '#lib/components/LoadingState.svelte';
  import PersonRows from '#lib/components/PersonRows.svelte';
  import PhotoModal from '#lib/components/PhotoModal.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { listHref, paginate, parsePage } from '#lib/admin/paging.ts';
  import { purgeDate } from '#lib/admin/trash.ts';
  import { showConfirm } from '#lib/confirm.ts';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import type { Asset } from '#lib/photos.svelte.ts';
  import { toast } from '#lib/toast.ts';
  import type { ImmichAsset } from '#lib/types/api.ts';

  const section = adminEntry('corbeille');
  const base = '/admin/corbeille';
  /** Items per page: the ids of the whole bin are listed once (cheap), the details of ONE page are read. */
  const PAGE = 50;
  const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

  let loading = $state(true);
  let detailsLoading = $state(false);
  let error = $state<string | null>(null);
  /** The ids of everything in the bin. */
  let ids = $state<string[]>([]);
  /** The details of the shown page. */
  let assets = $state<Asset[]>([]);
  const selected = new SvelteSet<string>();
  let showPhotoModal = $state(false);
  let modalAssetId = $state('');
  let acting = $state(false);

  // The bin's retention and each item's origin albums, read after the items (a failure only leaves
  // those lines out: the items themselves stay usable).
  let trashDays = $state<number | null>(null);
  let originAlbums = $state<Record<string, string[]>>({});
  let missing = $state<Record<string, boolean>>({});

  const paged = $derived(paginate(ids, parsePage(page.url.searchParams.get('page')), PAGE));
  const pageKey = $derived(paged.items.join(','));

  /** Lists the ids of the whole bin: one request per month bucket, no asset detail yet. */
  async function loadIds() {
    console.debug('[corbeille] listing the bin');
    loading = true;
    error = null;
    try {
      const bucketsRes = await fetch('/api/immich/timeline/buckets?isTrashed=true&size=MONTH');
      if (!bucketsRes.ok) {
        console.error('[corbeille] buckets fetch failed', bucketsRes.status);
        throw new Error(m.trash_load_error());
      }
      const buckets = (await bucketsRes.json()) as { timeBucket: string; count: number }[];
      const all: string[] = [];
      for (const bucket of Array.isArray(buckets) ? buckets : []) {
        try {
          const res = await fetch(
            `/api/immich/timeline/bucket?timeBucket=${bucket.timeBucket}&isTrashed=true&size=MONTH`
          );
          if (!res.ok) {
            console.warn('[corbeille] bucket fetch failed', bucket.timeBucket, res.status);
            continue;
          }
          const data = (await res.json()) as { id: string[] };
          if (Array.isArray(data.id)) {
            all.push(...data.id);
          }
        } catch (e: unknown) {
          console.warn('[corbeille] bucket fetch error', bucket.timeBucket, e);
        }
      }
      ids = all;
    } catch (err: unknown) {
      console.error('[corbeille] listing failed', err);
      error = err instanceof Error ? err.message : m.common_unknown_error();
    } finally {
      loading = false;
    }
  }

  /** Reads the details of the ids of the shown page, a few at a time. */
  async function loadDetails(pageIds: string[]) {
    console.debug('[corbeille] reading one page', pageIds.length);
    detailsLoading = true;
    const results: ImmichAsset[] = [];
    const concurrency = 8;
    for (let i = 0; i < pageIds.length; i += concurrency) {
      const batch = pageIds.slice(i, i + concurrency);
      const got = await Promise.all(
        batch.map(async (id) => {
          try {
            const res = await fetch(`/api/immich/assets/${id}`);
            if (!res.ok) {
              console.warn('[corbeille] asset fetch failed', id, res.status);
              return null;
            }
            return (await res.json()) as ImmichAsset;
          } catch (e: unknown) {
            console.warn('[corbeille] asset fetch error', id, e);
            return null;
          }
        })
      );
      results.push(...(got.filter((r) => r) as ImmichAsset[]));
    }
    // A page left behind while this ran is not shown: only the page asked for last wins.
    if (pageIds.join(',') !== untrack(() => pageKey)) {
      console.debug('[corbeille] a newer page was asked, this one is dropped');
      return;
    }
    assets = results.map((it) => ({
      ...it,
      date: it.deletedAt || it.takenAt || it.fileCreatedAt || it.updatedAt || null,
    }));
    detailsLoading = false;
    void loadContext(assets.map((a) => a.id));
  }

  $effect(() => {
    if (loading || error) return;
    const pageIds = paged.items;
    untrack(() => {
      if (pageIds.length === 0) {
        assets = [];
        detailsLoading = false;
        return;
      }
      void loadDetails(pageIds);
    });
  });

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

  /** Takes these ids out of the list and the screen after a restore or a purge. */
  function forget(done: string[]) {
    const gone = new Set(done);
    ids = ids.filter((id) => !gone.has(id));
    assets = assets.filter((a) => !gone.has(a.id));
    for (const id of done) selected.delete(id);
  }

  function toggle(id: string) {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
  }

  function selectPage() {
    for (const asset of assets) selected.add(asset.id);
  }

  async function restoreAssets(assetIds: string[]) {
    const ok = await showConfirm(
      m.trash_restore_confirm({ count: assetIds.length }),
      m.trash_restore_title(),
      m.trash_restore()
    );
    if (!ok) {
      console.debug('[corbeille] restore cancelled');
      return;
    }
    acting = true;
    try {
      const res = await fetch('/api/immich/trash/restore/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: assetIds }),
      });
      if (!res.ok && res.status !== 204) {
        const errText = await res.text().catch(() => res.statusText);
        console.error('[corbeille] restore refused', { status: res.status, body: errText });
        throw new Error(errText || m.trash_restore_failed());
      }
      forget(assetIds);
      toast.success(m.trash_restore_success({ count: assetIds.length }));
    } catch (e: unknown) {
      toast.error(m.common_error_detail({ error: (e as Error).message }));
    } finally {
      acting = false;
    }
  }

  async function deleteAssetsPermanently(assetIds: string[]) {
    const ok = await showConfirm(
      m.trash_delete_confirm({ count: assetIds.length }),
      m.trash_delete_perm(),
      m.trash_delete_perm()
    );
    if (!ok) {
      console.debug('[corbeille] purge cancelled');
      return;
    }
    acting = true;
    try {
      if (!assetIds.every((id) => UUID.test(id))) {
        throw new Error(m.trash_delete_failed());
      }
      const res = await fetch('/api/immich/assets', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: assetIds, force: true }),
      });
      if (!res.ok && res.status !== 204) {
        const errText = await res.text().catch(() => res.statusText);
        console.error('[corbeille] purge refused', { status: res.status, body: errText });
        throw new Error(errText || m.trash_delete_failed());
      }
      forget(assetIds);
      toast.success(m.trash_delete_success({ count: assetIds.length }));
    } catch (e: unknown) {
      toast.error(m.common_error_detail({ error: (e as Error).message }));
    } finally {
      acting = false;
    }
  }

  onMount(() => {
    void loadIds();
  });
</script>

<svelte:head>
  <title>{section.label()} - {m.adm_page_title()}</title>
</svelte:head>

<AdminPage
  title={section.label()}
  subtitle={section.summary()}
  icon={section.icon}
  maxWidth="1100px"
>
  {#if error}
    <ErrorState title={error} onRetry={loadIds} />
  {:else if loading}
    <LoadingState label={m.trash_loading()} />
  {:else if ids.length === 0}
    <EmptyState icon={Trash2} title={m.trash_empty()} size="md" />
  {:else}
    <div class="toolbar">
      <p class="count">
        <strong>{ids.length}</strong>
        {m.trash_items_in_bin({ count: ids.length })}
      </p>
      <div class="bulk">
        <button type="button" class="btn" onclick={selectPage} disabled={assets.length === 0}>
          {m.pg_select_all()}
        </button>
        <button
          type="button"
          class="btn"
          onclick={() => selected.clear()}
          disabled={selected.size === 0}
        >
          {m.pg_deselect_all()}
        </button>
        <button
          type="button"
          class="btn"
          disabled={selected.size === 0 || acting}
          onclick={() => void restoreAssets([...selected])}
        >
          <RotateCcw size={16} />
          {m.trash_restore_count({ count: selected.size })}
        </button>
        <button
          type="button"
          class="btn danger"
          disabled={selected.size === 0 || acting}
          onclick={() => void deleteAssetsPermanently([...selected])}
        >
          <Trash2 size={16} />
          {m.trash_delete_perm_count({ count: selected.size })}
        </button>
      </div>
    </div>

    {#if detailsLoading}
      <LoadingState label={m.trash_loading()} />
    {:else}
      <PersonRows testid="trash-rows">
        {#each assets as asset (asset.id)}
          <AdminRow
            title={asset.originalFileName || asset.id}
            lines={[
              originAlbums[asset.id]?.length
                ? m.trash_origin({ albums: originAlbums[asset.id].join(', ') })
                : m.trash_origin_unknown(),
              [
                asset.deletedAt ? m.trash_deleted_on({ date: dayFormat(asset.deletedAt) }) : '',
                trashDays !== null && purgeDate(asset.deletedAt, trashDays)
                  ? m.trash_purge_on({ date: dayFormat(purgeDate(asset.deletedAt, trashDays)) })
                  : '',
              ]
                .filter(Boolean)
                .join(' · '),
            ]}
          >
            {#snippet leading()}
              <input
                type="checkbox"
                class="pick"
                checked={selected.has(asset.id)}
                onchange={() => toggle(asset.id)}
                aria-label={asset.originalFileName || asset.id}
              />
              <button
                type="button"
                class="thumb"
                onclick={() => {
                  modalAssetId = asset.id;
                  showPhotoModal = true;
                }}
              >
                {#if missing[asset.id]}
                  <span
                    class="missing"
                    data-testid="trash-missing-media"
                    title={m.trash_media_missing()}
                  >
                    <ImageOff size={20} />
                  </span>
                {:else}
                  <img
                    src={`/api/immich/assets/${asset.id}/thumbnail?size=thumbnail`}
                    alt=""
                    loading="lazy"
                    onerror={() => (missing = { ...missing, [asset.id]: true })}
                  />
                {/if}
              </button>
            {/snippet}
            {#snippet actions()}
              <button
                type="button"
                class="btn"
                disabled={acting}
                onclick={() => void restoreAssets([asset.id])}
              >
                <RotateCcw size={16} />
                {m.trash_restore()}
              </button>
              <button
                type="button"
                class="btn danger"
                disabled={acting}
                onclick={() => void deleteAssetsPermanently([asset.id])}
              >
                <Trash2 size={16} />
                {m.trash_delete_perm()}
              </button>
            {/snippet}
          </AdminRow>
        {/each}
      </PersonRows>
      <AdminPager
        paging={paged}
        hrefFor={(p) => listHref(base, page.url.searchParams, { page: p })}
      />
    {/if}
  {/if}

  {#if showPhotoModal && modalAssetId}
    <PhotoModal
      assetId={modalAssetId}
      {assets}
      onClose={() => {
        showPhotoModal = false;
        modalAssetId = '';
      }}
      onAssetDeleted={(id) => forget([id])}
    />
  {/if}
</AdminPage>

<style>
  .toolbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.75rem 1rem;
    margin-bottom: 1rem;
  }
  .count {
    margin: 0;
    color: var(--text-secondary);
  }
  .bulk {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  .pick {
    width: 1.25rem;
    height: 1.25rem;
    accent-color: var(--accent);
    cursor: pointer;
  }
  .thumb {
    width: 3.5rem;
    height: 3.5rem;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    overflow: hidden;
    background: var(--bg-tertiary);
    cursor: pointer;
  }
  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .missing {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    color: var(--text-muted);
  }
</style>
