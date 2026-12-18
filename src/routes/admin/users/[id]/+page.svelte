<script lang="ts">
  import { page } from '$app/state';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import AdminPager from '#lib/components/AdminPager.svelte';
  import AdminSearch from '#lib/components/AdminSearch.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import { Eye } from '#lib/icons.ts';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { listHref } from '#lib/admin/paging.ts';
  import { ruleText } from '#lib/admin/visibility-text.ts';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  const section = adminEntry('users');
  const base = $derived(page.url.pathname);
  const who = $derived(
    data.notFound ? m.vet_unknown() : (data.member?.name ?? m.vet_result_visitor())
  );
  const byVis = $derived(data.summary.byVisibility);
  /** The legacy `mitviste` label stays for one release (docs/wiki/governance.md). */
  const roleLabel = (r: string) =>
    ({ admin: m.usr_role_admin(), mitviste: m.usr_role_mitviste() })[r as 'admin' | 'mitviste'] ??
    m.usr_role_user();
  const badge = (v: string) =>
    v === 'authenticated'
      ? m.vis_badge_authenticated()
      : v === 'unlisted'
        ? m.vis_badge_unlisted()
        : m.vis_badge_private();
</script>

<svelte:head>
  <title>{m.vet_page_title({ who })} - {m.adm_page_title()}</title>
</svelte:head>

<AdminPage title={who} subtitle={m.vet_page_subtitle()} icon={section.icon} maxWidth="1100px">
  {#snippet actions()}
    {#if data.member}
      <a class="btn" href="/admin/login-as?u={encodeURIComponent(data.member.id)}">
        {m.vet_act_as()}
      </a>
    {/if}
  {/snippet}

  <p class="back"><a href="/admin/users">← {m.vet_back()}</a></p>

  {#if data.notFound}
    <div data-testid="vet-unknown">
      <EmptyState icon={Eye} title={m.vet_unknown()}>
        <a class="btn" href="/admin/users">{m.vet_back()}</a>
      </EmptyState>
    </div>
  {:else}
    {#if data.member}
      <p class="identity">
        <span class="pill">{roleLabel(data.member.role)}</span>
        {#each data.member.associations as name (name)}<span class="pill">{name}</span>{/each}
        {#if data.member.promo}<span class="pill">{data.member.promo}</span>{/if}
        {#if data.member.formation}<span class="pill">{data.member.formation}</span>{/if}
      </p>
    {/if}
    <p class="text-muted note" data-testid="vet-readonly">{m.vet_readonly()}</p>

    <ul class="tiles" data-testid="vet-summary">
      <li class:current={data.show === 'all'}>
        <a href={listHref(base, page.url.searchParams, { show: null })}>
          <strong>{data.summary.open} / {data.summary.total}</strong>
          {m.vet_tile_all()}
        </a>
      </li>
      <li class:current={data.show === 'open'}>
        <a href={listHref(base, page.url.searchParams, { show: 'open' })}>
          <strong>{data.summary.open}</strong>
          {m.vet_open()}
        </a>
      </li>
      <li class:current={data.show === 'closed'}>
        <a href={listHref(base, page.url.searchParams, { show: 'closed' })}>
          <strong>{data.summary.total - data.summary.open}</strong>
          {m.vet_closed()}
        </a>
      </li>
    </ul>
    <p class="split">
      {m.vet_split({
        private: byVis.private.open,
        privateTotal: byVis.private.total,
        authenticated: byVis.authenticated.open,
        authenticatedTotal: byVis.authenticated.total,
        unlisted: byVis.unlisted.open,
        unlistedTotal: byVis.unlisted.total,
      })}
    </p>

    <AdminSearch
      value={data.q}
      placeholder={m.vet_search_ph()}
      hrefFor={(q) => listHref(base, page.url.searchParams, { q })}
    />

    {#if data.paging.total === 0}
      <EmptyState icon={Eye} title={m.vis_no_match()} />
    {:else}
      <div class="table-wrap">
        <table class="albums">
          <thead>
            <tr>
              <th>{m.vis_col_album()}</th>
              <th>{m.vis_col_access()}</th>
              <th>{m.vet_col_answer()}</th>
              <th>{m.vet_col_why()}</th>
            </tr>
          </thead>
          <tbody>
            {#each data.rows as row (row.id)}
              <tr class:closed={!row.allowed} data-allowed={row.allowed}>
                <td class="name"><a href="/albums/{row.id}">{row.name}</a></td>
                <td><span class="badge">{badge(row.visibility)}</span></td>
                <td class="answer">
                  <span class="pill">{row.allowed ? m.vet_open() : m.vet_closed()}</span>
                  {#if row.allowed && !row.listed}
                    <span class="pill" data-testid="vet-hidden">{m.vet_hidden()}</span>
                  {/if}
                </td>
                <td class="why">{ruleText(row.rule, getLocale())}</td>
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
  {/if}
</AdminPage>

<style>
  .back {
    margin: 0 0 0.5rem;
    font-size: 0.9rem;
  }
  .identity {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin: 0 0 0.5rem;
  }
  .note {
    margin: 0 0 1rem;
    font-size: 0.9rem;
  }
  .tiles {
    list-style: none;
    margin: 0 0 0.5rem;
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
  .tiles li.current {
    border-color: var(--accent);
    background: var(--bg-tertiary);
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
  .split {
    margin: 0 0 1rem;
    font-size: 0.85rem;
    color: var(--text-secondary);
  }
  .table-wrap {
    overflow-x: auto;
    margin-top: 1rem;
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
  tr.closed {
    opacity: 0.8;
  }
  .name {
    min-width: 12rem;
  }
  .name a {
    font-weight: 600;
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
  .answer {
    white-space: nowrap;
  }
  .why {
    min-width: 14rem;
    color: var(--text-secondary);
  }
  .pill,
  .badge {
    display: inline-block;
    font-size: 0.75rem;
    padding: 0.1rem 0.55rem;
    border-radius: 999px;
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    white-space: nowrap;
  }
</style>
