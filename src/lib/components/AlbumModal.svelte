<script lang="ts">
  import { onMount } from 'svelte';
  import { CircleAlert } from '@lucide/svelte';
  import Spinner from './Spinner.svelte';
  import Modal from './Modal.svelte';
  import ShareLinkPanel from './ShareLinkPanel.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import PersonPicker from './PersonPicker.svelte';
  import type { PersonOption } from '#lib/person-search.ts';
  import PromoSelector from './PromoSelector.svelte';
  import { CAMPUSES, campusErrorMessage, campusName, type Campus } from '#lib/campus.ts';
  import { ownerDelta, toggleOwner, type OwnerChoice } from '#lib/album-owner-field.ts';
  import AssociationPicker from '#lib/components/AssociationPicker.svelte';

  /** Edits ONE existing album; creating one is the wizard (`AlbumWizard.svelte`). */
  interface Props {
    albumId: string;
    onClose: () => void;
    onSuccess?: () => void;
  }

  let { albumId, onClose, onSuccess }: Props = $props();

  const safeAlbumId = $derived(String(albumId));

  let show = $state(true);
  let albumName = $state('');
  let albumDate = $state('');
  let albumLocation = $state('');
  let albumVisibility = $state<'private' | 'authenticated' | 'unlisted'>('private');
  /** The visibility the album has been SAVED with: the share link exists only once it is unlisted. */
  let savedVisibility = $state<string | null>(null);
  let albumVisible = $state(true);

  let availableUsers = $state<PersonOption[]>([]);
  let availableFormations = $state<string[]>([]);

  let selectedUserIds = $state<string[]>([]);
  let selectedFormations = $state<string[]>([]);
  let selectedPromos = $state<number[]>([]);
  /** The campuses the album is OPENED to (a real access rule). */
  let selectedCampusAccess = $state<Campus[]>([]);
  /** The editor may add a campus opening: it holds `publish_outside` on this album. */
  let mayOpenToCampus = $state(false);
  /** Co-ownership: every association, the owners as loaded, and the owners as ticked. */
  let allAssociations = $state<OwnerChoice[]>([]);
  let loadedOwnerIds = $state<string[]>([]);
  let ownerIds = $state<string[]>([]);

  function toggleCampus(list: Campus[], campus: Campus): Campus[] {
    const next = list.includes(campus) ? list.filter((c) => c !== campus) : [...list, campus];
    return CAMPUSES.filter((c) => next.includes(c));
  }

  let loading = $state(false);
  let loadingData = $state(false);
  let loadingOptions = $state(false);
  let error = $state<string | null>(null);

  function extractPromoYearsFromLegacyTags(tags: string[]): number[] {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const out = new Set<number>();
    for (const rawTag of tags) {
      const match = String(rawTag)
        .trim()
        .match(/^promo\s+(\d{4})$/i);
      if (match) {
        out.add(Number.parseInt(match[1], 10));
      }
    }
    return [...out].sort((a, b) => a - b);
  }

  function addFormation(formation: string) {
    if (!selectedFormations.includes(formation)) {
      selectedFormations = [...selectedFormations, formation];
    }
  }

  function removeFormation(formation: string) {
    selectedFormations = selectedFormations.filter((f) => f !== formation);
  }

  async function loadSharingOptions() {
    loadingOptions = true;
    try {
      const res = await fetch('/api/albums/permissions/options');
      if (!res.ok) {
        const err = await res.text().catch(() => res.statusText);
        throw new Error(err || 'Error loading sharing options');
      }

      const data = (await res.json()) as {
        success?: boolean;
        users?: PersonOption[];
        formations?: string[];
        promos?: number[];
      };
      availableUsers = data.users || [];
      availableFormations = data.formations || [];
    } catch (e: unknown) {
      error = (e as Error).message;
    } finally {
      loadingOptions = false;
    }
  }

  async function loadAlbumData() {
    if (!safeAlbumId) return;
    loadingData = true;
    error = null;

    try {
      const res = await fetch(`/api/albums/${safeAlbumId}/info`);

      if (!res.ok) {
        const errorData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errorData.error || 'Error loading album');
      }

      const result = (await res.json()) as {
        success?: boolean;
        album?: {
          id: string;
          name: string;
          date?: string;
          location?: string;
          visibility?: string;
          visible?: number;
        };
        tags?: string[];
        users?: string[];
        formations?: string[];
        promos?: number[];
        campusAccess?: Campus[];
        mayOpenToCampus?: boolean;
        owners?: OwnerChoice[];
        associations?: OwnerChoice[];
      };

      if (!result.success || !result.album) {
        throw new Error(m.am_not_found());
      }

      const album = result.album;
      albumName = album.name || '';
      albumDate = album.date || '';
      albumLocation = album.location || '';
      albumVisibility = (album.visibility as 'private' | 'authenticated' | 'unlisted') || 'private';
      savedVisibility = albumVisibility;
      albumVisible = album.visible === 1;
      selectedUserIds = result.users || [];
      selectedFormations = result.formations || [];
      selectedPromos = result.promos || extractPromoYearsFromLegacyTags(result.tags || []);
      allAssociations = result.associations || [];
      loadedOwnerIds = (result.owners || []).map((o) => o.id);
      ownerIds = [...loadedOwnerIds];
      selectedCampusAccess = result.campusAccess || [];
      mayOpenToCampus = result.mayOpenToCampus === true;
    } catch (e: unknown) {
      error = (e as Error).message;
    } finally {
      loadingData = false;
    }
  }

  /** The sentence of an owner refusal, by its CODE (never by a text). */
  function ownerErrorMessage(code: string | undefined): string | null {
    switch (code) {
      case 'owner_last':
        return m.owners_err_last();
      case 'owner_unknown':
      case 'owner_invalid':
        return m.owners_err_unknown();
      default:
        return null;
    }
  }

  async function handleSubmit() {
    // Guard against double-fire: Modal onConfirm + form onsubmit (Enter) can both call this.
    if (loading) return;
    if (!albumName.trim()) {
      error = "Le nom de l'album est requis";
      return;
    }

    loading = true;
    error = null;

    const payload = {
      date: albumDate || null,
      location: albumLocation.trim() || null,
      visibility: albumVisibility,
      visible: albumVisible,
      formations: selectedFormations,
      promos: selectedPromos,
      allowedUsers: selectedUserIds,
      campusAccess: selectedCampusAccess,
      // A delta against the owners loaded: an owner another editor removed meanwhile stays removed.
      ...ownerDelta(loadedOwnerIds, ownerIds),
    };

    try {
      const res = await fetch(`/api/albums/${safeAlbumId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: albumName.trim(),
          ...payload,
        }),
      });

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(
          campusErrorMessage(errData) || ownerErrorMessage(errData.error) || m.am_update_error()
        );
      }

      if (onSuccess) await onSuccess();
      onClose();
    } catch (e: unknown) {
      error = (e as Error).message;
    } finally {
      loading = false;
    }
  }

  onMount(async () => {
    await loadSharingOptions();
    await loadAlbumData();
  });
</script>

<Modal
  bind:show
  title={m.am_edit_title()}
  icon="edit"
  confirmText={m.common_save()}
  confirmDisabled={loading || loadingData || loadingOptions}
  showCloseButton={true}
  onConfirm={handleSubmit}
  onCancel={onClose}
>
  {#if error}
    <div class="error-message">
      <CircleAlert size={20} />
      <p>{error}</p>
    </div>
  {/if}

  {#if loadingData || loadingOptions}
    <div class="loading-state">
      <Spinner size={40} />
      <p>{m.am_loading()}</p>
    </div>
  {:else}
    <form
      onsubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
    >
      <div class="form-group">
        <label for="albumName">{m.am_name_label()}</label>
        <input
          id="albumName"
          type="text"
          bind:value={albumName}
          placeholder={m.am_name_placeholder()}
          required
          disabled={loading}
        />
      </div>

      <div class="meta-grid">
        <div class="form-group">
          <label for="albumDate">{m.am_date_label()}</label>
          <input id="albumDate" type="date" bind:value={albumDate} disabled={loading} />
        </div>

        <div class="form-group">
          <label for="albumLocation">{m.am_location_label()}</label>
          <input
            id="albumLocation"
            type="text"
            bind:value={albumLocation}
            placeholder={m.am_location_placeholder()}
            disabled={loading}
          />
        </div>
      </div>

      <div class="form-group">
        <label for="albumVisibility">{m.am_visibility_label()}</label>
        <select id="albumVisibility" bind:value={albumVisibility} disabled={loading}>
          <option value="private">{m.am_vis_private()}</option>
          <option value="authenticated">{m.am_vis_authenticated()}</option>
          <option value="unlisted">{m.am_vis_unlisted()}</option>
        </select>
      </div>

      {#if allAssociations.length > 1}
        <div class="share-section">
          <div class="share-title">{m.owners_title()}</div>
          <p class="share-hint">{m.owners_editor_hint()}</p>
          <AssociationPicker
            choices={allAssociations}
            selected={ownerIds}
            disabled={loading}
            onToggle={(id) => (ownerIds = toggleOwner(ownerIds, id))}
          />
        </div>
      {/if}

      <div class="form-group-checkbox">
        <label>
          <input type="checkbox" bind:checked={albumVisible} disabled={loading} />
          <span>{m.am_visible_toggle()}</span>
        </label>
      </div>

      {#if albumVisibility === 'unlisted'}
        {#if savedVisibility === 'unlisted'}
          <ShareLinkPanel albumId={safeAlbumId} />
        {:else}
          <p class="share-hint">{m.sl_save_first()}</p>
        {/if}
      {/if}

      {#if albumVisibility === 'private'}
        <div class="share-panel">
          <h4>{m.am_share_title()}</h4>
          <p class="share-hint">
            {m.am_share_desc()}
          </p>

          <div class="share-section">
            <div class="share-title">{m.am_formations()}</div>
            <div class="choice-row">
              {#each availableFormations as formation (formation)}
                <button
                  type="button"
                  class="chip {selectedFormations.includes(formation) ? 'active' : ''}"
                  onclick={() =>
                    selectedFormations.includes(formation)
                      ? removeFormation(formation)
                      : addFormation(formation)}
                >
                  {formation}
                </button>
              {/each}
            </div>
          </div>

          <div class="share-section">
            <PromoSelector
              promos={selectedPromos}
              onChange={(next) => (selectedPromos = next)}
              disabled={loading}
            />
          </div>

          <div class="share-section">
            <PersonPicker
              mode="multi"
              users={availableUsers}
              selectedIds={selectedUserIds}
              onChange={(ids) => (selectedUserIds = ids)}
              disabled={loading}
              inputId="userSearch"
              label={m.am_users_label()}
              placeholder={m.am_user_search_placeholder()}
              portalled={false}
            />
          </div>

          <div class="share-section">
            <div class="share-title">{m.wz_campus_access_title()}</div>
            <p class="share-hint">{m.wz_campus_access_hint()}</p>
            <div class="choice-row">
              {#each CAMPUSES as campus (campus)}
                <button
                  type="button"
                  class="chip {selectedCampusAccess.includes(campus) ? 'active' : ''}"
                  aria-pressed={selectedCampusAccess.includes(campus)}
                  disabled={loading || !(mayOpenToCampus || selectedCampusAccess.includes(campus))}
                  onclick={() =>
                    (selectedCampusAccess = toggleCampus(selectedCampusAccess, campus))}
                >
                  {campusName(campus)}
                </button>
              {/each}
            </div>
            {#if !mayOpenToCampus}
              <p class="share-hint">{m.am_campus_access_locked()}</p>
            {/if}
          </div>
        </div>
      {/if}

      <button type="submit" style="display: none;" tabindex="-1" aria-hidden="true"></button>
    </form>
  {/if}
</Modal>

<style>
  .loading-state {
    text-align: center;
    padding: 3rem 1rem;
    color: var(--text-primary);
  }

  .loading-state p {
    margin-top: 1rem;
    color: var(--text-secondary);
  }

  .error-message {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 1rem;
    background: color-mix(in srgb, var(--error) 10%, transparent);
    border: 1px solid color-mix(in srgb, var(--error) 30%, transparent);
    border-radius: var(--radius-xs);
    color: var(--error);
    margin-bottom: 1.5rem;
  }

  .error-message p {
    margin: 0;
    font-size: 0.875rem;
  }

  form {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  .meta-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.8rem;
  }

  .form-group {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .form-group label,
  .share-title {
    color: var(--text-primary);
    font-weight: 600;
    font-size: 0.875rem;
  }

  .form-group input,
  .form-group select {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    color: var(--text-primary);
    padding: 0.75rem;
    border-radius: var(--radius-sm);
    font-size: 0.9rem;
    transition: all 0.2s ease;
  }

  .form-group input:focus,
  .form-group select:focus {
    outline: none;
    border-color: var(--accent);
  }

  .form-group-checkbox label {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    font-size: 0.9rem;
  }

  .share-panel {
    border: 1px solid var(--border);
    background: color-mix(in oklab, var(--bg-tertiary) 90%, transparent);
    border-radius: var(--radius-md);
    padding: 0.9rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .share-panel h4 {
    margin: 0;
    font-size: 1rem;
  }

  .share-hint {
    margin: 0;
    font-size: 0.82rem;
    color: var(--text-secondary);
  }

  .share-section {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    position: relative;
  }

  .choice-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.4rem 0.65rem;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-size: 0.82rem;
    cursor: pointer;
  }

  .chip.active {
    border-color: var(--accent);
    background: color-mix(in oklab, var(--accent) 20%, var(--bg-secondary));
  }

  @media (max-width: 640px) {
    .meta-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
