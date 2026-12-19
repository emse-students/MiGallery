<script lang="ts">
  import { page } from '$app/state';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import AdminPager from '#lib/components/AdminPager.svelte';
  import AdminRow from '#lib/components/AdminRow.svelte';
  import AdminTiles, { type AdminTile } from '#lib/components/AdminTiles.svelte';
  import PersonRows from '#lib/components/PersonRows.svelte';
  import PersonTag from '#lib/components/PersonTag.svelte';
  import AdminSearch from '#lib/components/AdminSearch.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import { Eye } from '#lib/icons.ts';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { listHref } from '#lib/admin/paging.ts';
  import type { VisibilityFilter } from '#lib/admin/visibility-filter.ts';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  const section = adminEntry('visibilite');
  const s = $derived(data.summary);
  const base = '/admin/visibilite';

  /** The tiles are filters; "all" is the first, so the filter can always be lifted. */
  const tiles = $derived<AdminTile[]>(
    [
      { filter: 'all', label: m.vis_summary_all(), count: s.total, warn: false },
      { filter: 'private', label: m.vis_summary_private(), count: s.private, warn: false },
      {
        filter: 'authenticated',
        label: m.vis_summary_authenticated(),
        count: s.authenticated,
        warn: false,
      },
      { filter: 'unlisted', label: m.vis_summary_unlisted(), count: s.unlisted, warn: false },
      {
        filter: 'legacy',
        label: m.vis_summary_legacy(),
        count: s.legacyLinks,
        warn: s.legacyLinks > 0,
      },
      {
        filter: 'nolink',
        label: m.vis_summary_nolink(),
        count: s.unlistedWithoutLink,
        warn: s.unlistedWithoutLink > 0,
      },
    ].map((t) => ({
      key: t.filter,
      label: t.label,
      count: t.count,
      warn: t.warn,
      current: data.filter === t.filter,
      href: listHref(base, page.url.searchParams, { f: t.filter === 'all' ? null : t.filter }),
    }))
  );

  /** The second grey line of a row: who is named, and the state of the link. */
  function linkLine(row: (typeof data.rows)[number]): string {
    if (row.visibility !== 'unlisted') return '';
    if (row.legacyLink) return m.vis_link_legacy();
    if (row.liveLinks === 0) return m.vis_link_none();
    return m.vis_row_links({ count: row.liveLinks });
  }
  const namedLine = (row: (typeof data.rows)[number]) =>
    row.namedUsers > 0 ? m.vis_named_count({ count: row.namedUsers }) : '';

  const badge = (v: string) =>
    v === 'authenticated'
      ? m.vis_badge_authenticated()
      : v === 'unlisted'
        ? m.vis_badge_unlisted()
        : m.vis_badge_private();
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
  <AdminTiles {tiles} label={m.vis_summary_aria()} testid="vis-summary" />

  <AdminSearch
    value={data.q}
    placeholder={m.vis_search_ph()}
    hrefFor={(q) => listHref(base, page.url.searchParams, { q })}
  />

  {#if data.paging.total === 0}
    <EmptyState icon={Eye} title={data.summary.total === 0 ? m.vis_empty() : m.vis_no_match()} />
  {:else}
    <p class="count">{m.vis_title_count({ count: data.paging.total })}</p>
    <PersonRows testid="vis-rows">
      {#each data.rows as row (row.id)}
        <AdminRow title={row.name} lines={[namedLine(row), linkLine(row)]} state={row.visibility}>
          {#snippet badges()}
            <PersonTag text={badge(row.visibility)} />
            {#if !row.listed}<PersonTag text={m.vis_row_hidden()} />{/if}
          {/snippet}
          {#snippet actions()}
            <a class="btn" href="/albums/{row.id}">{m.vis_row_open()}</a>
            <a class="btn" href="/albums/{row.id}?edit=1">{m.vis_row_edit()}</a>
          {/snippet}
        </AdminRow>
      {/each}
    </PersonRows>
    <AdminPager
      paging={data.paging}
      hrefFor={(p) => listHref(base, page.url.searchParams, { page: p })}
    />
  {/if}
</AdminPage>

<style>
  .count {
    margin: 1rem 0 0.5rem;
    font-size: 0.9rem;
    color: var(--text-secondary);
  }
</style>
