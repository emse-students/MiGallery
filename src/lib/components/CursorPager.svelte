<!--
  CursorPager.svelte - "newer / older" links under a list that is paged by a cursor (the audit feed:
  an entry spans a variable number of rows, so there is no page count to jump through). The links
  carry the cursor in the address, like `AdminPager`, so it works without a script.
-->
<script lang="ts">
  import { ChevronLeft, ChevronRight } from '#lib/icons.ts';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    /** The page shown, 1-based (how many cursors were walked, plus one). */
    page: number;
    /** The address of the previous page, or null on the first. */
    prevHref: string | null;
    /** The address of the next page, or null on the last. */
    nextHref: string | null;
  }

  let { page, prevHref, nextHref }: Props = $props();
</script>

{#if prevHref || nextHref}
  <nav class="pager" aria-label={m.adm_pager_aria()}>
    {#if prevHref}
      <a class="btn" href={prevHref} rel="prev"><ChevronLeft size={16} /> {m.adm_pager_prev()}</a>
    {/if}
    <span class="page">{m.common_page({ page })}</span>
    {#if nextHref}
      <a class="btn" href={nextHref} rel="next">{m.adm_pager_next()} <ChevronRight size={16} /></a>
    {/if}
  </nav>
{/if}

<style>
  .pager {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    margin-top: 1rem;
    font-size: 0.9rem;
    color: var(--text-secondary);
  }
</style>
