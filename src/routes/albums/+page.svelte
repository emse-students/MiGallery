<script lang="ts">
  import { holdsRight } from '#lib/rights.ts';
  import { page } from '$app/state';
  import { goto, invalidateAll } from '$app/navigation';
  import {
    Plus,
    Image as ImageIcon,
    Search,
    X,
    Lock,
    Link as LinkIcon,
    ChevronRight,
  } from '@lucide/svelte';
  import BackgroundBlobs from '#lib/components/BackgroundBlobs.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import LazyImage from '#lib/components/LazyImage.svelte';
  import AlbumWizard from '#lib/components/AlbumWizard.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { fuzzyMatch } from '#lib/fuzzy.ts';
  import { albumsView } from '#lib/albums-view-state.svelte.ts';
  import type { User, Album } from '#lib/types/api.ts';
  import { onMount } from 'svelte';
  import { fade } from 'svelte/transition';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import IconButton from '#lib/components/IconButton.svelte';
  import { campusName, type Campus } from '#lib/campus.ts';

  /**
   * Day of August a school year rolls over on: an album dated on or after
   * 15 August belongs to the year that starts that summer.
   */
  const SCHOOL_YEAR_START_MONTH = 7; // August (0-indexed)
  const SCHOOL_YEAR_START_DAY = 15;

  // Derived, not filled from an $effect: the grid must have its full height on
  // the very first paint, or a restored scroll offset lands on a short page.
  const albums = $derived((page.data?.albums as Album[] | undefined) ?? []);
  /** The associations that own listed albums, only when there are two or more (else empty). */
  const associations = $derived(
    (page.data?.associations as Array<{ id: string; name: string }> | undefined) ?? []
  );
  const activeAssociation = $derived((page.data?.filter as string | null | undefined) ?? null);
  /** The campuses of the listed albums, only when there are two or more (else empty). */
  const campuses = $derived((page.data?.campuses as Campus[] | undefined) ?? []);
  const activeCampus = $derived((page.data?.campusFilter as Campus | null | undefined) ?? null);

  /** An address that keeps the OTHER filter, so choosing a campus does not drop the association. */
  function filterHref(asso: string | null, campus: Campus | null): string {
    const parts: string[] = [];
    if (asso) parts.push(`asso=${encodeURIComponent(asso)}`);
    if (campus) parts.push(`campus=${encodeURIComponent(campus)}`);
    return parts.length > 0 ? `/albums?${parts.join('&')}` : '/albums';
  }
  let showAlbumModal = $state(false);

  // FILTERED, not ranked, and that is the one surface where it is the right answer: the grid
  // buckets by school year and shows every match, so there is no truncation for a relevance order
  // to rescue - reordering here would only scramble the chronology inside a year. `fuzzyMatch` still carries the typo and word-inversion tolerance; only the sort is
  // declined. Every list that TRUNCATES uses `fuzzySearch` instead (see docs/wiki/search.md).
  let filteredAlbums = $derived(
    albumsView.search.trim()
      ? albums.filter((a) => fuzzyMatch(albumsView.search, `${a.name || ''} ${a.location || ''}`))
      : albums
  );

  let canCreateAlbum = $derived(
    holdsRight((page.data.session?.user as User | undefined)?.rights, 'manage_albums')
  );

  /** Start year of the school year an album belongs to; null when undated. */
  function schoolYearOf(dateStr?: string | null): number | null {
    if (!dateStr) return null;
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return null;
    const month = d.getMonth();
    const day = d.getDate();
    const afterRollover =
      month > SCHOOL_YEAR_START_MONTH ||
      (month === SCHOOL_YEAR_START_MONTH && day >= SCHOOL_YEAR_START_DAY);
    return afterRollover ? d.getFullYear() : d.getFullYear() - 1;
  }

  interface SchoolYearGroup {
    key: string;
    label: string;
    albums: Album[];
  }

  /**
   * Albums bucketed by school year (newest first, undated last). Only expanded groups are rendered,
   * which is what keeps a 300-album gallery to one short page. There is no month level under it any
   * more: Google Photos puts no heading between album tiles at all, and a month heading over two or
   * three tiles was most of what made the page read as a document rather than a gallery.
   */
  let schoolYearGroups = $derived.by<SchoolYearGroup[]>(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const byYear = new Map<number | null, Album[]>();
    for (const a of filteredAlbums) {
      const year = schoolYearOf(a.date);
      const bucket = byYear.get(year);
      if (bucket) {
        bucket.push(a);
      } else {
        byYear.set(year, [a]);
      }
    }

    const years = Array.from(byYear.keys()).sort((a, b) => {
      if (a === null) return 1;
      if (b === null) return -1;
      return b - a;
    });

    return years.map((year) => ({
      key: year === null ? 'undated' : String(year),
      label: year === null ? m.albums_no_date() : `${year}-${year + 1}`,
      albums: byYear.get(year) as Album[],
    }));
  });

  // Only the newest school year opens by default; a search opens everything
  // that matches, otherwise the results would hide behind collapsed headers.
  // The overrides live in albumsView so a return trip finds them unfolded.
  let searching = $derived(albumsView.search.trim().length > 0);

  function isExpanded(key: string, index: number): boolean {
    if (searching) return true;
    return albumsView.expandedYears[key] ?? index === 0;
  }

  function toggleYear(key: string, index: number) {
    albumsView.expandedYears = {
      ...albumsView.expandedYears,
      [key]: !isExpanded(key, index),
    };
  }

  onMount(() => {
    const rememberScroll = () => {
      albumsView.scrollY = window.scrollY;
    };
    window.addEventListener('scroll', rememberScroll, { passive: true });

    // One frame of slack so the restored folding is laid out before we jump.
    if (albumsView.consumeReturnTrip()) {
      const target = albumsView.scrollY;
      requestAnimationFrame(() => window.scrollTo(0, target));
    }

    return () => window.removeEventListener('scroll', rememberScroll);
  });

  /**
   * Stable per-album cover URL. `?v=` is the asset id, so the browser caches
   * the image forever and still picks up a cover change immediately.
   */
  function coverUrl(a: Album): string {
    return a.coverAssetId
      ? `/api/albums/${a.id}/cover?v=${a.coverAssetId}`
      : `/api/albums/${a.id}/cover`;
  }

  /** The card's date line ("13 sept. 2025"), empty for an undated album. */
  function albumDate(a: Album): string {
    if (!a.date) return '';
    return new Date(a.date).toLocaleDateString(getLocale(), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  /**
   * The card's ONE accessible name: title, date, then the visibility mark when there is one. The
   * visible title and date are `aria-hidden`, because a link reads its whole text content and
   * TalkBack announced every card twice (ui-redesign #19).
   */
  function albumCardLabel(a: Album, mark: 'private' | 'unlisted' | null): string {
    const markLabel =
      mark === 'private'
        ? m.albums_visibility_private()
        : mark === 'unlisted'
          ? m.albums_visibility_unlisted()
          : '';
    return [a.name, albumDate(a), markLabel].filter(Boolean).join(', ');
  }

  // Albums whose cover failed to load (typically an album with no photo yet).
  let coverErrors = $state<Record<string, boolean>>({});

  /**
   * The one visibility worth a mark on a card: the exceptions, to the people who set them. Every
   * member sees `authenticated` albums, so marking those put a lock-ish glyph on every card - Google
   * Photos marks nothing on a card, and download and delete live inside the album (its menu).
   */
  function visibilityMark(a: Album): 'private' | 'unlisted' | null {
    if (!canCreateAlbum) return null;
    if (a.visibility === 'private' || a.visibility === 'unlisted') return a.visibility;
    return null;
  }

  // The search is a magnifier in the header, opened on demand (Google Photos), not a standing field;
  // a return trip with a query finds it open.
  let searchOpen = $state(albumsView.search.trim().length > 0);
  let searchInput = $state<HTMLInputElement | null>(null);

  function openSearch() {
    searchOpen = true;
    requestAnimationFrame(() => searchInput?.focus());
  }

  function closeSearch() {
    albumsView.search = '';
    searchOpen = false;
  }

  async function handleAlbumCreated(newAlbumId: string | undefined, openable: boolean) {
    if (newAlbumId && !openable) {
      // The creator cannot open this album (no see-all right, not among its viewers): its page would
      // be a 403, so stay on the list, which the wizard confirmed with a message.
      await invalidateAll();
    } else if (newAlbumId) {
      try {
        await goto(`/albums/${newAlbumId}`);
      } catch (e) {
        window.location.reload();
      }
    } else {
      window.location.reload();
    }
  }
</script>

<svelte:head>
  <title>{m.albums_page_title()}</title>
</svelte:head>

<!-- A div, not a <main>: the layout's <main> is the page's landmark, and the global `main {}`
     rule would pad this one a second time (ui-redesign #10). -->
<div class="albums-main">
  <BackgroundBlobs />

  <div class="albums-container">
    <!-- Measured on Google Photos (Mi 9T app, web): the title and two icon buttons on ONE row - no
         standing search field, no filled "create" button. -->
    <PageHeader title={m.nav_albums()}>
      {#snippet actions()}
        <IconButton
          label={m.albums_search_aria()}
          active={searchOpen}
          expanded={searchOpen}
          onclick={() => (searchOpen ? closeSearch() : openSearch())}
        >
          <Search size={22} />
        </IconButton>
        {#if canCreateAlbum}
          <IconButton label={m.albums_create()} onclick={() => (showAlbumModal = true)}>
            <Plus size={24} />
          </IconButton>
        {/if}
      {/snippet}
    </PageHeader>

    {#if associations.length > 1}
      <!-- The filter lives in the address (?asso=), so a reload or a shared link shows the same list. -->
      <nav class="assoc-chips" aria-label={m.albums_assoc_filter_aria()} data-testid="assoc-filter">
        <a
          class="assoc-chip"
          class:active={!activeAssociation}
          aria-current={!activeAssociation ? 'true' : undefined}
          href={filterHref(null, activeCampus)}
        >
          {m.albums_assoc_all()}
        </a>
        {#each associations as a (a.id)}
          <a
            class="assoc-chip"
            class:active={activeAssociation === a.id}
            aria-current={activeAssociation === a.id ? 'true' : undefined}
            href={filterHref(a.id, activeCampus)}
          >
            {a.name}
          </a>
        {/each}
      </nav>
    {/if}

    {#if campuses.length > 1}
      <!-- Chips only when the list spans two campuses; the label never opens an album. -->
      <nav
        class="assoc-chips"
        aria-label={m.albums_campus_filter_aria()}
        data-testid="campus-filter"
      >
        <a
          class="assoc-chip"
          class:active={!activeCampus}
          aria-current={!activeCampus ? 'true' : undefined}
          href={filterHref(activeAssociation, null)}
        >
          {m.albums_campus_all()}
        </a>
        {#each campuses as c (c)}
          <a
            class="assoc-chip"
            class:active={activeCampus === c}
            aria-current={activeCampus === c ? 'true' : undefined}
            href={filterHref(activeAssociation, c)}
          >
            {campusName(c)}
          </a>
        {/each}
      </nav>
    {/if}

    {#if searchOpen}
      <div class="search-row" role="search" transition:fade={{ duration: 150 }}>
        <Search size={18} />
        <input
          bind:this={searchInput}
          class="search-input"
          type="text"
          inputmode="search"
          enterkeyhint="search"
          autocomplete="off"
          placeholder={m.albums_search_placeholder()}
          bind:value={albumsView.search}
          aria-label={m.albums_search_aria()}
          onkeydown={(e) => e.key === 'Escape' && closeSearch()}
        />
        <button
          type="button"
          class="search-clear"
          onclick={closeSearch}
          aria-label={m.albums_search_close()}
          title={m.albums_search_close()}
        >
          <X size={18} />
        </button>
      </div>
    {/if}

    {#if albums.length === 0}
      <div in:fade>
        <EmptyState icon={ImageIcon} title={m.albums_empty()} />
      </div>
    {:else if filteredAlbums.length === 0}
      <div in:fade>
        <EmptyState icon={Search} title={m.albums_no_match()} />
      </div>
    {:else}
      {#each schoolYearGroups as group, groupIndex (group.key)}
        {@const expanded = isExpanded(group.key, groupIndex)}
        <section class="year-group">
          <button
            type="button"
            class="year-header"
            aria-expanded={expanded}
            onclick={() => toggleYear(group.key, groupIndex)}
          >
            <h2 class="year-title">{group.label}</h2>
            <!-- Seen as a bare number; heard as "14 albums" rather than "2026-2027 14". -->
            <span class="year-count" aria-hidden="true">{group.albums.length}</span>
            <span class="sr-only">{m.albums_year_count({ count: group.albums.length })}</span>
            <span class="year-chevron" class:open={expanded}><ChevronRight size={18} /></span>
          </button>

          {#if expanded}
            <div class="album-grid">
              {#each group.albums as a (a.id)}
                {@const mark = visibilityMark(a)}
                <a
                  href={`/albums/${a.id}`}
                  class="album-item"
                  aria-label={albumCardLabel(a, mark)}
                  class:album-hidden={!a.visible && canCreateAlbum}
                >
                  <div class="album-cover-wrapper">
                    {#if coverErrors[a.id]}
                      <div class="cover-placeholder"><ImageIcon size={32} /></div>
                    {:else}
                      <LazyImage
                        src={coverUrl(a)}
                        alt=""
                        class="album-cover"
                        aspectRatio="1"
                        isVideo={a.coverAssetType === 'VIDEO'}
                        radius="0"
                        onError={() => (coverErrors = { ...coverErrors, [a.id]: true })}
                      />
                    {/if}
                  </div>
                  <span class="album-name" aria-hidden="true">{a.name}</span>
                  <span class="album-meta" aria-hidden="true">
                    {#if mark === 'private'}
                      <span class="mark" title={m.albums_visibility_private()}>
                        <Lock size={12} />
                      </span>
                    {:else if mark === 'unlisted'}
                      <span class="mark" title={m.albums_visibility_unlisted()}>
                        <LinkIcon size={12} />
                      </span>
                    {/if}
                    {albumDate(a)}
                  </span>
                  {#if associations.length > 1 && a.associations?.length}
                    <span class="album-assoc" aria-hidden="true">{a.associations.join(', ')}</span>
                  {/if}
                  {#if campuses.length > 1 && a.campuses?.length}
                    <span class="album-assoc" aria-hidden="true">
                      {a.campuses.map((c) => campusName(c as Campus)).join(', ')}
                    </span>
                  {/if}
                </a>
              {/each}
            </div>
          {/if}
        </section>
      {/each}
    {/if}
  </div>

  {#if showAlbumModal}
    <AlbumWizard onClose={() => (showAlbumModal = false)} onSuccess={handleAlbumCreated} />
  {/if}
</div>

<style>
  .albums-main {
    position: relative;
    min-height: 100vh;
    color: var(--text-primary);
    overflow-x: hidden;
  }

  /* Google Photos web: 24-32px gutters around ~254px tiles; the app: 16dp. Width and gutter are
     the layout's <main> alone (ui-redesign #10). */
  .albums-container {
    position: relative;
    z-index: 1;
    padding: 0.5rem 0 6rem;
  }

  /* The search field's clear button: stated in full, the global `button` rule would fill it. */
  .search-clear {
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 50%;
    background: transparent;
    cursor: pointer;
  }

  .search-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    height: 48px;
    margin-bottom: 1.5rem;
    padding: 0 0.375rem 0 1rem;
    border-radius: 999px;
    background: color-mix(in srgb, var(--text-primary) 8%, transparent);
    color: var(--text-secondary);
  }
  .search-input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text-primary);
    font-size: 1rem;
    outline: none;
  }
  .search-clear {
    width: 36px;
    height: 36px;
    color: var(--text-secondary);
  }

  /* A plain small heading that folds, not a banner: title, count, chevron. */
  .year-group {
    margin-bottom: 1.5rem;
  }
  .year-header {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 0.5rem;
    width: 100%;
    padding: 0.5rem 0;
    margin-bottom: 0.75rem;
    background: none;
    border: none;
    color: inherit;
    cursor: pointer;
    text-align: left;
  }
  .year-header:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
    border-radius: var(--radius-xs);
  }
  .year-title {
    font-size: 1rem;
    font-weight: 600;
    margin: 0;
  }
  .year-count {
    color: var(--text-secondary);
    font-size: 0.9rem;
  }
  .year-chevron {
    display: flex;
    color: var(--text-secondary);
    transition: transform 0.2s ease;
  }
  .year-chevron.open {
    transform: rotate(90deg);
  }

  .album-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
    gap: 1.5rem 2rem;
  }

  /* A tile is a square cover with its caption BELOW it (Google Photos), not a caption on a gradient
     over the photo - which cut every long title to one line. */
  .album-item {
    display: flex;
    flex-direction: column;
    min-width: 0;
    text-decoration: none;
    color: inherit;
  }
  .album-item.album-hidden {
    filter: grayscale(100%);
    opacity: 0.6;
  }
  .album-cover-wrapper {
    position: relative;
    aspect-ratio: 1;
    border-radius: var(--radius);
    overflow: hidden;
    background: var(--surface);
    transition: filter 0.15s ease;
  }
  :global(.album-cover) {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    border-radius: 0 !important;
  }
  .album-item:hover .album-cover-wrapper {
    filter: brightness(0.9);
  }
  .album-item:focus-visible {
    outline: none;
  }
  .album-item:focus-visible .album-cover-wrapper {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .album-name {
    margin-top: 0.6rem;
    font-size: 1rem;
    font-weight: 500;
    line-height: 1.3;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .album-meta {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    margin-top: 0.15rem;
    font-size: 0.8rem;
    color: var(--text-secondary);
  }
  .mark {
    display: flex;
  }
  .album-assoc {
    display: block;
    margin-top: 0.1rem;
    font-size: 0.75rem;
    color: var(--text-secondary);
  }
  .assoc-chips {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin: 0 0 1rem;
  }
  .assoc-chip {
    padding: 0.3rem 0.85rem;
    border-radius: 999px;
    border: 1px solid var(--surface-border);
    color: var(--text-secondary);
    text-decoration: none;
    font-size: 0.85rem;
  }
  .assoc-chip.active {
    color: var(--text-primary);
    border-color: var(--text-primary);
  }

  .cover-placeholder {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
    opacity: 0.3;
  }

  /* The app: two columns, 16dp margins and gap, ~24dp between rows. */
  @media (max-width: 640px) {
    .albums-container {
      padding-top: 0;
    }
    .album-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 1.25rem 1rem;
    }
  }
</style>
