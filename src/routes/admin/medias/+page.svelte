<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import AdminPager from '#lib/components/AdminPager.svelte';
  import AdminRow from '#lib/components/AdminRow.svelte';
  import AdminSearch from '#lib/components/AdminSearch.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import ErrorState from '#lib/components/ErrorState.svelte';
  import LoadingState from '#lib/components/LoadingState.svelte';
  import Modal from '#lib/components/Modal.svelte';
  import PersonRows from '#lib/components/PersonRows.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { listHref } from '#lib/admin/paging.ts';
  import { serverFailure } from '#lib/admin/server-failure.ts';
  import { formatFileSize } from '#lib/viewer-info.ts';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import {
    CircleAlert,
    Film,
    FolderPlus,
    ImageOff,
    Images,
    Layers,
    RefreshCw,
    ScanSearch,
    Trash2,
  } from '#lib/icons.ts';
  import { m } from '#lib/paraglide/messages.js';
  import { toast } from '#lib/toast.ts';
  import { showConfirm } from '#lib/confirm.ts';
  import { fuzzySearch } from '#lib/fuzzy.ts';
  import type { PageData } from './$types';
  import InfoTip from '#lib/components/InfoTip.svelte';

  let { data }: { data: PageData } = $props();
  const section = adminEntry('medias');
  const base = '/admin/medias';

  interface Untracked {
    id: string;
    name: string;
    assetCount: number;
  }
  interface Ghost {
    id: string;
    name: string;
  }
  interface Inventory {
    immichAlbums: number;
    trackedAlbums: number;
    untracked: Untracked[];
    ghosts: Ghost[];
  }
  interface Orphan {
    id: string;
    fileName: string;
    type: string;
    takenAt: string | null;
  }
  interface ScanStatus {
    status: 'idle' | 'running' | 'done' | 'error';
    albumsTotal: number;
    albumsDone: number;
    requests: number;
    error: string | null;
    result: {
      scannedAt: number;
      albumsScanned: number;
      albumsFailed: string[];
      assetsSeen: number;
      multiAlbumCount: number;
      truncated: boolean;
    } | null;
  }
  interface AlbumOption {
    id: string;
    albumName: string;
    date?: string | null;
  }

  /** Ids per mutation. One request per 4 533 ids would be a 170 KB body. */
  const BATCH = 500;

  let inventory = $state<Inventory | null>(null);
  let inventoryError = $state('');
  let inventoryLoading = $state(false);

  /** The orphans of the page shown; the next page is asked by cursor, never the whole list. */
  let orphans = $state<Orphan[]>([]);
  let orphansLoaded = $state(false);
  let orphansLoading = $state(false);
  let orphansError = $state('');
  /** `cursors[i]` is the cursor that opens page `i + 1` (null: the first). */
  let cursors = $state<(string | null)[]>([null]);
  let orphanPage = $state(0);
  let nextCursor = $state<string | null>(null);
  const selected = new SvelteSet<string>();
  let acting = $state(false);

  let albums = $state<AlbumOption[]>([]);
  let pickerOpen = $state(false);
  let pickerQuery = $state('');

  let scan = $state<ScanStatus | null>(null);
  let scanStarting = $state(false);
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const pickerAlbums = $derived(fuzzySearch(albums, pickerQuery, (a) => a.albumName).slice(0, 40));
  const scanRunning = $derived(scan?.status === 'running');

  let pruningCovers = $state(false);

  async function pruneCovers() {
    console.debug('[medias] pruning the orphan covers');
    pruningCovers = true;
    try {
      const response = await fetch('/api/admin/covers-prune', { method: 'POST' });
      if (!response.ok) throw new Error(m.db_covers_prune_fail());
      const result = (await response.json()) as { deleted: number; bytes: number };
      if (result.deleted === 0) {
        toast.info(m.db_covers_prune_none());
      } else {
        toast.success(
          m.db_covers_prune_done({
            deleted: result.deleted,
            size: formatFileSize(result.bytes, getLocale()) ?? '',
          })
        );
      }
    } catch (error: unknown) {
      console.warn('[medias] cover pruning failed', error);
      toast.error(String(error));
    } finally {
      pruningCovers = false;
    }
  }

  async function loadInventory() {
    inventoryLoading = true;
    inventoryError = '';
    try {
      const res = await fetch('/api/admin/medias');
      if (!res.ok) {
        throw await serverFailure(res, 'medias');
      }
      const data = (await res.json()) as { inventory: Inventory };
      inventory = data.inventory;
    } catch (e: unknown) {
      inventoryError = errorText(e);
    } finally {
      inventoryLoading = false;
    }
  }

  function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
  }

  /** Reads ONE page of orphans, from the cursor that opens page `index`. */
  async function loadOrphanPage(index: number) {
    console.debug('[medias] reading an orphan page', { index });
    orphansLoading = true;
    orphansError = '';
    try {
      const cursor = cursors[index];
      const res = await fetch(
        `/api/admin/medias/orphans${cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`}`
      );
      if (!res.ok) {
        throw await serverFailure(res, 'medias');
      }
      const body = (await res.json()) as { assets: Orphan[]; nextCursor: string | null };
      orphans = body.assets;
      nextCursor = body.nextCursor;
      orphanPage = index;
      if (nextCursor !== null) {
        cursors = [...cursors.slice(0, index + 1), nextCursor];
      }
      orphansLoaded = true;
    } catch (e: unknown) {
      console.warn('[medias] orphan page failed', e);
      orphansError = errorText(e);
    } finally {
      orphansLoading = false;
    }
  }

  function toggle(id: string) {
    if (selected.has(id)) {
      selected.delete(id);
    } else {
      selected.add(id);
    }
  }

  function selectPage() {
    for (const asset of orphans) {
      selected.add(asset.id);
    }
  }

  async function loadAlbums() {
    if (albums.length > 0) {
      return;
    }
    try {
      const res = await fetch('/api/albums');
      if (!res.ok) {
        throw await serverFailure(res, 'medias');
      }
      albums = (await res.json()) as AlbumOption[];
    } catch (e: unknown) {
      toast.error(m.med_load_fail({ error: errorText(e) }));
    }
  }

  async function openPicker() {
    pickerQuery = '';
    await loadAlbums();
    pickerOpen = true;
  }

  function batches(ids: string[]): string[][] {
    const out: string[][] = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      out.push(ids.slice(i, i + BATCH));
    }
    return out;
  }

  /** Drop the assets we just filed or trashed: neither is an orphan any more. */
  function forget(ids: string[]) {
    const gone = new Set(ids);
    orphans = orphans.filter((a) => !gone.has(a.id));
    selected.clear();
  }

  async function addToAlbum(album: AlbumOption) {
    const ids = [...selected];
    if (ids.length === 0) {
      return;
    }
    pickerOpen = false;
    acting = true;
    try {
      for (const chunk of batches(ids)) {
        // The shared album-add path, so a trashed asset is restored first.
        const res = await fetch(`/api/albums/${album.id}/assets`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: chunk }),
        });
        if (!res.ok) {
          throw await serverFailure(res, 'medias');
        }
      }
      toast.success(m.med_orphans_add_done({ count: ids.length, album: album.albumName }));
      forget(ids);
    } catch (e: unknown) {
      toast.error(m.med_load_fail({ error: errorText(e) }));
    } finally {
      acting = false;
    }
  }

  async function trashSelected() {
    const ids = [...selected];
    if (ids.length === 0) {
      return;
    }
    const ok = await showConfirm(
      m.med_orphans_trash_confirm({ count: ids.length }),
      m.med_orphans_trash_title()
    );
    if (!ok) {
      return;
    }
    acting = true;
    try {
      for (const chunk of batches(ids)) {
        // force:false is what makes this the trash and not a deletion.
        const res = await fetch('/api/immich/assets', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: chunk, force: false }),
        });
        if (!res.ok && res.status !== 204) {
          throw await serverFailure(res, 'medias');
        }
      }
      toast.success(m.med_orphans_trash_done({ count: ids.length }));
      forget(ids);
    } catch (e: unknown) {
      toast.error(m.med_load_fail({ error: errorText(e) }));
    } finally {
      acting = false;
    }
  }

  async function fetchScan() {
    try {
      const res = await fetch('/api/admin/medias/scan');
      if (!res.ok) {
        throw await serverFailure(res, 'medias');
      }
      const wasRunning = scan?.status === 'running';
      scan = (await res.json()) as ScanStatus;
      if (scan.status !== 'running') {
        stopPolling();
        if (wasRunning) {
          // The list of the finished scan is read by the page's own load, searched and paged.
          console.debug('[medias] the scan finished, reloading its list');
          await invalidateAll();
        }
      }
    } catch {
      // A missed poll is not worth a toast: the next one either works or the
      // scan has finished and the status says so.
      stopPolling();
    }
  }

  function startPolling() {
    if (pollTimer) {
      return;
    }
    pollTimer = setInterval(() => void fetchScan(), 2000);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function startScan() {
    scanStarting = true;
    try {
      const res = await fetch('/api/admin/medias/scan', { method: 'POST' });
      if (!res.ok) {
        throw await serverFailure(res, 'medias');
      }
      await fetchScan();
      startPolling();
    } catch (e: unknown) {
      toast.error(m.med_load_fail({ error: errorText(e) }));
    } finally {
      scanStarting = false;
    }
  }

  function formatDate(ms: number): string {
    return new Date(ms).toLocaleString('fr-FR');
  }

  // onMount, not $effect: this is one-shot setup, and an effect here would be a
  // standing invitation to re-run it the day someone reads a rune above.
  onMount(() => {
    void loadInventory();
    void fetchScan().then(() => {
      if (scan?.status === 'running') {
        // A scan started before this page was opened keeps reporting progress.
        startPolling();
      }
    });
    return stopPolling;
  });
</script>

<svelte:head>
  <title>{section.label()} - {m.adm_page_title()}</title>
</svelte:head>

<AdminPage title={section.label()} subtitle={section.summary()} icon={section.icon}>
  {#snippet actions()}
    {#if !scanRunning}
      <button
        type="button"
        class="btn primary"
        disabled={scanStarting}
        onclick={() => void startScan()}
      >
        <ScanSearch size={16} />
        {scan?.result ? m.med_scan_restart() : m.med_scan_start()}
      </button>
    {/if}
  {/snippet}

  <section class="card">
    <div class="section-head">
      <div class="title-row">
        <h2>
          <Images size={18} />
          {m.med_inventory_title()}
        </h2>
        <InfoTip text={m.med_inventory_desc()} />
      </div>
      <button
        type="button"
        class="btn"
        onclick={() => void loadInventory()}
        disabled={inventoryLoading}
      >
        <RefreshCw size={16} />
        {m.med_reload()}
      </button>
    </div>

    {#if inventoryError}
      <ErrorState
        title={m.med_inventory_error({ error: inventoryError })}
        onRetry={() => void loadInventory()}
      />
    {:else if !inventory}
      <LoadingState label={m.med_inventory_loading()} />
    {:else}
      <div class="stat-row">
        <div class="stat">
          <span class="stat-value">{inventory.immichAlbums}</span>
          <span class="stat-label">{m.med_inventory_immich()}</span>
        </div>
        <div class="stat">
          <span class="stat-value">{inventory.trackedAlbums}</span>
          <span class="stat-label">{m.med_inventory_tracked()}</span>
        </div>
      </div>

      {#if inventory.untracked.length === 0 && inventory.ghosts.length === 0}
        <p class="ok-line">{m.med_inventory_ok()}</p>
      {/if}

      {#if inventory.untracked.length > 0}
        <div class="title-row">
          <h3>
            {m.med_inventory_untracked()} ({inventory.untracked.length})
          </h3>
          <InfoTip text={m.med_inventory_untracked_desc()} />
        </div>
        <PersonRows>
          {#each inventory.untracked as album (album.id)}
            <AdminRow title={album.name} lines={[String(album.assetCount)]} />
          {/each}
        </PersonRows>
      {/if}

      {#if inventory.ghosts.length > 0}
        <div class="title-row">
          <h3>
            {m.med_inventory_ghosts()} ({inventory.ghosts.length})
          </h3>
          <InfoTip text={m.med_inventory_ghosts_desc()} />
        </div>
        <PersonRows>
          {#each inventory.ghosts as ghost (ghost.id)}
            <AdminRow title={ghost.name} lines={[ghost.id]} />
          {/each}
        </PersonRows>
      {/if}
    {/if}
  </section>

  <section class="card">
    <div class="title-row">
      <h2>
        <Images size={18} />
        {m.db_covers_prune_btn()}
      </h2>
      <InfoTip text={m.db_covers_prune_desc()} />
    </div>
    <button type="button" class="btn" onclick={() => void pruneCovers()} disabled={pruningCovers}>
      <Trash2 size={16} />
      {pruningCovers ? m.db_in_progress() : m.db_covers_prune_btn()}
    </button>
  </section>

  <section class="card">
    <div class="title-row">
      <h2><ImageOff size={18} /> {m.med_orphans_title()}</h2>
      <InfoTip text={m.med_orphans_desc()} />
    </div>

    {#if !orphansLoaded && !orphansLoading}
      <button type="button" class="btn" onclick={() => void loadOrphanPage(0)}>
        <ImageOff size={16} />
        {m.med_orphans_load()}
      </button>
    {/if}

    {#if orphansLoading}
      <LoadingState label={m.common_loading()} />
    {/if}

    {#if orphansError}
      <p class="error">{m.med_load_fail({ error: orphansError })}</p>
    {/if}

    {#if orphansLoaded && !orphansLoading}
      {#if orphans.length === 0 && orphanPage === 0}
        <EmptyState icon={ImageOff} title={m.med_orphans_none()} size="sm" />
      {:else}
        <div class="toolbar">
          <button type="button" class="btn" onclick={selectPage}>
            {m.med_orphans_select_page()}
          </button>
          <button
            type="button"
            class="btn"
            onclick={() => selected.clear()}
            disabled={selected.size === 0}
          >
            {m.med_orphans_clear()}
          </button>
          <span class="spacer"></span>
          <strong>{m.med_orphans_selected({ count: selected.size })}</strong>
          <button
            type="button"
            class="btn primary"
            disabled={selected.size === 0 || acting}
            onclick={() => void openPicker()}
          >
            <FolderPlus size={16} />
            {m.med_orphans_add()}
          </button>
          <button
            type="button"
            class="btn danger"
            disabled={selected.size === 0 || acting}
            onclick={() => void trashSelected()}
          >
            <Trash2 size={16} />
            {m.med_orphans_trash()}
          </button>
        </div>

        <PersonRows testid="orphan-rows">
          {#each orphans as asset (asset.id)}
            <AdminRow title={asset.fileName} lines={[asset.type === 'VIDEO' ? 'VIDEO' : '']}>
              {#snippet leading()}
                <input
                  type="checkbox"
                  class="pick"
                  checked={selected.has(asset.id)}
                  onchange={() => toggle(asset.id)}
                  aria-label={asset.fileName}
                />
                <img
                  class="row-thumb"
                  src={`/api/immich/assets/${asset.id}/thumbnail?size=thumbnail`}
                  alt=""
                  loading="lazy"
                />
              {/snippet}
              {#snippet badges()}
                {#if asset.type === 'VIDEO'}<Film size={14} />{/if}
              {/snippet}
            </AdminRow>
          {/each}
        </PersonRows>

        <div class="pager">
          <button
            type="button"
            class="btn"
            disabled={orphanPage === 0}
            onclick={() => void loadOrphanPage(orphanPage - 1)}
          >
            {m.adm_pager_prev()}
          </button>
          <span>{m.common_page({ page: orphanPage + 1 })}</span>
          <button
            type="button"
            class="btn"
            disabled={nextCursor === null}
            onclick={() => void loadOrphanPage(orphanPage + 1)}
          >
            {m.adm_pager_next()}
          </button>
        </div>
      {/if}
    {/if}
  </section>

  <section class="card">
    <div class="title-row">
      <h2>
        <Layers size={18} />
        {m.med_scan_title()}
      </h2>
      <InfoTip text={`${m.med_scan_desc()} ${m.med_scan_readonly()}`} />
    </div>

    {#if scanRunning}
      <p class="loading">
        {m.med_scan_running({
          done: scan?.albumsDone ?? 0,
          total: scan?.albumsTotal ?? 0,
        })}
      </p>
      <div class="progress">
        <div
          class="progress-fill"
          style="width: {scan?.albumsTotal
            ? Math.round(((scan.albumsDone ?? 0) / scan.albumsTotal) * 100)
            : 0}%"
        ></div>
      </div>
    {/if}

    {#if scan?.status === 'error' && scan.error}
      <p class="error">{m.med_scan_error({ error: scan.error })}</p>
    {/if}

    {#if scan?.result}
      {@const result = scan.result}
      <p class="count-line">
        {m.med_scan_last({
          date: formatDate(result.scannedAt),
          albums: result.albumsScanned,
          assets: result.assetsSeen,
        })}
      </p>
      {#if result.albumsFailed.length > 0}
        <p class="warn-line">{m.med_scan_failed({ count: result.albumsFailed.length })}</p>
      {/if}
      {#if result.truncated}
        <p class="warn-line">{m.med_scan_truncated()}</p>
      {/if}
    {:else if !scanRunning}
      <p class="hint">{m.med_scan_never()}</p>
    {/if}

    {#if data.scanned}
      {#if data.paging.total === 0 && data.q === ''}
        <EmptyState icon={Layers} title={m.med_scan_none()} size="sm" />
      {:else}
        <AdminSearch
          value={data.q}
          placeholder={m.med_scan_search_ph()}
          hrefFor={(q) => listHref(base, page.url.searchParams, { q })}
        />
        <p class="count-line">{m.med_scan_result({ count: data.paging.total })}</p>
        <PersonRows testid="multi-rows">
          {#each data.multi as asset (asset.id)}
            <AdminRow title={asset.fileName}>
              {#snippet leading()}
                <img
                  class="row-thumb"
                  src={`/api/immich/assets/${asset.id}/thumbnail?size=thumbnail`}
                  alt=""
                  loading="lazy"
                />
              {/snippet}
              {#snippet actions()}
                {#each asset.albums as album (album.id)}
                  <a class="btn" href={`/albums/${album.id}`}>{album.name}</a>
                {/each}
              {/snippet}
            </AdminRow>
          {/each}
        </PersonRows>
        <AdminPager
          paging={data.paging}
          hrefFor={(p) => listHref(base, page.url.searchParams, { page: p })}
        />
      {/if}
    {/if}
  </section>
</AdminPage>

<Modal
  bind:show={pickerOpen}
  title={m.med_album_pick_title()}
  showActions={false}
  showCloseButton
  variant="page"
>
  <input
    type="text"
    class="picker-input"
    bind:value={pickerQuery}
    placeholder={m.med_album_pick_search()}
    aria-label={m.med_album_pick_search()}
  />
  <ul class="picker-list">
    {#each pickerAlbums as album (album.id)}
      <li>
        <button type="button" class="btn" onclick={() => void addToAlbum(album)}>
          {album.albumName}
          {#if album.date}<small>{album.date}</small>{/if}
        </button>
      </li>
    {/each}
    {#if pickerAlbums.length === 0}
      <li class="picker-empty">{m.med_album_pick_empty()}</li>
    {/if}
  </ul>
</Modal>

<style>
  h2 {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    flex-wrap: wrap;
  }
  .stat-row {
    display: flex;
    gap: 1.5rem;
    flex-wrap: wrap;
    margin: 1rem 0;
  }
  .stat {
    display: flex;
    flex-direction: column;
    background: var(--bg-tertiary);
    border-radius: var(--radius-sm);
    padding: 0.75rem 1.25rem;
    min-width: 9rem;
  }
  .stat-value {
    font-size: 1.5rem;
    font-weight: 700;
    color: var(--accent);
  }
  .stat-label {
    font-size: 0.8125rem;
    color: var(--text-secondary);
  }
  .ok-line {
    color: var(--success);
  }
  .count-line {
    font-weight: 600;
  }
  .warn-line {
    color: var(--warning);
  }
  .error {
    color: var(--error);
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin: 0.75rem 0;
  }
  .spacer {
    flex: 1;
  }
  .pick {
    width: 1.25rem;
    height: 1.25rem;
    accent-color: var(--accent);
    cursor: pointer;
  }
  .row-thumb {
    width: 3rem;
    height: 3rem;
    object-fit: cover;
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
  }
  .pager {
    display: flex;
    align-items: center;
    gap: 1rem;
    justify-content: center;
    margin-top: 1rem;
  }
  .picker-input {
    width: 100%;
    margin-bottom: 0.5rem;
  }
  .picker-list {
    list-style: none;
    padding: 0;
    margin: 0.5rem 0 0;
    max-height: 16rem;
    overflow-y: auto;
    min-width: min(24rem, 80vw);
  }
  .picker-list li button {
    width: 100%;
    justify-content: space-between;
    gap: 0.75rem;
  }
  .picker-empty {
    color: var(--text-muted);
    padding: 0.5rem;
  }
  .progress {
    height: 0.5rem;
    background: var(--bg-tertiary);
    border-radius: var(--radius-sm);
    overflow: hidden;
    margin: 0.5rem 0 1rem;
  }
  .progress-fill {
    height: 100%;
    background: var(--accent);
    transition: width 0.3s var(--ease);
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
</style>
