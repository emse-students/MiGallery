<script lang="ts">
  import { holdsRight } from '#lib/rights.ts';
  import {
    Download,
    Trash2,
    Image as ImageIcon,
    CircleMinus,
    CircleCheck,
    Heart,
    Share2,
    X,
  } from '@lucide/svelte';
  import { onMount, tick } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import PhotoCard from '#lib/components/PhotoCard.svelte';
  import PhotoModal from '#lib/components/PhotoModal.svelte';
  import Spinner from '#lib/components/Spinner.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import Modal from '#lib/components/Modal.svelte';
  import OverflowMenu from '#lib/components/OverflowMenu.svelte';
  import type { OverflowMenuItem } from '#lib/overflow-menu.ts';
  import { portal } from '#lib/portal.ts';
  import { FileSharer, probeFileSharing } from '#lib/share-files.ts';
  import {
    isAllSelected,
    selectionActions,
    shareTooLarge,
    MAX_SHARE_FILES,
  } from '#lib/selection.ts';
  import type { PhotosState } from '#lib/photos.svelte.ts';
  import { groupByDay } from '#lib/photos.svelte.ts';
  import { photosView } from '#lib/photos-view.ts';
  import type { User } from '#lib/types/api.ts';
  import { page } from '$app/state';
  import { toast } from '#lib/toast.ts';
  import { activeOperations } from '#lib/operations.ts';
  import { m } from '#lib/paraglide/messages.js';
  import {
    GRID_METRICS,
    PHONE_MAX_WIDTH,
    assetAspectRatio,
    buildGridBlocks,
    visibleBlockRange,
  } from '#lib/photo-grid-layout.ts';
  import { daySelectionState, toggleDaySelection } from '#lib/day-selection.ts';
  import {
    PHONE_DENSITY_STEPS,
    densityAfterPinch,
    loadDensity,
    saveDensity,
  } from '#lib/grid-density.ts';
  import { distinctTargets, followTouchTargets } from '#lib/touch-targets.ts';

  interface Props {
    state: PhotosState;
    onModalClose?: (hasChanges: boolean) => void;
    visibility?: string;
    albumId?: string;
    /** The `k` of the share link the album page was opened with. */
    shareToken?: string | null;
    showFavorites?: boolean;
    /**
     * "Ce n'est pas moi" on each photo (the member's own "Mes photos"): asks, removes, and resolves
     * whether the photo left them; the grid and the viewer then drop it. Absent, no button.
     */
    onNotMe?: (assetId: string) => Promise<boolean>;
    /**
     * Shows the photo count above the grid. A host whose header already carries it (the album
     * page) turns it off, so the count is said once (audit #13).
     */
    showCount?: boolean;
  }

  let {
    state: photosState,
    onModalClose,
    visibility,
    albumId,
    shareToken = null,
    showFavorites = false,
    onNotMe,
    showCount = true,
  }: Props = $props();

  /** Ask, then drop the photo from the grid once it left the member. */
  async function handleNotMe(assetId: string): Promise<boolean> {
    if (!onNotMe || !(await onNotMe(assetId))) return false;
    photosState.assets = photosState.assets.filter((a) => a.id !== assetId);
    hasChanges = true;
    return true;
  }

  /** On an album page the album's own rights; elsewhere (own photos, CV) the member's rights. */
  let rights = $derived(
    (page.data as { albumRights?: string[] }).albumRights ??
      (page.data.session?.user as User | undefined)?.rights
  );
  let canRemove = $derived(holdsRight(rights, 'manage_albums'));
  let canDelete = $derived(holdsRight(rights, 'moderate'));

  let showModal = $state(false);
  let modalAssetId = $state<string>('');
  let hasChanges = $state(false);

  let showDeleteModal = $state(false);
  let assetToDelete = $state<string | null>(null);

  let showDeleteSelectedModal = $state(false);
  let idsToDelete = $state<string[] | null>(null);

  let showRemoveFromAlbumModal = $state(false);

  let showDownloadSelectedModal = $state(false);

  async function handleDownloadSingle(id: string) {
    const operationId = `download-${id}-${Date.now()}`;
    activeOperations.start(operationId);

    try {
      await photosState.downloadSingle(id);
      toast.success(m.pg_photo_downloaded());
    } catch (e: unknown) {
      toast.error(m.download_error_long({ error: (e as Error).message }));
    } finally {
      activeOperations.end(operationId);
    }
  }

  async function handleDeleteAsset(assetId: string) {
    assetToDelete = assetId;
    showDeleteModal = true;
  }

  async function handleDeleteSelected() {
    if (photosState.selectedAssets.length === 0) return;
    idsToDelete = [...photosState.selectedAssets];
    showDeleteSelectedModal = true;
  }

  async function handleRemoveFromAlbum() {
    if (photosState.selectedAssets.length === 0) return;
    showRemoveFromAlbumModal = true;
  }

  async function confirmRemoveFromAlbum() {
    if (!albumId || photosState.selectedAssets.length === 0) return;
    const ids = photosState.selectedAssets;
    const count = ids.length;
    showRemoveFromAlbumModal = false;

    const operationId = `remove-from-album-${Date.now()}`;
    activeOperations.start(operationId);

    try {
      const res = await fetch(`/api/albums/${albumId}/assets`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(errText || 'Failed to remove from album');
      }

      // Local update: remove assets from view
      photosState.assets = photosState.assets.filter((a) => !ids.includes(a.id));
      photosState.assets = [...photosState.assets];
      photosState.exitSelection();
      toast.success(m.pg_removed_count({ count }));
    } catch (e: unknown) {
      toast.error(m.pg_remove_error({ error: (e as Error).message }));
    } finally {
      activeOperations.end(operationId);
    }
  }

  async function confirmDeleteSelected() {
    if (!idsToDelete || idsToDelete.length === 0) return;
    const ids = idsToDelete;
    const count = ids.length;
    idsToDelete = null;
    showDeleteSelectedModal = false;

    const operationId = `delete-multiple-${Date.now()}`;
    activeOperations.start(operationId);
    try {
      const res = await fetch(`/api/immich/assets`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });

      if (!res.ok && res.status !== 204) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(errText || m.albums_delete_failed());
      }

      photosState.assets = photosState.assets.filter((a) => !ids.includes(a.id));
      photosState.assets = [...photosState.assets];
      photosState.exitSelection();
      toast.success(m.pg_trashed_count({ count }));
    } catch (e: unknown) {
      toast.error(m.delete_error_long({ error: (e as Error).message }));
    } finally {
      activeOperations.end(operationId);
    }
  }

  function handleDownloadSelectedClick() {
    if (photosState.selectedAssets.length === 0) return;
    showDownloadSelectedModal = true;
  }

  async function confirmDownloadSelected() {
    showDownloadSelectedModal = false;
    try {
      await photosState.downloadSelected(true);
    } catch (e: unknown) {
      toast.error(m.download_error_long({ error: (e as Error).message }));
    }
  }

  async function confirmDelete() {
    if (!assetToDelete) return;

    const operationId = `delete-${assetToDelete}-${Date.now()}`;
    activeOperations.start(operationId);

    try {
      const res = await fetch(`/api/immich/assets`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [assetToDelete] }),
      });

      if (!res.ok && res.status !== 204) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(errText || m.albums_delete_failed());
      }

      photosState.assets = photosState.assets.filter((a) => a.id !== assetToDelete);
      photosState.assets = [...photosState.assets];
      toast.success(m.pg_photo_trashed());
    } catch (e: unknown) {
      toast.error(m.delete_error_long({ error: (e as Error).message }));
    } finally {
      activeOperations.end(operationId);
      assetToDelete = null;
    }
  }

  function closeModal() {
    showModal = false;
    photosState.assets = [...photosState.assets];
    if (onModalClose) {
      setTimeout(() => {
        try {
          onModalClose(hasChanges);
        } catch (e) {}
      }, 0);
    }
  }

  $effect(() => {
    // The viewer is open exactly while its entry (`modalOpen`) is current: popping the info
    // panel's entry above it lands back ON it, and must leave the viewer open.
    const handlePopState = () => {
      if (showModal && !history.state?.modalOpen) {
        closeModal();
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  });

  function handlePhotoCardClick(id: string) {
    if (photosState.selecting) {
      photosState.toggleInSelection(id);
    } else {
      modalAssetId = id;
      hasChanges = false;
      history.pushState({ modalOpen: true }, '');
      showModal = true;
    }
  }

  async function handleFavoriteToggle(assetId: string) {
    try {
      const newValue = await photosState.toggleFavorite(assetId);
      toast.success(newValue ? m.pg_fav_added() : m.pg_fav_removed());
    } catch (e: unknown) {
      toast.error(m.common_error_detail({ error: (e as Error).message }));
    }
  }

  // Favorites are shown in-place (chronological) with a badge; an optional filter
  // narrows the view to favorites only. The modal navigates the DISPLAYED list in
  // its natural chronological order, so toggling a favorite never reshuffles the
  // browsing position (no more "catapult to the top").
  let favoritesFilter = $state(false);

  let favoriteCount = $derived(
    showFavorites ? photosState.assets.filter((a) => a.isFavorite).length : 0
  );

  // Reset the filter if the last favorite is removed, so we never get stuck on an
  // empty filtered view with no way back.
  $effect(() => {
    if (favoriteCount === 0 && favoritesFilter) favoritesFilter = false;
  });

  let displayedAssets = $derived(
    showFavorites && favoritesFilter
      ? photosState.assets.filter((a) => a.isFavorite)
      : photosState.assets
  );

  // --- Justified, virtualised grid (ui-redesign #7, #8, #24) ---
  // The layout is pure (`src/lib/photo-grid-layout.ts`): days of justified rows, stacked as
  // absolutely positioned blocks. Only the blocks within one screen of the viewport are in the
  // DOM, so a 700-photo album renders a few dozen tiles instead of all of them.

  const phoneQuery = new MediaQuery(`max-width: ${PHONE_MAX_WIDTH}px`);

  /** The phone density step (`#lib/grid-density.ts`), remembered per browser; a pinch moves it. */
  let phoneDensity = $state(
    loadDensity(typeof localStorage === 'undefined' ? undefined : localStorage)
  );

  let metrics = $derived(
    phoneQuery.current
      ? {
          ...GRID_METRICS.phone,
          targetRowHeight: PHONE_DENSITY_STEPS[phoneDensity].targetRowHeight,
        }
      : GRID_METRICS.desktop
  );

  let gridElement = $state<HTMLDivElement | null>(null);
  let gridWidth = $state(0);

  let days = $derived(
    Object.entries(groupByDay(displayedAssets)).map(([label, items]) => ({
      label,
      items,
      ids: items.map((a) => a.id),
    }))
  );

  let layout = $derived(
    buildGridBlocks(
      days.map((d) => d.items.map(assetAspectRatio)),
      gridWidth,
      metrics
    )
  );

  let range = $state({ start: 0, end: 0 });
  let visibleBlocks = $derived(layout.blocks.slice(range.start, range.end));
  let selectedSet = $derived(new Set(photosState.selectedAssets));

  /** Re-windows the blocks against the viewport, one screen of overscan above and below. */
  function updateRange() {
    if (!gridElement) return;
    const top = -gridElement.getBoundingClientRect().top;
    const overscan = window.innerHeight;
    const next = visibleBlockRange(
      layout.blocks,
      top - overscan,
      top + window.innerHeight + overscan
    );
    if (next.start !== range.start || next.end !== range.end) range = next;
  }

  // A new layout (streamed photos, a resize, the favourites filter) re-windows at once.
  $effect(() => {
    void layout;
    updateRange();
  });

  $effect(() => {
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        updateRange();
      });
    };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  });

  // --- Pinch to change density (phone metrics only) ---
  // The grid carries `touch-action: pan-y` on a phone, so the browser neither zooms the page
  // nor scrolls sideways there: the listeners stay PASSIVE and never delay a scroll. One step
  // per `PINCH_STEP_RATIO` of finger distance; the baseline resets after each step, so a long
  // spread walks the whole scale. The photo under the fingers stays under them.

  let pinch: { distance: number; midY: number } | null = null;

  function fingerDistance(touches: TouchList): number {
    return Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY
    );
  }

  /** The asset whose tile is under viewport point y (the pinch midpoint), with its offset. */
  function anchorAt(clientY: number): { id: string; offset: number } | null {
    if (!gridElement) return null;
    const gridTop = gridElement.getBoundingClientRect().top;
    const y = clientY - gridTop;
    const block = layout.blocks.find((b) => b.kind === 'row' && b.y <= y && y <= b.y + b.height);
    if (!block || block.kind !== 'row') return null;
    const id = days[block.day]?.ids[block.row.tiles[0].index];
    return id ? { id, offset: clientY - (gridTop + block.y) } : null;
  }

  /** Scrolls so the anchor's row sits where it was, after the re-layout. */
  function restoreAnchor(anchor: { id: string; offset: number }, clientY: number) {
    if (!gridElement) return;
    const block = layout.blocks.find(
      (b) => b.kind === 'row' && b.row.tiles.some((t) => days[b.day]?.ids[t.index] === anchor.id)
    );
    if (!block) return;
    const gridTop = gridElement.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({ top: gridTop + block.y - (clientY - Math.min(anchor.offset, block.height)) });
  }

  async function stepDensity(next: number, midY: number) {
    if (next === phoneDensity) return;
    const anchor = anchorAt(midY);
    console.debug(`[PhotosGrid] pinch: phone density ${phoneDensity} -> ${next}`);
    phoneDensity = next;
    saveDensity(typeof localStorage === 'undefined' ? undefined : localStorage, next);
    await tick();
    if (anchor) restoreAnchor(anchor, midY);
  }

  /*
   * THE MOVES ARE HEARD ON THE TOUCHED ELEMENTS, NOT ON THE GRID. A density step re-lays out the
   * virtualised blocks, which removes the row under the fingers from the DOM; a touch keeps
   * dispatching to the element it started on, and a detached element bubbles nothing. Listening
   * on the grid, one pinch walked 2 -> 3 and went deaf (Mi 9T, 2026-09-29: the touched
   * `.grid-row` read `isConnected: false`). `followTouchTargets` listens on the targets instead.
   */
  $effect(() => {
    const el = gridElement;
    if (!el || !phoneQuery.current) return;
    let release = () => {};
    const onMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2 || pinch.distance <= 0) return;
      const distance = fingerDistance(e.touches);
      const next = densityAfterPinch(phoneDensity, distance / pinch.distance);
      if (next !== phoneDensity) {
        pinch = { distance, midY: pinch.midY };
        void stepDensity(next, pinch.midY);
      }
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinch = null;
        release();
      }
    };
    const onStart = (e: TouchEvent) => {
      release();
      if (e.touches.length !== 2) {
        pinch = null;
        return;
      }
      pinch = {
        distance: fingerDistance(e.touches),
        midY: (e.touches[0].clientY + e.touches[1].clientY) / 2,
      };
      release = followTouchTargets(distinctTargets(e.touches), { move: onMove, end: onEnd });
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onStart);
      release();
      pinch = null;
    };
  });

  /** The day header's check: selects the whole day, or clears it when it is all selected (#14). */
  function toggleDay(dayIndex: number) {
    const day = days[dayIndex];
    if (!day) return;
    const next = toggleDaySelection(photosState.selectedAssets, day.ids);
    console.debug(
      `[PhotosGrid] day "${day.label}": ${day.ids.length} photo(s), selection ${photosState.selectedAssets.length} -> ${next.length}`
    );
    photosState.selection = { active: photosState.selecting || next.length > 0, ids: next };
  }

  // --- Selection mode, Google Photos style (D9 in docs/wiki/ui-redesign.md) ---
  // The bars are drawn here, once, for every host of the grid (album, Mes photos, Photos CV):
  // a top bar over the site header (close, count, select all) and, on a phone, a bottom bar
  // with the SELECTION's actions. Both exist only while selecting.

  let canShareFiles = $state(false);
  let isSharing = $state(false);
  const sharer = new FileSharer();

  onMount(() => {
    canShareFiles = probeFileSharing();
    console.debug(`[PhotosGrid] file sharing ${canShareFiles ? 'available' : 'unavailable'}`);
  });

  let shownIds = $derived(displayedAssets.map((a) => a.id));
  let allShownSelected = $derived(isAllSelected(photosState.selectedAssets, shownIds));
  let actions = $derived(
    selectionActions({
      count: photosState.selectedAssets.length,
      canRemove,
      canDelete,
      inAlbum: !!albumId,
      canShareFiles,
      busy: photosState.isDownloading || isSharing,
    })
  );

  /** The selection's overflow: the destructive actions, each behind its existing confirmation. */
  let selectionMenuItems = $derived<OverflowMenuItem[]>([
    ...(actions.remove.shown
      ? [
          {
            label: m.pg_remove_from_album(),
            icon: CircleMinus,
            disabled: !actions.remove.enabled,
            onSelect: () => handleRemoveFromAlbum(),
          },
        ]
      : []),
    ...(actions.delete.shown
      ? [
          {
            label: m.trash_to_bin(),
            icon: Trash2,
            danger: true,
            disabled: !actions.delete.enabled,
            onSelect: () => handleDeleteSelected(),
          },
        ]
      : []),
  ]);

  function exitSelection() {
    console.debug(
      `[PhotosGrid] leaving selection mode (${photosState.selectedAssets.length} selected)`
    );
    photosState.exitSelection();
  }

  /** Shares the selected originals through the viewer's own implementation. */
  async function shareSelected() {
    const ids = new Set(photosState.selectedAssets);
    const chosen = displayedAssets.filter((a) => ids.has(a.id));
    if (chosen.length === 0 || isSharing) return;
    if (shareTooLarge(chosen.length)) {
      console.debug(`[PhotosGrid] share refused: ${chosen.length} > ${MAX_SHARE_FILES} files`);
      toast.info(m.pg_share_too_many({ max: MAX_SHARE_FILES }));
      return;
    }
    isSharing = true;
    try {
      await sharer.share(
        chosen,
        { albumVisibility: visibility, albumId, shareToken },
        'PhotosGrid'
      );
    } finally {
      isSharing = false;
    }
  }

  /** Escape leaves selection mode, unless a dialog or a menu consumed it first. */
  $effect(() => {
    if (!photosState.selecting) return;
    const onKeydown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('dialog[open]')) return;
      exitSelection();
    };
    window.addEventListener('keydown', onKeydown);
    return () => window.removeEventListener('keydown', onKeydown);
  });
