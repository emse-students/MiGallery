<!--
  AdminPager.svelte - previous / next links under a paged admin list (src/lib/admin/paging.ts).
  Plain links: the page is in the address, so it works without a script and is bookmarkable.
-->
<script lang="ts">
  import { ChevronLeft, ChevronRight } from '#lib/icons.ts';
  import type { Paged } from '#lib/admin/paging.ts';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    paging: Pick<Paged<unknown>, 'page' | 'pages' | 'total' | 'size'>;
    /** The address of the same list at a given page. */
    hrefFor: (page: number) => string;
  }

  let { paging, hrefFor }: Props = $props();
  const from = $derived(paging.total === 0 ? 0 : (paging.page - 1) * paging.size + 1);
  const to = $derived(Math.min(paging.total, paging.page * paging.size));
</script>

{#if paging.pages > 1}
  <nav class="pager" aria-label={m.adm_pager_aria()}>
    <span class="range">{m.adm_pager_range({ from, to, total: paging.total })}</span>
    <span class="steps">
      {#if paging.page > 1}
        <a href={hrefFor(paging.page - 1)} rel="prev">
          <ChevronLeft size={16} />
          {m.adm_pager_prev()}
        </a>
      {/if}
      <span class="page">{m.adm_pager_page({ page: paging.page, pages: paging.pages })}</span>
      {#if paging.page < paging.pages}
        <a href={hrefFor(paging.page + 1)} rel="next">
          {m.adm_pager_next()}
          <ChevronRight size={16} />
        </a>
      {/if}
    </span>
  </nav>
{/if}

<style>
  .pager {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    margin-top: 1rem;
    font-size: 0.9rem;
    color: var(--text-secondary);
  }
  .steps {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .steps a {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    min-height: 2.5rem;
    padding: 0 0.75rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--text-primary);
    text-decoration: none;
  }
  .steps a:hover {
    background: var(--bg-tertiary);
  }
</style>
