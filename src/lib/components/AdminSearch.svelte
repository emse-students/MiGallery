<!--
  AdminSearch.svelte - the search box of a long admin list.

  The text lives in the address (`?q=`), so the server filters and cuts the list: typing waits a
  moment, then navigates in place (same history entry, focus and scroll kept). Enter searches at once.
-->
<script lang="ts">
  import { untrack, onDestroy } from 'svelte';
  import { goto } from '$app/navigation';
  import { Search, X } from '#lib/icons.ts';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    /** The search currently applied (from the address). */
    value: string;
    placeholder: string;
    /** The address of the same list for a given search text. */
    hrefFor: (q: string) => string;
  }

  let { value, placeholder, hrefFor }: Props = $props();

  let text = $state(untrack(() => value));
  let timer: ReturnType<typeof setTimeout> | undefined;

  function go() {
    clearTimeout(timer);
    const q = text.trim();
    console.debug('[admin-search] navigating', { q });
    void goto(hrefFor(q), { reset: false, replaceState: true });
  }

  function typed() {
    clearTimeout(timer);
    timer = setTimeout(go, 250);
  }

  function clear() {
    text = '';
    go();
  }

  onDestroy(() => clearTimeout(timer));
</script>

<form
  class="admin-search"
  method="GET"
  role="search"
  onsubmit={(e) => {
    e.preventDefault();
    go();
  }}
>
  <Search size={16} aria-hidden="true" />
  <input
    type="search"
    name="q"
    {placeholder}
    aria-label={placeholder}
    autocomplete="off"
    bind:value={text}
    oninput={typed}
  />
  {#if text}
    <button type="button" class="clear" onclick={clear} aria-label={m.adm_search_clear()}>
      <X size={16} />
    </button>
  {/if}
</form>

<style>
  .admin-search {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0 0.75rem;
    min-height: 2.75rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--text-secondary);
  }
  .admin-search:focus-within {
    border-color: var(--accent);
  }
  input {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    outline: none;
    color: var(--text-primary);
    font-size: 0.95rem;
  }
  .clear {
    display: flex;
    align-items: center;
    padding: 0.25rem;
    background: none;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
  }
</style>
