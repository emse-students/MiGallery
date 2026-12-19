<!--
  AdminTiles.svelte - the filter tiles (or tabs) of an admin list, each with its count.

  A tile is a link: the filter lives in the address (`?f=`, `?a=`), so a reload or a shared link shows
  the same list and it works before any script runs. The same look serves "filters with counts" (users,
  albums by visibility) and "one tab per association" (a second grey line under the count).
-->
<script lang="ts">
  /** One tile: where it goes, what it says and how many rows it holds. */
  export interface AdminTile {
    key: string;
    label: string;
    /** The number on the tile; omitted when no honest count exists (the audit categories). */
    count?: number;
    href: string;
    current: boolean;
    /** A second, grey line under the label (a campus, an album count). */
    sub?: string | null;
    /** Highlights a count that needs attention. */
    warn?: boolean;
  }

  interface Props {
    tiles: AdminTile[];
    /** The accessible name of the group. */
    label: string;
    testid?: string;
  }

  let { tiles, label, testid }: Props = $props();
</script>

<nav aria-label={label} data-testid={testid}>
  <ul class="tiles">
    {#each tiles as tile (tile.key)}
      <li class:warn={tile.warn} class:current={tile.current}>
        <a href={tile.href} aria-current={tile.current ? 'true' : undefined}>
          {#if tile.count !== undefined}<strong>{tile.count}</strong>{/if}
          <span class="tile-label">{tile.label}</span>
          {#if tile.sub}<span class="tile-sub">{tile.sub}</span>{/if}
        </a>
      </li>
    {/each}
  </ul>
</nav>

<style>
  .tiles {
    list-style: none;
    margin: 0 0 1rem;
    padding: 0;
    display: grid;
    gap: 0.5rem;
    grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr));
  }
  li {
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-md);
    font-size: 0.85rem;
  }
  a {
    display: block;
    padding: 0.6rem 0.9rem;
    color: var(--text-secondary);
    text-decoration: none;
  }
  strong {
    display: block;
    font-size: 1.4rem;
    color: var(--text-primary);
  }
  .tile-label {
    display: block;
    overflow-wrap: anywhere;
  }
  .tile-sub {
    display: block;
    margin-top: 0.1rem;
    font-size: 0.78rem;
    color: var(--text-muted);
  }
  li.warn {
    border-color: var(--warning, var(--accent));
  }
  li.current {
    border-color: var(--accent);
    background: var(--bg-tertiary);
  }
  li.current .tile-label {
    color: var(--text-primary);
  }
</style>
