<!--
  AdminRow.svelte - the row of every admin list that is NOT a person (an album, a key, a trashed
  item, a log line): a leading slot, a title with small tags, up to two grey info lines and the
  actions right-aligned. Same look as `PersonRow` and sits inside the same `PersonRows` container
  (it carries the `person-row` class the container borders).
-->
<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    /** The bold first line. Ignored when `heading` is given. */
    title?: string;
    /** A custom bold first line (a link). */
    heading?: Snippet;
    /** The grey lines under the title. */
    lines?: string[];
    /** Small tags after the title. */
    badges?: Snippet;
    /** Before the text: a thumbnail, an icon. */
    leading?: Snippet;
    actions?: Snippet;
    testid?: string;
    /** A value for `data-state`, for tests and styling hooks. */
    state?: string;
  }

  let { title, heading, lines = [], badges, leading, actions, testid, state }: Props = $props();
  const shownLines = $derived(lines.filter((line) => line.length > 0));
</script>

<div class="person-row admin-row" data-testid={testid} data-state={state}>
  <div class="identity">
    {#if leading}<div class="leading">{@render leading()}</div>{/if}
    <div class="identity-text">
      <div class="name-line">
        {#if heading}
          <span class="name">{@render heading()}</span>
        {:else}
          <span class="name">{title}</span>
        {/if}
        {#if badges}{@render badges()}{/if}
      </div>
      {#each shownLines as line (line)}
        <div class="info-line">{line}</div>
      {/each}
    </div>
  </div>
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</div>

<style>
  .admin-row {
    display: flex;
    align-items: center;
    gap: 0.75rem 1rem;
    flex-wrap: wrap;
    padding: 0.7rem 1rem;
  }
  .admin-row:hover {
    background: var(--bg-secondary);
  }
  .identity {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    flex: 1 1 14rem;
    min-width: 0;
  }
  .leading {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-shrink: 0;
  }
  .identity-text {
    min-width: 0;
  }
  .name-line {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  .name {
    font-weight: 600;
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
  .name :global(a) {
    color: inherit;
    text-decoration: none;
  }
  .name :global(a:hover) {
    text-decoration: underline;
  }
  .info-line {
    font-size: 0.82rem;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin-left: auto;
  }
</style>
