<script lang="ts">
  import { page } from '$app/state';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import AdminPager from '#lib/components/AdminPager.svelte';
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

  /** The five tiles are filters; "all" is the sixth, so the filter can always be lifted. */
  const tiles = $derived<
    { filter: VisibilityFilter; label: string; count: number; warn?: boolean }[]
  >([
    { filter: 'all', label: m.vis_summary_all(), count: s.total },
    { filter: 'private', label: m.vis_summary_private(), count: s.private },
    { filter: 'authenticated', label: m.vis_summary_authenticated(), count: s.authenticated },
    { filter: 'unlisted', label: m.vis_summary_unlisted(), count: s.unlisted },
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
  ]);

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
  <p class="text-muted note">{m.vis_readonly()}</p>

  <ul class="tiles" data-testid="vis-summary">
    {#each tiles as tile (tile.filter)}
      <li class:warn={tile.warn} class:current={data.filter === tile.filter}>
        <a
          href={listHref(base, page.url.searchParams, {
            f: tile.filter === 'all' ? null : tile.filter,
          })}
          aria-current={data.filter === tile.filter ? 'true' : undefined}
        >
          <strong>{tile.count}</strong>
          {tile.label}
        </a>
      </li>
    {/each}
  </ul>

  <AdminSearch
    value={data.q}
    placeholder={m.vis_search_ph()}
    hrefFor={(q) => listHref(base, page.url.searchParams, { q })}
  />

  {#if data.paging.total === 0}
    <EmptyState icon={Eye} title={data.summary.total === 0 ? m.vis_empty() : m.vis_no_match()} />
  {:else}
    <p class="count">{m.vis_title_count({ count: data.paging.total })}</p>
    <div class="table-wrap">
      <table class="albums">
        <thead>
          <tr>
            <th>{m.vis_col_album()}</th>
            <th>{m.vis_col_access()}</th>
            <th class="num">{m.vis_col_named()}</th>
            <th>{m.vis_col_link()}</th>
          </tr>
        </thead>
        <tbody>
          {#each data.rows as row (row.id)}
            <tr data-visibility={row.visibility}>
              <td class="name">
                <a href="/albums/{row.id}">{row.name}</a>
                <a class="edit" href="/albums/{row.id}?edit=1">{m.vis_row_edit()}</a>
                {#if !row.listed}<span class="pill">{m.vis_row_hidden()}</span>{/if}
              </td>
              <td><span class="badge {row.visibility}">{badge(row.visibility)}</span></td>
              <td class="num">{row.namedUsers > 0 ? row.namedUsers : '-'}</td>
              <td class="link-state">
                {#if row.visibility !== 'unlisted'}
                  -
                {:else if row.legacyLink}
                  <span class="warn-text">{m.vis_link_legacy()}</span>
                {:else if row.liveLinks === 0}
                  <span class="warn-text">{m.vis_link_none()}</span>
                {:else}
                  {m.vis_row_links({ count: row.liveLinks })}
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <AdminPager
      paging={data.paging}
      hrefFor={(p) => listHref(base, page.url.searchParams, { page: p })}
    />
  {/if}
</AdminPage>

<style>
  .note {
    margin: 0 0 1rem;
    font-size: 0.9rem;
  }
  .tiles {
    list-style: none;
    margin: 0 0 1rem;
    padding: 0;
    display: grid;
    gap: 0.5rem;
    grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr));
  }
  .tiles li {
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-md);
    font-size: 0.85rem;
  }
  .tiles li a {
    display: block;
    padding: 0.6rem 0.9rem;
    color: var(--text-secondary);
    text-decoration: none;
  }
  .tiles li strong {
    display: block;
    font-size: 1.4rem;
    color: var(--text-primary);
  }
  .tiles li.warn {
    border-color: var(--warning, var(--accent));
  }
  .tiles li.current {
    border-color: var(--accent);
    background: var(--bg-tertiary);
  }
  .count {
    margin: 1rem 0 0.5rem;
    font-size: 0.9rem;
    color: var(--text-secondary);
  }
  .table-wrap {
    overflow-x: auto;
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-md);
    background: var(--surface);
  }
  .albums {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.9rem;
  }
  .albums th {
    text-align: left;
    padding: 0.5rem 0.75rem;
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
  }
  .albums td {
    padding: 0.5rem 0.75rem;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }
  .albums tbody tr:last-child td {
    border-bottom: none;
  }
  .num {
    text-align: right;
    white-space: nowrap;
  }
  .name {
    min-width: 12rem;
  }
  .name a:first-child {
    font-weight: 600;
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
  .edit {
    margin-left: 0.5rem;
    font-size: 0.8rem;
    color: var(--accent);
  }
  .pill {
    margin-left: 0.5rem;
    font-size: 0.72rem;
    padding: 0.1rem 0.45rem;
    border-radius: 999px;
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .badge {
    display: inline-block;
    padding: 0.1rem 0.6rem;
    border-radius: 999px;
    font-size: 0.78rem;
    font-weight: 600;
    white-space: nowrap;
    background: var(--bg-tertiary);
    color: var(--text-secondary);
  }
  .badge.authenticated {
    color: var(--success);
  }
  .badge.unlisted {
    color: var(--warning, var(--accent));
  }
  .link-state {
    white-space: nowrap;
    color: var(--text-secondary);
  }
  .warn-text {
    color: var(--warning, var(--text-primary));
  }
</style>
