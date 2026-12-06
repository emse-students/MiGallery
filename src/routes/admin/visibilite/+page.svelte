<script lang="ts">
  import { Eye } from '#lib/icons.ts';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { describeAlbumReach } from '#lib/admin/visibility-text.ts';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  const section = adminEntry('visibilite');
  const rows = $derived(
    data.rows.map((row) => ({ row, reach: describeAlbumReach(row, getLocale()) }))
  );
  const s = $derived(data.summary);
</script>

<svelte:head>
  <title>{section.label()} - {m.adm_page_title()}</title>
</svelte:head>

<AdminPage title={section.label()} subtitle={section.summary()} icon={Eye} maxWidth="1000px">
  <p class="text-muted note">{m.vis_readonly()}</p>

  <ul class="tiles" data-testid="vis-summary">
    <li><strong>{s.private}</strong> {m.vis_summary_private()}</li>
    <li><strong>{s.authenticated}</strong> {m.vis_summary_authenticated()}</li>
    <li><strong>{s.unlisted}</strong> {m.vis_summary_unlisted()}</li>
    <li class:warn={s.legacyLinks > 0}>
      <strong>{s.legacyLinks}</strong>
      {m.vis_summary_legacy()}
    </li>
    <li class:warn={s.unlistedWithoutLink > 0}>
      <strong>{s.unlistedWithoutLink}</strong>
      {m.vis_summary_nolink()}
    </li>
  </ul>

  {#if rows.length === 0}
    <EmptyState icon={Eye} title={m.vis_empty()} />
  {:else}
    <h2>{m.vis_title_count({ count: rows.length })}</h2>
    <ul class="albums">
      {#each rows as { row, reach } (row.id)}
        <li class="album" data-visibility={row.visibility}>
          <div class="album-head">
            <a href="/albums/{row.id}">{row.name}</a>
            {#if !row.listed}<span class="pill">{m.vis_row_hidden()}</span>{/if}
            {#if row.liveLinks > 0}
              <span class="pill">{m.vis_row_links({ count: row.liveLinks })}</span>
            {/if}
          </div>
          <p class="who">{reach.who}</p>
          {#each reach.flags as flag (flag)}
            <p class="flag">{flag}</p>
          {/each}
        </li>
      {/each}
    </ul>
  {/if}
</AdminPage>

<style>
  .note {
    margin: 0 0 1rem;
    font-size: 0.9rem;
  }
  .tiles {
    list-style: none;
    margin: 0 0 1.5rem;
    padding: 0;
    display: grid;
    gap: 0.75rem;
    grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
  }
  .tiles li {
    padding: 0.8rem 1rem;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-md);
    font-size: 0.88rem;
    color: var(--text-secondary);
  }
  .tiles li strong {
    display: block;
    font-size: 1.5rem;
    color: var(--text-primary);
  }
  .tiles li.warn {
    border-color: var(--warning, var(--accent));
  }
  h2 {
    font-size: 1.1rem;
    margin: 0 0 0.75rem;
  }
  .albums {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.6rem;
  }
  .album {
    padding: 0.8rem 1rem;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-left: 4px solid var(--success);
    border-radius: var(--radius-md);
  }
  .album[data-visibility='unlisted'] {
    border-left-color: var(--warning, var(--accent));
  }
  .album[data-visibility='private'] {
    border-left-color: var(--text-secondary);
  }
  .album-head {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .album-head a {
    font-weight: 600;
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
  .pill {
    font-size: 0.75rem;
    padding: 0.1rem 0.5rem;
    border-radius: 999px;
    background: var(--bg-tertiary);
    color: var(--text-secondary);
  }
  .who {
    margin: 0.35rem 0 0;
    font-size: 0.9rem;
    color: var(--text-secondary);
  }
  .flag {
    margin: 0.25rem 0 0;
    font-size: 0.85rem;
    color: var(--warning, var(--text-primary));
  }
</style>
