<!--
  PersonTag.svelte - a small neutral tag after a person's name in a row ("you", the start of an id that
  tells two namesakes apart). One look for every admin list.
-->
<script lang="ts">
  interface Props {
    text: string;
    title?: string;
  }

  let { text, title }: Props = $props();
</script>

<span class="tag" {title}>{text}</span>

<style>
  .tag {
    padding: 0.1rem 0.5rem;
    border-radius: 999px;
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    font-size: 0.72rem;
    font-weight: 500;
    white-space: nowrap;
  }
</style>
