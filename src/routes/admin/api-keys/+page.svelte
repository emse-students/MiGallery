<script lang="ts">
  import { onMount } from 'svelte';
  import {
    Key,
    Book,
    CirclePlus,
    Check,
    Info,
    CircleAlert,
    RefreshCw,
    Trash2,
  } from '@lucide/svelte';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import LoadingState from '#lib/components/LoadingState.svelte';
  import Spinner from '#lib/components/Spinner.svelte';
  import { showConfirm } from '#lib/confirm.ts';
  import { toast } from '#lib/toast.ts';
  import { m } from '#lib/paraglide/messages.js';

  type AlbumScope = 'open' | 'list' | 'preview' | 'avatars';
  type KeyRow = {
    id: number;
    label?: string;
    scopes?: string | null;
    created_at: number;
    owner_id: string | null;
    owner_name: string;
    expires_at: number | null;
    album_scope: AlbumScope | null;
    album_ids: string[];
    unscoped: boolean;
  };

  let keys: KeyRow[] = $state([]);
  let loading = $state(true);
  let error: string | null = $state(null);

  let newLabel = $state('');
  let newScopes = $state('');
  let newAlbumScope = $state<'' | AlbumScope>('');
  let newAlbumIds = $state('');
  let newDays = $state('');
  let creating = $state(false);

  /** The key being rescoped, and the reach and expiry typed for it. */
  let editingId = $state<number | null>(null);
  let editScope = $state<'' | AlbumScope>('');
  let editAlbumIds = $state('');
  let editDays = $state('');
  /** The explicit "sans date de fin" choice: without it, an empty field keeps the expiry. */
  let editNoExpiry = $state(false);

  const splitIds = (raw: string) =>
    raw
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);

  function reachLabel(k: KeyRow): string {
    if (k.album_scope === 'open') return m.apik_scope_open();
    if (k.album_scope === 'preview') return m.apik_scope_preview();
    if (k.album_scope === 'avatars') return m.apik_scope_avatars();
    if (k.album_scope === 'list') return m.apik_scope_albums_count({ count: k.album_ids.length });
    return k.owner_id ? m.apik_unscoped_owned() : m.apik_unscoped();
  }

  function startEdit(k: KeyRow) {
    editingId = k.id;
    editScope = k.album_scope ?? '';
    editAlbumIds = k.album_ids.join(', ');
    editDays = '';
    editNoExpiry = false;
  }

  async function saveEdit(id: number) {
    try {
      const res = await fetch(`/api/admin/api-keys/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          albumScope: editScope || null,
          albumIds: editScope === 'list' ? splitIds(editAlbumIds) : [],
          // absent keeps the stored expiry, null is "sans date de fin"
          ...(editNoExpiry
            ? { expiresInDays: null }
            : editDays
              ? { expiresInDays: Number(editDays) }
              : {}),
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || res.statusText);
      }
      toast.success(m.apik_rescope_done());
      editingId = null;
      await loadKeys();
    } catch (e: unknown) {
      toast.error(m.common_error_detail({ error: (e as Error).message }));
    }
  }

  async function loadKeys() {
    loading = true;
    error = null;
    try {
      const res = await fetch('/api/admin/api-keys');
      if (!res.ok) throw new Error(await res.text().catch(() => res.statusText));
      const data = (await res.json()) as { keys: KeyRow[] };
      keys = data.keys || [];
    } catch (e: unknown) {
      error = (e as Error).message;
    } finally {
      loading = false;
    }
  }

  async function createKey() {
    if (!newLabel) {
      toast.error(m.apik_label_required());
      return;
    }
    creating = true;
    try {
      const body = {
        label: newLabel || undefined,
        scopes: newScopes ? newScopes.split(',').map((s) => s.trim()) : undefined,
        albumScope: newAlbumScope || undefined,
        albumIds: newAlbumScope === 'list' ? splitIds(newAlbumIds) : undefined,
        expiresInDays: newDays ? Number(newDays) : undefined,
      };
      const res = await fetch('/api/admin/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || res.statusText);
      }
      const data = (await res.json()) as { id: number; rawKey: string };

      await showConfirm(
        m.apik_created_body({ id: data.id, key: data.rawKey }),
        m.apik_created_title()
      );

      newLabel = '';
      newScopes = '';
      newAlbumScope = '';
      newAlbumIds = '';
      newDays = '';
      await loadKeys();
    } catch (e: unknown) {
      toast.error(m.apik_create_error({ error: (e as Error).message }));
    } finally {
      creating = false;
    }
  }

  async function deleteKey(id: number) {
    const ok = await showConfirm(m.apik_delete_confirm(), m.apik_delete_title());
    if (!ok) return;
    try {
      const res = await fetch(`/api/admin/api-keys/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await res.text().catch(() => res.statusText));
      toast.success(m.apik_deleted());
      await loadKeys();
    } catch (e: unknown) {
      toast.error(m.common_error_detail({ error: (e as Error).message }));
    }
  }

  onMount(() => {
    loadKeys();
  });
