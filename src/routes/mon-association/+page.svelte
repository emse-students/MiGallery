<script lang="ts">
  import { page } from '$app/state';
  import { Users } from '@lucide/svelte';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import AdminTiles from '#lib/components/AdminTiles.svelte';
  import AssociationMembers from '#lib/components/AssociationMembers.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import { listHref } from '#lib/admin/paging.ts';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  const base = '/mon-association';

  /** One tile per association the account manages, only when there are several. */
  const tiles = $derived(
    data.managed.map((a) => ({
      key: a.id,
      label: a.name,
      count: a.members,
      href: listHref(base, page.url.searchParams, { a: a.id, q: null }),
      current: a.id === data.current.id,
    }))
  );

  /** The sentence of a refusal the route typed; the code, never the English text, decides. */
  const REFUSAL: Record<string, () => string> = {
    ceiling: () => m.myassoc_err_ceiling(),
    'last-manager': () => m.myassoc_err_last_manager(),
    'not-a-manager': () => m.myassoc_err_not_manager(),
    'invalid-target': () => m.myassoc_err_invalid_target(),
  };

  /** Every code the route answers has a sentence; anything else is generic, never raw text. */
  function describeRefusal(code: string | undefined): string {
    const known = code ? REFUSAL[code] : undefined;
    return m.common_fail_detail({ error: known ? known() : m.myassoc_err_unknown() });
  }
</script>

<svelte:head>
  <title>{m.myassoc_page_title()}</title>
</svelte:head>

<AdminPage
  title={m.myassoc_page_title()}
  subtitle={m.myassoc_intro({ association: data.current.name })}
  icon={Users}
  maxWidth="1100px"
>
  {#if data.managed.length > 1}
    <AdminTiles {tiles} label={m.myassoc_switch_aria()} testid="myassoc-switcher" />
  {/if}

  <p class="note" data-testid="myassoc-levels">{m.myassoc_levels()}</p>
  <p class="note">{m.myassoc_ceiling_note()}</p>

  <AssociationMembers
    association={data.current}
    rows={data.members}
    paging={data.paging}
    total={data.memberTotal}
    q={data.q}
    {base}
    endpoint="/api/associations"
    ceiling={data.ceiling}
    {describeRefusal}
  />

  <h2>{m.myassoc_albums_title()}</h2>
  <p class="note">{m.myassoc_albums_note()}</p>
  {#if data.albums.length === 0}
    <EmptyState title={m.myassoc_albums_empty()} size="sm" />
  {:else}
    <ul class="albums" data-testid="myassoc-albums">
      {#each data.albums as album (album.id)}
        <li><a href={`/albums/${album.id}`}>{album.name}</a></li>
      {/each}
    </ul>
  {/if}
  <p class="note">{m.myassoc_bin_note()}</p>
</AdminPage>

<style>
  .note {
    margin: 0 0 0.75rem;
    font-size: var(--text-sm, 0.875rem);
    color: var(--text-secondary);
  }
  h2 {
    font-size: 1.1rem;
    margin: 2rem 0 0.5rem;
    color: var(--text-primary);
  }
  .albums {
    list-style: none;
    margin: 0 0 1rem;
    padding: 0;
    display: grid;
    gap: 0.3rem;
  }
</style>
