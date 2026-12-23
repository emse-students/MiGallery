<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { IconComponent } from '#lib/icons.ts';
  import InfoTip from './InfoTip.svelte';

  interface Props {
    title: string;
    subtitle?: string | null;
    /** Lucide icon component shown in the header badge. */
    icon?: IconComponent;
    /** Right-aligned header actions (buttons, links). */
    actions?: Snippet;
    children: Snippet;
    /** Max content width (CSS length). */
    maxWidth?: string;
  }

  let { title, subtitle = null, icon, actions, children, maxWidth = '1100px' }: Props = $props();
  const Icon = $derived(icon);
</script>

<div class="admin-page" style="--admin-max: {maxWidth}">
  <header class="admin-page-header">
    {#if Icon}
      <div class="admin-page-icon"><Icon size={26} /></div>
    {/if}
    <div class="admin-page-heading">
      <div class="admin-page-title">
        <h1>{title}</h1>
        <!-- The subtitle explains the page: information text lives behind an (i) pill. -->
        {#if subtitle}<InfoTip text={subtitle} />{/if}
      </div>
    </div>
    {#if actions}
      <div class="admin-page-actions">{@render actions()}</div>
    {/if}
  </header>

  {@render children()}
</div>

<style>
  .admin-page {
    width: 100%;
    max-width: var(--admin-max);
    margin: 0 auto;
    padding: 1.5rem 1rem;
  }

  @media (min-width: 640px) {
    .admin-page {
      padding: 2.5rem 1.5rem;
    }
  }

  .admin-page-header {
    display: flex;
    align-items: center;
    gap: 1.25rem;
    margin-bottom: 2rem;
    flex-wrap: wrap;
  }

  .admin-page-icon {
    width: 52px;
    height: 52px;
    flex-shrink: 0;
    background: var(--accent);
    color: #fff;
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  /* A real basis, not 0: the title keeps a readable line and the actions wrap below it on a
     phone, instead of squeezing the title into a one-word column beside a button. */
  .admin-page-heading {
    flex: 1 1 12rem;
    min-width: 0;
  }

  /* Scoped: wins over the global bare h1 in shared-admin.css. */
  .admin-page-heading h1 {
    font-size: clamp(1.4rem, 4vw, 1.8rem);
    font-weight: 700;
    margin: 0;
    color: var(--text-primary);
    letter-spacing: -0.02em;
    line-height: 1.2;
  }

  .admin-page-title {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .admin-page-actions {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-left: auto;
  }
</style>
