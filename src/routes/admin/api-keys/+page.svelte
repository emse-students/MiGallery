<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { Book, Key, CirclePlus, Check, CircleAlert, Copy, Trash2, Pencil } from '@lucide/svelte';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import AdminRow from '#lib/components/AdminRow.svelte';
  import AdminTiles, { type AdminTile } from '#lib/components/AdminTiles.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import LoadingState from '#lib/components/LoadingState.svelte';
  import Modal from '#lib/components/Modal.svelte';
  import PersonRows from '#lib/components/PersonRows.svelte';
  import PersonTag from '#lib/components/PersonTag.svelte';
  import Spinner from '#lib/components/Spinner.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { listHref } from '#lib/admin/paging.ts';
  import { serverFailure } from '#lib/admin/server-failure.ts';

  const section = adminEntry('api-keys');
  const base = '/admin/api-keys';
  import { showConfirm } from '#lib/confirm.ts';
  import { toast } from '#lib/toast.ts';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { describeKey, type KeyFacts } from '#lib/api-key-describe.ts';
  import {
    KEY_PRESETS,
    expiryChoices,
    defaultExpiryDays,
    type KeyPreset,
  } from '#lib/api-key-presets.ts';

  type AlbumScope = 'open' | 'list' | 'preview' | 'avatars';
  type KeyRow = KeyFacts & {
    id: number;
    label: string | null;
    owner_name: string;
    unscoped: boolean;
  };

  let keys: KeyRow[] = $state([]);
  let loading = $state(true);
  let error: string | null = $state(null);
  const now = Date.now();

  const described = $derived(keys.map((k) => ({ key: k, d: describeKey(k, now, getLocale()) })));
  const toReview = $derived(described.filter((x) => x.d.review.length > 0));
  /** `?f=review` keeps the keys worth a look; anything else shows them all. */
  const onlyReview = $derived(page.url.searchParams.get('f') === 'review');
  const shown = $derived(onlyReview ? toReview : described);
  const tiles = $derived<AdminTile[]>([
    {
      key: 'all',
      label: m.apik_tile_all(),
      count: keys.length,
      href: listHref(base, page.url.searchParams, { f: null }),
      current: !onlyReview,
    },
    {
      key: 'review',
      label: m.apik_tile_review(),
      count: toReview.length,
      href: listHref(base, page.url.searchParams, { f: 'review' }),
      current: onlyReview,
      warn: toReview.length > 0,
    },
  ]);
  let createOpen = $state(false);
  let editOpen = $state(false);

  const splitIds = (raw: string) =>
    raw
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);

  /* --- guided creation --- */
  let preset = $state<KeyPreset | null>(null);
  let newLabel = $state('');
  let newUsedBy = $state('');
  let newNote = $state('');
  let newAlbumIds = $state('');
  let newDays = $state<string>('365');
  let creating = $state(false);
  /** The secret just made: the only moment it can be copied, the server keeps a hash. */
  let secret = $state<string | null>(null);
  let secretOpen = $state(false);

  function pick(p: KeyPreset) {
    preset = p;
    newDays = String(defaultExpiryDays(p));
  }

  const presetName: Record<KeyPreset['id'], () => string> = {
    avatars: () => m.apikc_preset_avatars(),
    preview: () => m.apikc_preset_preview(),
    open: () => m.apikc_preset_open(),
    list: () => m.apikc_preset_list(),
    everything: () => m.apikc_preset_everything(),
    admin: () => m.apikc_preset_admin(),
  };
  const presetHelp: Record<KeyPreset['id'], () => string> = {
    avatars: () => m.apikc_preset_avatars_d(),
    preview: () => m.apikc_preset_preview_d(),
    open: () => m.apikc_preset_open_d(),
    list: () => m.apikc_preset_list_d(),
    everything: () => m.apikc_preset_everything_d(),
    admin: () => m.apikc_preset_admin_d(),
  };

  async function loadKeys() {
    loading = true;
    error = null;
    try {
      const res = await fetch('/api/admin/api-keys');
      if (!res.ok) throw await serverFailure(res, 'api-keys');
      const data = (await res.json()) as { keys: KeyRow[] };
      keys = data.keys || [];
    } catch (e: unknown) {
      console.warn('[api-keys] load failed', e);
      error = (e as Error).message;
    } finally {
      loading = false;
    }
  }

  async function createKey() {
    console.debug('[api-keys] creating a key');
    if (!preset) return;
    if (!newLabel.trim()) {
      toast.error(m.apik_label_required());
      return;
    }
    creating = true;
    try {
      const res = await fetch('/api/admin/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: newLabel.trim(),
          scopes: preset.scopes,
          albumScope: preset.albumScope ?? undefined,
          albumIds: preset.needsAlbums ? splitIds(newAlbumIds) : undefined,
          // "jamais" is the explicit null; the server refuses it for an admin key.
          expiresInDays: newDays === '' ? null : Number(newDays),
          usedBy: newUsedBy,
          note: newNote,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || res.statusText);
      }
      const data = (await res.json()) as { id: number; rawKey: string };
      secret = data.rawKey;
      secretOpen = true;
      createOpen = false;
      preset = null;
      newLabel = '';
      newUsedBy = '';
      newNote = '';
      newAlbumIds = '';
      await loadKeys();
    } catch (e: unknown) {
      console.warn('[api-keys] create failed', e);
      toast.error(m.apik_create_error({ error: (e as Error).message }));
    } finally {
      creating = false;
    }
  }

  async function copySecret() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      toast.success(m.apikc_secret_copied());
    } catch (e: unknown) {
      console.warn('[api-keys] copy failed', e);
      toast.error(m.common_error_detail({ error: (e as Error).message }));
    }
  }

  /* --- editing one card: reach, expiry and the two notes --- */
  let editingId = $state<number | null>(null);
  let editScope = $state<'' | AlbumScope>('');
  let editAlbumIds = $state('');
  /** 'keep' leaves the date alone, 'none' is "sans date de fin", else a number of days. */
  let editExpiry = $state<string>('keep');
  let editUsedBy = $state('');
  let editNote = $state('');

  function startEdit(k: KeyRow) {
    editingId = k.id;
    editOpen = true;
    editScope = k.album_scope ?? '';
    editAlbumIds = k.album_ids.join(', ');
    editExpiry = 'keep';
    editUsedBy = k.used_by ?? '';
    editNote = k.note ?? '';
  }

  const isAdminKey = (k: KeyRow) =>
    (k.scopes ?? '')
      .split(',')
      .map((s) => s.trim())
      .includes('admin');

  async function saveEdit(k: KeyRow) {
    try {
      const body: Record<string, unknown> = { usedBy: editUsedBy, note: editNote };
      // An admin key keeps no album scope; the reach is sent only for a key that has one to change.
      if (!isAdminKey(k)) {
        body.albumScope = editScope || null;
        body.albumIds = editScope === 'list' ? splitIds(editAlbumIds) : [];
      }
      if (editExpiry === 'none') body.expiresInDays = null;
      else if (editExpiry !== 'keep') body.expiresInDays = Number(editExpiry);
      const res = await fetch(`/api/admin/api-keys/${k.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || res.statusText);
      }
      toast.success(m.apikc_saved());
      editingId = null;
      editOpen = false;
      await loadKeys();
    } catch (e: unknown) {
      console.warn('[api-keys] save failed', e);
      toast.error(m.common_error_detail({ error: (e as Error).message }));
    }
  }

  async function deleteKey(k: KeyRow) {
    console.debug('[api-keys] revoking', k.id);
    const ok = await showConfirm(
      m.apikc_delete_confirm({ label: k.label ?? `#${k.id}` }),
      m.apik_delete_title(),
      undefined,
      undefined,
      true
    );
    if (!ok) return;
    try {
      const res = await fetch(`/api/admin/api-keys/${k.id}`, { method: 'DELETE' });
      if (!res.ok) throw await serverFailure(res, 'api-keys');
      toast.success(m.apik_deleted());
      await loadKeys();
    } catch (e: unknown) {
      console.warn('[api-keys] delete failed', e);
      toast.error(m.common_error_detail({ error: (e as Error).message }));
    }
  }

  onMount(() => {
    loadKeys();
  });
</script>

{#snippet keyRow(k: KeyRow, d: ReturnType<typeof describeKey>)}
  <AdminRow
    title={k.label ?? `#${k.id}`}
    state={d.tone}
    testid="apik-card"
    lines={[
      d.purpose,
      [
        `${m.apikc_used_by()} : ${k.used_by ?? m.apikc_used_by_unknown()}`,
        k.note ?? m.apikc_note_empty(),
      ].join(' · '),
      [
        `${k.owner_name} - ${m.apikc_made_on({ date: new Date(k.created_at).toLocaleDateString(getLocale()) })}`,
        d.lastUse.text,
      ].join(' · '),
      ...d.review,
    ]}
  >
    {#snippet badges()}
      <PersonTag text={d.expiry.text} />
    {/snippet}
    {#snippet actions()}
      <button type="button" class="btn" data-testid="apik-rescope" onclick={() => startEdit(k)}>
        <Pencil size={16} />
        {m.apikc_edit()}
      </button>
      <button type="button" class="btn danger" onclick={() => deleteKey(k)}>
        <Trash2 size={16} />
        {m.apikc_delete()}
      </button>
    {/snippet}
  </AdminRow>
{/snippet}

<svelte:head>
  <title>{section.label()} - {m.adm_page_title()}</title>
</svelte:head>

<AdminPage title={section.label()} subtitle={section.summary()} icon={section.icon}>
  {#snippet actions()}
    <a href="/admin/documentation" class="btn">
      <Book size={16} />
      {adminEntry('documentation').label()}
    </a>
    <button type="button" class="btn primary" onclick={() => (createOpen = true)}>
      <CirclePlus size={16} />
      {m.apikc_new_title()}
    </button>
  {/snippet}

  <AdminTiles {tiles} label={m.apik_tiles_aria()} testid="apik-review" />

  {#if loading}
    <LoadingState />
  {:else if error}
    <EmptyState icon={CircleAlert} title={error} />
  {:else if shown.length === 0}
    <EmptyState icon={Key} title={keys.length === 0 ? m.apik_empty() : m.apikc_none_to_review()} />
  {:else}
    <PersonRows testid="apik-rows">
      {#each shown as x (x.key.id)}
        {@render keyRow(x.key, x.d)}
      {/each}
    </PersonRows>
  {/if}
</AdminPage>

<Modal
  bind:show={createOpen}
  title={m.apikc_new_title()}
  showActions={false}
  showCloseButton
  wide
  variant="page"
>
  <div class="dialog-body">
    <h4>{m.apikc_step_purpose()}</h4>
    <div class="preset-grid" role="radiogroup" aria-label={m.apikc_step_purpose()}>
      {#each KEY_PRESETS as p (p.id)}
        <button
          type="button"
          class="preset"
          class:selected={preset?.id === p.id}
          role="radio"
          aria-checked={preset?.id === p.id}
          data-testid="apik-preset-{p.id}"
          onclick={() => pick(p)}
        >
          <strong>{presetName[p.id]()}</strong>
          <span>{presetHelp[p.id]()}</span>
        </button>
      {/each}
    </div>
    {#if preset}
      <form
        class="create-form"
        onsubmit={(e) => {
          e.preventDefault();
          createKey();
        }}
      >
        <h4>{m.apikc_step_details()}</h4>
        {#if preset.risky}
          <p class="warn-text"><CircleAlert size={16} /> {m.apikc_risky_warning()}</p>
        {/if}
        <label for="key-label">{m.apikc_name()}</label>
        <input
          id="key-label"
          class="text-input"
          placeholder={m.apikc_name_ph()}
          bind:value={newLabel}
        />
        {#if preset.needsAlbums}
          <label for="key-albums">{m.apikc_albums()}</label>
          <input
            id="key-albums"
            class="text-input"
            placeholder={m.apik_albums_ph()}
            bind:value={newAlbumIds}
          />
        {/if}
        <label for="key-by">{m.apikc_used_by()}</label>
        <input
          id="key-by"
          class="text-input"
          placeholder={m.apikc_used_by_ph()}
          bind:value={newUsedBy}
        />
        <label for="key-note">{m.apikc_note()}</label>
        <input
          id="key-note"
          class="text-input"
          placeholder={m.apikc_note_ph()}
          bind:value={newNote}
        />
        <label for="key-days">{m.apikc_expiry()}</label>
        <select id="key-days" class="text-input" bind:value={newDays}>
          {#each expiryChoices(preset) as days (days)}
            <option value={days === null ? '' : String(days)}>
              {days === null
                ? m.apikc_expiry_never()
                : days === 365
                  ? m.apikc_expiry_year()
                  : m.apikc_expiry_days({ days })}
            </option>
          {/each}
        </select>
        {#if newDays === ''}
          <p class="warn-text"><CircleAlert size={16} /> {m.apikc_expiry_never_warning()}</p>
        {/if}
        <div class="form-actions">
          <button type="submit" class="btn primary" disabled={creating}>
            {#if creating}
              <Spinner size={18} /> {m.apik_creating()}
            {:else}
              <Check size={18} /> {m.apikc_create()}
            {/if}
          </button>
        </div>
      </form>
    {/if}
  </div>
</Modal>

<Modal
  bind:show={editOpen}
  title={m.apikc_rescope_title()}
  variant="page"
  showActions={false}
  showCloseButton
  onCancel={() => (editingId = null)}
>
  {#each keys.filter((x) => x.id === editingId) as k (k.id)}
    <div class="dialog-body">
      <form
        class="edit-form"
        onsubmit={(e) => {
          e.preventDefault();
          saveEdit(k);
        }}
      >
        <p class="warn-text" data-testid="apik-rescope-warning">
          <CircleAlert size={16} />
          {m.apikc_rescope_warning()}
        </p>
        {#if !isAdminKey(k)}
          <label for="edit-scope-{k.id}">{m.apikc_scope_label()}</label>
          <select id="edit-scope-{k.id}" class="text-input" bind:value={editScope}>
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
              aria-label={m.apikc_albums()}
              bind:value={editAlbumIds}
            />
          {/if}
        {/if}
        <label for="edit-expiry-{k.id}">{m.apikc_expiry()}</label>
        <select id="edit-expiry-{k.id}" class="text-input" bind:value={editExpiry}>
          <option value="keep">{m.apikc_expiry_keep()}</option>
          <option value="7">{m.apikc_expiry_days({ days: 7 })}</option>
          <option value="30">{m.apikc_expiry_days({ days: 30 })}</option>
          {#if !isAdminKey(k)}
            <option value="90">{m.apikc_expiry_days({ days: 90 })}</option>
            <option value="365">{m.apikc_expiry_year()}</option>
            <option value="none">{m.apikc_expiry_none()}</option>
          {/if}
        </select>
        {#if editExpiry === 'none'}
          <p class="warn-text"><CircleAlert size={16} /> {m.apikc_expiry_never_warning()}</p>
        {/if}
        <label for="edit-by-{k.id}">{m.apikc_used_by()}</label>
        <input
          id="edit-by-{k.id}"
          class="text-input"
          placeholder={m.apikc_used_by_ph()}
          bind:value={editUsedBy}
        />
        <label for="edit-note-{k.id}">{m.apikc_note()}</label>
        <input
          id="edit-note-{k.id}"
          class="text-input"
          placeholder={m.apikc_note_ph()}
          bind:value={editNote}
        />
        <div class="form-actions">
          <button type="submit" class="btn primary"><Check size={16} /> {m.apikc_save()}</button>
          <button
            type="button"
            class="btn"
            onclick={() => {
              editingId = null;
              editOpen = false;
            }}
          >
            {m.apikc_cancel()}
          </button>
        </div>
      </form>
    </div>
  {/each}
</Modal>

<Modal
  bind:show={secretOpen}
  title={m.apikc_secret_title()}
  showActions={false}
  onCancel={() => (secret = null)}
>
  <div class="dialog-body" data-testid="apik-secret">
    <p class="warn-text"><CircleAlert size={16} /> {m.apikc_secret_once()}</p>
    <div class="secret-row">
      <code class="secret">{secret}</code>
      <button type="button" class="btn primary" onclick={copySecret}>
        <Copy size={16} />
        {m.apikc_secret_copy()}
      </button>
    </div>
    <button
      type="button"
      class="btn"
      onclick={() => {
        secret = null;
        secretOpen = false;
      }}
    >
      {m.apikc_secret_done()}
    </button>
  </div>
</Modal>

<style>
  h4 {
    margin: 0 0 0.75rem;
    font-size: var(--text-sm, 0.95rem);
    color: var(--text-primary);
  }
  .dialog-body {
    min-width: min(32rem, 80vw);
  }
  .preset-grid {
    display: grid;
    gap: 0.75rem;
    grid-template-columns: repeat(auto-fill, minmax(min(15rem, 100%), 1fr));
    margin-bottom: 1.5rem;
  }
  .preset {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    text-align: left;
    /* A button inherits nowrap from the base style: the help text must wrap INSIDE its card. */
    white-space: normal;
    min-width: 0;
    padding: 0.9rem 1rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    cursor: pointer;
  }
  .preset strong,
  .preset span {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .preset span {
    font-size: 0.85rem;
    color: var(--text-secondary);
  }
  .preset.selected {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
  }
  .create-form,
  .edit-form {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .create-form label,
  .edit-form label {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--text-secondary);
    margin-top: 0.5rem;
  }
  .text-input {
    padding: 0.75rem 1rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    font-size: 0.95rem;
    color: var(--text-primary);
  }
  .text-input:focus {
    outline: none;
    border-color: var(--accent);
    background: var(--bg-tertiary);
  }
  .form-actions {
    display: flex;
    gap: 0.75rem;
    margin-top: 1rem;
  }
  .warn-text {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
    margin: 0.5rem 0;
    font-size: 0.9rem;
    color: var(--warning, var(--text-primary));
  }
  .secret-row {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    flex-wrap: wrap;
    margin: 0.75rem 0 1rem;
  }
  .secret {
    flex: 1;
    min-width: 12rem;
    padding: 0.75rem 1rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    overflow-wrap: anywhere;
    user-select: all;
  }
</style>
