<script lang="ts">
  import { onMount } from 'svelte';
  import { Copy, RefreshCw, Link2Off } from '@lucide/svelte';
  import Spinner from './Spinner.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { toast } from '#lib/toast.ts';
  import { showConfirm } from '#lib/confirm.ts';
  import { shareLinkUrl } from '#lib/share-link.ts';

  interface Props {
    /** The album whose link this panel manages. */
    albumId: string;
  }

  let { albumId }: Props = $props();

  type Link = { id: number; createdAt: number; expiresAt: number | null };

  let links = $state<Link[]>([]);
  let legacy = $state(false);
  let loading = $state(true);
  let busy = $state(false);
  let expiryDays = $state<string>('');
  /** The link just made: the only moment it can be copied, the server keeps a hash. */
  let fresh = $state<string | null>(null);

  async function load() {
    loading = true;
    try {
      const res = await fetch(`/api/albums/${albumId}/share-link`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { links: Link[]; legacy: boolean };
      links = data.links;
      legacy = data.legacy;
    } catch (e: unknown) {
      console.warn('[share-link] load failed', e);
      toast.error(m.sl_error({ error: (e as Error).message }));
    } finally {
      loading = false;
    }
  }

  async function mint(rotate: boolean) {
    busy = true;
    try {
      const res = await fetch(`/api/albums/${albumId}/share-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rotate, expiresInDays: expiryDays ? Number(expiryDays) : null }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const made = (await res.json()) as { link: { token: string } };
      fresh = shareLinkUrl(location.origin, albumId, made.link.token);
      await load();
    } catch (e: unknown) {
      console.warn('[share-link] mint failed', e);
      toast.error(m.sl_error({ error: (e as Error).message }));
    } finally {
      busy = false;
    }
  }

  async function revoke() {
    if (!(await showConfirm(m.sl_revoke_confirm(), m.sl_revoke()))) return;
    busy = true;
    try {
      const res = await fetch(`/api/albums/${albumId}/share-link`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fresh = null;
      await load();
    } catch (e: unknown) {
      console.warn('[share-link] revoke failed', e);
      toast.error(m.sl_error({ error: (e as Error).message }));
    } finally {
      busy = false;
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(m.sl_copied());
    } catch (e: unknown) {
      console.warn('[share-link] copy failed', e);
      toast.error(m.sl_error({ error: (e as Error).message }));
    }
  }

  const expiryLabel = (link: Link) =>
    link.expiresAt
      ? m.sl_expires({ date: new Date(link.expiresAt).toLocaleDateString(getLocale()) })
      : m.sl_no_expiry();

  onMount(load);
</script>

<div class="share-link-panel">
  <h4>{m.sl_title()}</h4>
  {#if loading}
    <Spinner size={16} />
  {:else}
    {#if legacy}
      <p class="hint warn">{m.sl_legacy()}</p>
    {/if}
    {#if links.length === 0 && !legacy}
      <p class="hint">{m.sl_none()}</p>
    {/if}
    {#each links as link (link.id)}
      <div class="row">
        <span>{expiryLabel(link)}</span>
      </div>
    {/each}
    {#if fresh}
      <p class="hint warn">{m.sl_shown_once()}</p>
      <div class="row">
        <code class="fresh">{fresh}</code>
        <button type="button" class="small" onclick={() => copy(fresh!)} disabled={busy}>
          <Copy size={14} />
          {m.sl_copy()}
        </button>
      </div>
    {/if}
    <div class="row">
      <label for="share-expiry">{m.sl_expiry_label()}</label>
      <select id="share-expiry" bind:value={expiryDays} disabled={busy}>
        <option value="">{m.sl_expiry_never()}</option>
        <option value="7">{m.sl_expiry_days({ days: 7 })}</option>
        <option value="30">{m.sl_expiry_days({ days: 30 })}</option>
        <option value="90">{m.sl_expiry_days({ days: 90 })}</option>
      </select>
    </div>
    <div class="row">
      <button type="button" class="small" onclick={() => mint(true)} disabled={busy}>
        <RefreshCw size={14} />
        {m.sl_rotate()}
      </button>
      <button type="button" class="small danger" onclick={revoke} disabled={busy}>
        <Link2Off size={14} />
        {m.sl_revoke()}
      </button>
    </div>
  {/if}
</div>

<style>
  .share-link-panel {
    border: 1px solid var(--border);
    background: color-mix(in oklab, var(--bg-tertiary) 90%, transparent);
    border-radius: var(--radius-md);
    padding: 0.9rem;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  h4 {
    margin: 0;
    font-size: 1rem;
  }
  .hint {
    margin: 0;
    font-size: 0.82rem;
    color: var(--text-secondary);
  }
  .hint.warn {
    color: var(--warning, var(--text-primary));
  }
  .row {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
    justify-content: space-between;
  }
  .fresh {
    overflow-wrap: anywhere;
    font-size: 0.78rem;
  }
  .small {
    display: inline-flex;
    gap: 0.35rem;
    align-items: center;
    padding: 0.35rem 0.7rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  .small.danger {
    color: var(--danger, inherit);
  }
</style>