</script>

<svelte:head>
  <title>{m.apik_page_title()}</title>
</svelte:head>

<AdminPage title={m.apik_title()} subtitle={m.apik_subtitle()} icon={Key} maxWidth="1000px">
  {#snippet actions()}
    <a href="/admin" class="btn">
      <Book size={16} />
      {m.adm_nav_docs()}
    </a>
  {/snippet}

  <!-- Create section -->
  <section class="surface create-section">
    <div class="card-header">
      <h3><CirclePlus size={20} /> {m.apik_new_key()}</h3>
    </div>
    <div class="card-body">
      <div class="form-row">
        <div class="input-group">
          <label for="key-label">{m.apik_label()}</label>
          <input
            id="key-label"
            class="text-input"
            placeholder={m.apik_label_ph()}
            bind:value={newLabel}
          />
        </div>
        <div class="input-group flex-1">
          <label for="key-scopes">{m.apik_scopes()}</label>
          <input
            id="key-scopes"
            class="text-input"
            placeholder={m.apik_scopes_ph()}
            bind:value={newScopes}
          />
        </div>
        <div class="input-group">
          <label for="key-album-scope">{m.apik_scope_label()}</label>
          <select id="key-album-scope" class="text-input" bind:value={newAlbumScope}>
            <option value="">{m.apik_scope_all()}</option>
            <option value="open">{m.apik_scope_open()}</option>
            <option value="list">{m.apik_scope_list()}</option>
            <option value="preview">{m.apik_scope_preview()}</option>
            <option value="avatars">{m.apik_scope_avatars()}</option>
          </select>
        </div>
        {#if newAlbumScope === 'list'}
          <div class="input-group flex-1">
            <label for="key-albums">{m.apik_scope_list()}</label>
            <input
              id="key-albums"
              class="text-input"
              placeholder={m.apik_albums_ph()}
              bind:value={newAlbumIds}
            />
          </div>
        {/if}
        <div class="input-group">
          <label for="key-days">{m.apik_expires_days()}</label>
          <input id="key-days" class="text-input" type="number" min="1" bind:value={newDays} />
        </div>
        <div class="input-group button-group">
          <button
            type="button"
            class="btn primary"
            onclick={createKey}
            disabled={creating || !newLabel}
          >
            {#if creating}
              <Spinner size={18} /> {m.apik_creating()}
            {:else}
              <Check size={18} /> {m.apik_create()}
            {/if}
          </button>
        </div>
      </div>
      <p class="hint-text">
        <Info size={14} />
        {m.apik_hint()}
      </p>
    </div>
  </section>

  {#if error}
    <div class="surface flex items-center gap-2 border-l-4 border-red-500 p-4 text-red-500">
      <CircleAlert size={20} />
      {error}
    </div>
  {/if}

  <!-- Keys list -->
  <section class="surface list-section">
    <div class="card-header">
      <h3>{m.apik_existing({ count: keys.length })}</h3>
      <button
        type="button"
        class="btn-refresh"
        onclick={loadKeys}
        disabled={loading}
        title={m.common_refresh()}
        class:animate-spin={loading}
      >
        <RefreshCw size={18} />
      </button>
    </div>

    {#if loading && keys.length === 0}
      <LoadingState label={m.common_loading()} />
    {:else if keys.length > 0}
      <div class="table-container">
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>{m.apik_th_actions()}</th>
              <th>{m.apik_label()}</th>
              <th>Scopes</th>
              <th>{m.apik_th_reach()}</th>
              <th>{m.apik_th_owner()}</th>
              <th>{m.apik_th_expires()}</th>
              <th>{m.apik_th_created()}</th>
            </tr>
          </thead>
          <tbody>
            {#each keys as k (k.id)}
              <tr>
                <td class="id-cell">#{k.id}</td>
                <td class="actions-cell">
                  {#if editingId !== k.id}
                    <button
                      type="button"
                      class="btn-icon rescope"
                      data-testid="apik-rescope"
                      onclick={() => startEdit(k)}
                    >
                      {m.apik_rescope()}
                    </button>
                  {/if}
                  <button
                    type="button"
                    class="btn-icon danger"
                    onclick={() => deleteKey(k.id)}
                    title={m.apik_revoke()}
                  >
                    <Trash2 size={18} />
                  </button>
                </td>
                <td class="text-main font-medium">{k.label || '-'}</td>
                <td>
                  {#if k.scopes}
                    <div class="scopes-list">
                      {#each k.scopes.split(',') as scope (scope)}
                        <span class="badge scope">{scope.trim()}</span>
                      {/each}
                    </div>
                  {:else}
                    <span class="badge all">{m.apik_all_scopes()}</span>
                  {/if}
                </td>
                <td class="reach-cell text-sm">
                  {#if editingId === k.id}
                    <select class="text-input" bind:value={editScope}>
                      <option value="">{m.apik_scope_all()}</option>
                      <option value="open">{m.apik_scope_open()}</option>
                      <option value="list">{m.apik_scope_list()}</option>
                      <option value="preview">{m.apik_scope_preview()}</option>
                      <option value="avatars">{m.apik_scope_avatars()}</option>
                    </select>
                    {#if editScope === 'list'}
                      <input
                        class="text-input"
                        placeholder={m.apik_albums_ph()}
                        bind:value={editAlbumIds}
                      />
                    {/if}
                    <input
                      class="text-input"
                      type="number"
                      min="1"
                      placeholder={m.apik_expires_days()}
                      bind:value={editDays}
                      disabled={editNoExpiry}
                    />
                    <label class="text-sm">
                      <input type="checkbox" bind:checked={editNoExpiry} />
                      {m.apik_no_end()}
                    </label>
                    <button type="button" class="btn primary" onclick={() => saveEdit(k.id)}>
                      <Check size={16} />
                    </button>
                  {:else}
                    <span class="badge" class:all={k.unscoped}>{reachLabel(k)}</span>
                  {/if}
                </td>
                <td class="text-muted text-sm">{k.owner_name}</td>
                <td class="text-muted text-sm">
                  {k.expires_at ? new Date(k.expires_at).toLocaleDateString() : m.apik_never()}
                </td>
                <td class="text-muted text-sm">{new Date(k.created_at).toLocaleString()}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else if !loading}
      <EmptyState icon={Key} title={m.apik_empty()} />
    {/if}
  </section>
</AdminPage>

<style>
  /* Uses the global theme tokens directly (no per-page mirror variables). */

  /* --- CARDS --- */
  .surface {
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-lg);
    overflow: hidden;
    margin-bottom: 2rem;
  }

  .card-header {
    padding: 1.25rem 1.5rem;
    border-bottom: 1px solid var(--border);
    display: flex;
    justify-content: space-between;
    align-items: center;
    background: rgba(255, 255, 255, 0.02);
  }
  .card-header h3 {
    margin: 0;
    font-size: 1.1rem;
    font-weight: 700;
    display: flex;
    align-items: center;
    gap: 0.75rem;
    color: var(--text-primary);
  }
  .card-body {
    padding: 1.5rem;
  }

  /* --- FORM --- */
  .form-row {
    display: flex;
    gap: 1rem;
    align-items: flex-end;
    flex-wrap: wrap;
  }
  .input-group {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .input-group label {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--text-secondary);
    margin-left: 2px;
  }
  .input-group.flex-1 {
    flex: 1;
    min-width: 200px;
  }

  .text-input {
    padding: 0.75rem 1rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    font-size: 0.95rem;
    color: var(--text-primary);
    transition: all 0.2s;
  }
  .text-input:focus {
    outline: none;
    border-color: var(--accent);
    background: var(--bg-tertiary);
  }

  .button-group {
    padding-bottom: 1px;
  }

  .hint-text {
    margin-top: 1rem;
    font-size: 0.85rem;
    color: var(--text-secondary);
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  /* --- TABLE --- */
  .table-container {
    overflow-x: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    min-width: 700px;
  }

  th {
    text-align: left;
    padding: 0.75rem 1rem;
    font-size: 0.8rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-secondary);
    border-bottom: 1px solid var(--border);
    background: rgba(0, 0, 0, 0.02);
  }

  td {
    padding: 0.75rem 1rem;
    border-bottom: 1px solid var(--border);
    font-size: 0.95rem;
    vertical-align: middle;
    color: var(--text-primary);
  }

  tr:last-child td {
    border-bottom: none;
  }
  tr:hover td {
    background: var(--bg-tertiary);
  }

  .id-cell {
    font-family: monospace;
    color: var(--text-secondary);
    font-size: 0.85rem;
  }
  .actions-cell {
    white-space: nowrap;
  }
  .actions-cell > * + * {
    margin-left: 0.5rem;
  }
  .reach-cell {
    min-width: 12rem;
  }
  .reach-cell .text-input {
    display: block;
    width: 100%;
    margin-bottom: 0.5rem;
  }
  .text-muted {
    color: var(--text-secondary);
  }
  .text-main {
    color: var(--text-primary);
  }
  .text-sm {
    font-size: 0.85rem;
  }
  .font-medium {
    font-weight: 500;
  }

  .scopes-list {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .badge {
    display: inline-block;
    padding: 0.2rem 0.6rem;
    border-radius: 6px;
    font-size: 0.75rem;
    font-weight: 700;
    font-family: monospace;
    /* A long reach ("no restriction, no preview...") wraps instead of being cut. */
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .badge.scope {
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    color: var(--accent);
    border: 1px solid color-mix(in srgb, var(--accent) 20%, transparent);
  }
  .badge.all {
    background: color-mix(in srgb, var(--success) 15%, transparent);
    color: var(--success);
    border: 1px solid color-mix(in srgb, var(--success) 20%, transparent);
  }

  .btn-refresh {
    background: transparent;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
    padding: 0.5rem;
    border-radius: var(--radius-xs);
    transition: all 0.2s;
  }
  .btn-refresh:hover {
    background: var(--bg-tertiary);
    color: var(--accent);
  }
  .animate-spin {
    animation: spin 1s linear infinite;
  }
  @keyframes spin {
    100% {
      transform: rotate(360deg);
    }
  }

  .btn-icon.danger {
    background: color-mix(in srgb, var(--error) 10%, transparent);
    color: var(--error);
    width: 36px;
    height: 36px;
    padding: 0;
    border-radius: var(--radius-sm);
    border: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: all 0.2s;
  }
  .btn-icon.danger:hover {
    background: var(--error);
    color: white;
  }

  @media (max-width: 640px) {
    .form-row {
      flex-direction: column;
      align-items: stretch;
    }
    .button-group {
      align-self: stretch;
    }
  }
</style>
