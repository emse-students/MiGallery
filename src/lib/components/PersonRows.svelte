<!--
  PersonRows.svelte - the bordered list that holds the `PersonRow`s of an admin section: one card,
  rows separated by a hairline, the last one without it. The ONE container of the row model.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    children: Snippet;
    testid?: string;
  }

  let { children, testid }: Props = $props();
</script>

<div class="person-rows" data-testid={testid}>
  {@render children()}
</div>

<style>
  .person-rows {
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-md);
    background: var(--surface);
    overflow: hidden;
  }
  .person-rows > :global(.person-row) {
    border-bottom: 1px solid var(--border);
  }
  .person-rows > :global(.person-row:last-child) {
    border-bottom: none;
  }
</style>