</script>

<!-- The selection's actions: the top bar's right side on a desktop, the bottom bar on a phone. -->
{#snippet selectionActionButtons()}
  {#if actions.share.shown}
    <button
      type="button"
      class="sel-action"
      onclick={shareSelected}
      disabled={!actions.share.enabled}
      title={m.pm_share()}
    >
      {#if isSharing}<Spinner size={20} />{:else}<Share2 size={20} />{/if}
      <span class="label">{m.pm_share()}</span>
    </button>
  {/if}
  <button
    type="button"
    class="sel-action"
    onclick={handleDownloadSelectedClick}
    disabled={!actions.download.enabled}
    title={m.common_download()}
  >
    {#if photosState.isDownloading}
      <Spinner size={20} />
      <span class="label">
        {photosState.downloadProgress > 0
          ? `${Math.round(photosState.downloadProgress * 100)}%`
          : m.pg_downloading()}
      </span>
    {:else}
      <Download size={20} />
      <span class="label">{m.common_download()}</span>
    {/if}
  </button>
  {#if selectionMenuItems.length > 0}
    <OverflowMenu items={selectionMenuItems} variant="bar" triggerClass="sel-action" />
  {/if}
{/snippet}

<!-- Main view -->
{#if photosState.assets.length > 0}
  <!-- Selection mode: two bars portalled to <body>, so no page container can stack them low -->
  {#if photosState.selecting}
    <div class="selection-bar" use:portal role="toolbar" aria-label={m.pg_selection_toolbar()}>
      <button
        type="button"
        class="sel-close"
        onclick={exitSelection}
        aria-label={m.pg_selection_exit()}
        title={m.pg_selection_exit()}
      >
        <X size={22} />
      </button>
      <span class="sel-count" aria-live="polite">
        {m.pg_selected_count({ count: photosState.selectedAssets.length })}
      </span>
      <button type="button" class="sel-text" onclick={() => photosState.toggleAll(shownIds)}>
        {allShownSelected ? m.pg_deselect_all() : m.pg_select_all()}
      </button>
      <div class="sel-actions-top">
        {@render selectionActionButtons()}
      </div>
    </div>
    <div
      class="selection-bottom-bar bottom-bar-layer"
      use:portal
      role="toolbar"
      aria-label={m.pg_selection_actions()}
    >
      {@render selectionActionButtons()}
    </div>
  {/if}
  {#if showCount || (showFavorites && favoriteCount > 0)}
    <div class="photos-header">
      {#if showCount}
        <div class="photos-count">{m.pg_photo_count({ count: displayedAssets.length })}</div>
      {/if}
      {#if showFavorites && favoriteCount > 0}
        <div class="favorites-filter" role="group" aria-label={m.pg_filter_favorites()}>
          <button
            type="button"
            class="filter-chip {favoritesFilter ? '' : 'active'}"
            aria-pressed={!favoritesFilter}
            onclick={() => (favoritesFilter = false)}
          >
            {m.pg_filter_all()}
          </button>
          <button
            type="button"
            class="filter-chip {favoritesFilter ? 'active' : ''}"
            aria-pressed={favoritesFilter}
            onclick={() => (favoritesFilter = true)}
          >
            <Heart size={14} fill={favoritesFilter ? 'currentColor' : 'none'} />
            {m.pg_filter_favorites()}
            <span class="chip-count">{favoriteCount}</span>
          </button>
        </div>
      {/if}
    </div>
  {/if}

  <!-- Photo grid: days of justified rows, only the on-screen blocks rendered -->
  <div
    class="photos-grid"
    bind:this={gridElement}
    bind:clientWidth={gridWidth}
    style="height: {layout.height}px"
  >
    {#each visibleBlocks as block (block.key)}
      {@const day = days[block.day]}
      {#if block.kind === 'header'}
        {@const dayState = daySelectionState(selectedSet, day.ids)}
        {@const dayAction =
          dayState === 'all'
            ? m.pg_deselect_day({ day: day.label })
            : m.pg_select_day({ day: day.label })}
        <div
          class="day-header {photosState.selecting || dayState !== 'none' ? 'show-check' : ''}"
          style="top: {block.y}px; height: {block.height}px"
        >
          <button
            type="button"
            class="day-check {dayState}"
            aria-pressed={dayState === 'all'}
            aria-label={dayAction}
            title={dayAction}
            onclick={() => toggleDay(block.day)}
          >
            <CircleCheck size={20} />
          </button>
          <h3 class="day-label">{day.label}</h3>
        </div>
      {:else}
        <div class="grid-row" style="top: {block.y}px; height: {block.height}px">
          {#each block.row.tiles as tile (day.ids[tile.index])}
            {@const a = day.items[tile.index]}
            <PhotoCard
              asset={a}
              x={tile.x}
              width={tile.width}
              height={block.height}
              isSelected={selectedSet.has(a.id)}
              isSelecting={photosState.selecting}
              {canDelete}
              albumVisibility={visibility}
              {albumId}
              {shareToken}
              showFavorite={showFavorites}
              onFavoriteToggle={() => handleFavoriteToggle(a.id)}
              onNotMe={onNotMe ? (id) => void handleNotMe(id) : undefined}
              onCardClick={() => handlePhotoCardClick(a.id)}
              onDownload={() => handleDownloadSingle(a.id)}
              onDelete={() => handleDeleteAsset(a.id)}
              onSelectionToggle={(id, selected) => photosState.toggleSelect(id, selected)}
              onLongPress={(id) => photosState.enterSelection(id)}
            />
          {/each}
        </div>
      {/if}
    {/each}
  </div>
{:else if photosView( { loading: photosState.loading, hasLoaded: photosState.hasLoaded, error: photosState.error, count: 0 } ) === 'empty'}
  <!-- Empty only once a load has settled: before it, nothing is known yet (photos-view) -->
  <EmptyState icon={ImageIcon} title={m.pg_empty()} />
{/if}

<!-- Photo viewer modal -->
{#if showModal}
  <PhotoModal
    bind:assetId={modalAssetId}
    assets={displayedAssets}
    albumVisibility={visibility}
    {albumId}
    {shareToken}
    showFavorite={showFavorites}
    onFavoriteToggle={handleFavoriteToggle}
    onNotMe={onNotMe ? handleNotMe : undefined}
    onClose={() => {
      if (history.state?.modalOpen) {
        history.back();
      } else {
        closeModal();
      }
    }}
    onAssetDeleted={(id) => {
      photosState.assets = photosState.assets.filter((a) => a.id !== id);
      hasChanges = true;
    }}
  />
{/if}

<!-- Delete confirmation modal -->
<Modal
  bind:show={showDeleteModal}
  title={m.photo_delete_title()}
  type="confirm"
  confirmText={m.trash_to_bin()}
  cancelText={m.common_cancel()}
  onConfirm={confirmDelete}
>
  <p>{m.photo_trash_confirm()}</p>
</Modal>

<!-- Bulk-delete modal -->
<Modal
  bind:show={showDeleteSelectedModal}
  title={m.pg_delete_selected_title()}
  type="confirm"
  confirmText={m.trash_to_bin()}
  cancelText={m.common_cancel()}
  onConfirm={confirmDeleteSelected}
>
  <p>
    {m.pg_delete_selected_body({ count: photosState.selectedAssets.length })}
  </p>
  <p class="text-muted text-sm" style="margin-top: 0.5rem;">
    {m.pg_delete_selected_warn()}
  </p>
</Modal>

<!-- Remove-from-album modal -->
<Modal
  bind:show={showRemoveFromAlbumModal}
  title={m.pg_remove_from_album()}
  type="confirm"
  confirmText={m.pg_remove_from_album()}
  cancelText={m.common_cancel()}
  onConfirm={confirmRemoveFromAlbum}
>
  <p>
    {m.pg_remove_body({ count: photosState.selectedAssets.length })}
  </p>
  <p class="text-muted text-sm" style="margin-top: 0.5rem;">
    {m.pg_remove_warn()}
  </p>
</Modal>

<!-- Bulk download modal -->
<Modal
  bind:show={showDownloadSelectedModal}
  title={m.pg_download_selected_title()}
  type="confirm"
  confirmText={m.common_download()}
  cancelText={m.common_cancel()}
  onConfirm={confirmDownloadSelected}
>
  <p>
    {m.pg_download_body({ count: photosState.selectedAssets.length })}
  </p>
</Modal>

<style>
  /*
   * The selection's top bar covers the site header exactly (same height, above its z-index and
   * the mobile nav's), as Google Photos swaps its top bar. Flat: one tonal surface, no blur.
   */
  .selection-bar {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    z-index: 1100;
    height: var(--topbar-height);
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0 0.5rem;
    padding-top: env(safe-area-inset-top);
    background: var(--bg-elevated);
    border-bottom: 1px solid var(--border);
    color: var(--text-primary);
  }

  .sel-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2.75rem;
    height: 2.75rem;
    padding: 0;
    border: none;
    border-radius: 999px;
    background: transparent;
    color: var(--text-primary);
    cursor: pointer;
  }

  .sel-count {
    font-size: 1.0625rem;
    font-weight: 600;
    white-space: nowrap;
  }

  .sel-text {
    margin-left: auto;
    padding: 0.5rem 0.75rem;
    border: none;
    border-radius: 999px;
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 0.9375rem;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }

  .sel-actions-top {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .selection-bar :global(.sel-action) {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem;
    border: none;
    border-radius: 999px;
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    font-size: 0.9375rem;
    font-weight: 500;
    cursor: pointer;
  }

  .selection-bar :global(.sel-action:disabled),
  .selection-bottom-bar :global(.sel-action:disabled) {
    opacity: 0.4;
    cursor: default;
  }

  @media (hover: hover) and (pointer: fine) {
    .sel-close:hover,
    .sel-text:hover,
    .selection-bar :global(.sel-action:not(:disabled):hover) {
      background: color-mix(in srgb, var(--text-primary) 8%, transparent);
    }
  }

  /* The phone's bottom bar: the selection's labelled actions, in place of the page's own bar. */
  .selection-bottom-bar {
    display: none;
  }

  .photos-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 2rem;
    flex-wrap: wrap;
  }

  .photos-count {
    color: var(--text-secondary);
    font-size: 0.9375rem;
  }

  .favorites-filter {
    display: inline-flex;
    gap: 0.25rem;
    padding: 0.25rem;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }

  .filter-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.375rem 0.75rem;
    border: none;
    background: transparent;
    color: var(--text-secondary);
    font-size: 0.8125rem;
    font-weight: 600;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: all 0.2s ease;
  }

  .filter-chip:hover {
    color: var(--text-primary);
  }

  .filter-chip.active {
    background: var(--accent);
    color: white;
  }

  .chip-count {
    font-size: 0.6875rem;
    font-weight: 700;
    padding: 0 0.3125rem;
    border-radius: 9999px;
    background: color-mix(in srgb, currentColor 22%, transparent);
  }

  /* The grid's height is the layout's; every block inside is absolutely positioned. */
  .photos-grid {
    position: relative;
    /* Not the global `.photos-grid` of app.css (a CSS grid with a 1rem gap). */
    display: block;
    margin-top: 0;
    margin-bottom: 2rem;
  }

  .grid-row {
    position: absolute;
    left: 0;
    right: 0;
  }

  .day-header {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .day-label {
    margin: 0;
    font-size: 0.9375rem;
    font-weight: 600;
    color: var(--text-secondary);
  }

  /*
   * The day check (#14): shown while selecting or once part of the day is selected; a pointer
   * device also reveals it on hover, as Google Photos does. Hidden, it takes no width, so the
   * label stays aligned with the page.
   */
  .day-check {
    display: none;
    align-items: center;
    justify-content: center;
    width: 2.5rem;
    height: 2.5rem;
    margin-left: -0.625rem;
    padding: 0;
    border: none;
    border-radius: 999px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .day-check.some,
  .day-check.all {
    color: var(--accent);
  }

  .day-check.all :global(svg) {
    fill: currentColor;
    stroke: var(--bg-primary);
  }

  .day-header.show-check .day-check,
  .day-check:focus-visible {
    display: inline-flex;
  }

  @media (hover: hover) and (pointer: fine) {
    .day-header:hover .day-check {
      display: inline-flex;
    }

    .day-check:hover {
      background: color-mix(in srgb, var(--text-primary) 8%, transparent);
    }
  }

  @media (max-width: 768px) {
    /* Edge to edge (#7): the grid escapes every container gutter to the viewport's width. */
    .photos-grid {
      width: 100vw;
      margin-left: calc(50% - 50vw);
      /* A pinch here changes the density, not the page zoom; vertical scrolling stays native. */
      touch-action: pan-y;
    }

    .day-header {
      padding: 0 1rem;
    }

    /* On a phone the actions leave the top bar for the bottom one (display: none drops the
       duplicate from the accessibility tree too). */
    .sel-actions-top {
      display: none;
    }

    .selection-bottom-bar {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 1100;
      display: flex;
      justify-content: space-around;
      gap: 0.25rem;
      padding: 0.5rem;
      padding-bottom: calc(0.5rem + env(safe-area-inset-bottom));
      background: var(--bg-elevated);
      border-top: 1px solid var(--border);
    }

    .selection-bottom-bar :global(.sel-action) {
      flex: 1 1 0;
      min-width: 0;
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      gap: 0.25rem;
      padding: 0.5rem 0;
      border: none;
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--text-secondary);
      font: inherit;
      font-size: 0.7rem;
      font-weight: 500;
      white-space: nowrap;
      cursor: pointer;
    }

    /* The overflow has no label: it takes its icon's width, the labelled actions share the rest. */
    .selection-bottom-bar :global(.overflow-trigger.sel-action) {
      flex: 0 0 auto;
      padding: 0.5rem 1rem;
    }

    .day-label {
      font-size: 0.875rem;
    }

    .photos-header {
      margin-bottom: 1rem;
    }

    .photos-count {
      font-size: 0.8125rem;
    }
  }
</style>
