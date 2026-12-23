<script lang="ts">
  /**
   * THE visibility question, in the creation wizard AND the album editor ("Qui peut voir cet album ?"):
   * three answers, one of which ("Une sélection") opens a screen of rows. Each row opens the album
   * on its own; a formation + promo row is the one AND. The rules are `#lib/album-selection.ts`
   * (pure) and `explainAlbumAccess` (the access rule that reads the rows).
   */
  import { Plus, X } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import PersonPicker from './PersonPicker.svelte';
  import InfoTip from './InfoTip.svelte';
  import type { PersonOption } from '#lib/person-search.ts';
  import { CAMPUSES, campusName, type Campus } from '#lib/campus.ts';
  import { getSchoolYear } from '#lib/promo-utils.ts';
  import {
    rowKey,
    selectionRows,
    withCampusToggled,
    withPopulationRow,
    withoutRow,
    type AlbumSelection,
    type SelectionRowRef,
  } from '#lib/album-selection.ts';
  import { rowLabel } from '#lib/album-selection-text.ts';
  import { visibilityChoices } from '#lib/album-wizard.ts';

  type Visibility = 'private' | 'authenticated' | 'unlisted';

  interface Props {
    visibility: Visibility;
    selection: AlbumSelection;
    /** The formations the pickers offer. */
    formations: string[];
    users: PersonOption[];
    /** The editor holds `publish_outside` here: it unlocks "everyone signed in", the link and a campus. */
    canPublish: boolean;
    /** The visibility the album already has: kept selectable even without the right to publish. */
    savedVisibility?: string | null;
    /** Names the owning associations, for the "you need the right in ..." sentences. */
    ownerLabel: string;
    disabled?: boolean;
    idPrefix: string;
  }

  let {
    visibility = $bindable(),
    selection = $bindable(),
    formations,
    users,
    canPublish,
    savedVisibility = null,
    ownerLabel,
    disabled = false,
    idPrefix,
  }: Props = $props();

  const CURRENT_SCHOOL_YEAR = getSchoolYear(new Date());
  const promoYears: number[] = Array.from(
    { length: CURRENT_SCHOOL_YEAR - 1816 + 1 },
    (_, i) => CURRENT_SCHOOL_YEAR - i
  );

  /** The add-a-row form: a formation and/or a promo ('' = every). */
  let pickFormation = $state('');
  let pickPromo = $state('');

  const rows = $derived(selectionRows(selection).filter((r) => r.kind !== 'user'));
  const addLabel = $derived(
    pickFormation && pickPromo
      ? rowLabel({ kind: 'pair', formation: pickFormation, promo: Number(pickPromo) })
      : pickFormation
        ? rowLabel({ kind: 'formation', formation: pickFormation })
        : pickPromo
          ? rowLabel({ kind: 'promo', promo: Number(pickPromo) })
          : ''
  );

  const words: Record<Visibility, { title: () => string; desc: () => string }> = {
    authenticated: { title: () => m.aud_all_title(), desc: () => m.aud_all_desc() },
    unlisted: { title: () => m.aud_link_title(), desc: () => m.aud_link_desc() },
    private: { title: () => m.aud_sel_title(), desc: () => m.aud_sel_desc() },
  };
  const choices = $derived(visibilityChoices({ canPublishOutside: canPublish }, savedVisibility));
  const campusEnabled = (c: Campus) => canPublish || selection.campuses.includes(c);

  function choose(v: Visibility) {
    console.debug('[album-audience] answer chosen', { v });
    visibility = v;
  }

  function addRow() {
    const promo = pickPromo ? Number(pickPromo) : null;
    console.debug('[album-audience] row added', { formation: pickFormation, promo });
    selection = withPopulationRow(selection, pickFormation || null, promo);
    pickFormation = '';
    pickPromo = '';
  }

  function removeRow(row: SelectionRowRef) {
    console.debug('[album-audience] row removed', { key: rowKey(row) });
    selection = withoutRow(selection, row);
  }
</script>

<fieldset class="options">
  <legend class="question">{m.aud_question()}</legend>
  {#each choices as choice (choice.value)}
    <div
      class="option"
      class:selected={visibility === choice.value}
      class:disabled={!choice.enabled}
    >
      <label class="option-main">
        <input
          type="radio"
          name="{idPrefix}Visibility"
          value={choice.value}
          checked={visibility === choice.value}
          disabled={disabled || !choice.enabled}
          onchange={() => choose(choice.value)}
        />
        <span class="option-text">
          <span class="option-title">{words[choice.value].title()}</span>
        </span>
      </label>
      <!-- Outside the label: the pill would otherwise rename the radio and nest controls. -->
      <InfoTip
        text={choice.disabledReason === 'publish_outside'
          ? `${words[choice.value].desc()} ${m.wz_vis_locked({ association: ownerLabel })}`
          : words[choice.value].desc()}
      />
    </div>
  {/each}
</fieldset>

{#if visibility === 'private'}
  <div class="share-panel">
    <div class="title-row">
      <h4>{m.aud_rows_title()}</h4>
      <InfoTip text={m.aud_rows_hint()} />
    </div>

    {#if rows.length > 0}
      <div class="choice-row" aria-label={m.aud_rows_title()}>
        {#each rows as row (rowKey(row))}
          <button
            type="button"
            class="chip active"
            onclick={() => removeRow(row)}
            aria-label={m.aud_row_remove({ row: rowLabel(row) })}
            title={m.aud_row_remove({ row: rowLabel(row) })}
            {disabled}
          >
            <span>{rowLabel(row)}</span>
            <X size={12} aria-hidden="true" />
          </button>
        {/each}
      </div>
    {:else if selection.users.length === 0}
      <p class="hint">{m.aud_rows_none()}</p>
    {/if}

    <div class="share-section">
      <div class="title-row">
        <div class="share-title">{m.aud_add_title()}</div>
        <InfoTip text={m.aud_add_hint()} />
      </div>
      <div class="add-row">
        <select
          id="{idPrefix}Formation"
          bind:value={pickFormation}
          aria-label={m.am_formations()}
          {disabled}
        >
          <option value="">{m.aud_every_formation()}</option>
          {#each formations as formation (formation)}
            <option value={formation}>{formation}</option>
          {/each}
        </select>
        <select
          id="{idPrefix}Promo"
          bind:value={pickPromo}
          aria-label={m.am_promotions()}
          {disabled}
        >
          <option value="">{m.aud_every_promo()}</option>
          {#each promoYears as year (year)}
            <option value={String(year)}>{year}</option>
          {/each}
        </select>
        <button
          type="button"
          class="add-btn"
          onclick={addRow}
          disabled={disabled || addLabel === ''}
          aria-label={m.aud_add_button()}
          title={m.aud_add_button()}
        >
          <Plus size={18} strokeWidth={2.5} aria-hidden="true" />
        </button>
      </div>
      {#if addLabel}<p class="hint">{m.aud_add_preview({ row: addLabel })}</p>{/if}
    </div>

    <div class="share-section">
      <PersonPicker
        mode="multi"
        {users}
        selectedIds={selection.users}
        onChange={(ids) => (selection = { ...selection, users: ids })}
        {disabled}
        inputId="{idPrefix}UserSearch"
        label={m.am_users_label()}
        placeholder={m.am_user_search_placeholder()}
        portalled={false}
      />
    </div>

    <div class="share-section">
      <div class="title-row">
        <div class="share-title">
          {m.wz_campus_access_title()}
        </div>
        <InfoTip
          text={canPublish
            ? m.wz_campus_access_hint()
            : `${m.wz_campus_access_hint()} ${m.wz_campus_access_locked({ association: ownerLabel })}`}
        />
      </div>
      <div class="choice-row">
        {#each CAMPUSES as campus (campus)}
          <button
            type="button"
            class="chip"
            class:active={selection.campuses.includes(campus)}
            aria-pressed={selection.campuses.includes(campus)}
            disabled={disabled || !campusEnabled(campus)}
            onclick={() => (selection = withCampusToggled(selection, campus))}
          >
            {campusName(campus)}
          </button>
        {/each}
      </div>
    </div>
  </div>
{/if}

<style>
  fieldset.options {
    border: 0;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .question {
    padding: 0;
    margin-bottom: 0.4rem;
    color: var(--text-primary);
    font-weight: 600;
    font-size: 0.95rem;
  }
  .option {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    padding-right: 0.75rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    cursor: pointer;
  }
  .option.selected {
    border-color: var(--accent);
    background: color-mix(in oklab, var(--accent) 12%, var(--bg-secondary));
  }
  .option.disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  .option-main {
    display: flex;
    flex: 1;
    align-items: flex-start;
    gap: 0.7rem;
    min-width: 0;
    padding: 0.75rem 0 0.75rem 0.75rem;
    cursor: inherit;
  }
  .option input {
    margin-top: 0.2rem;
  }
  .option-text {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  .option-title {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-weight: 600;
    font-size: 0.9rem;
    color: var(--text-primary);
  }
  .hint {
    margin: 0;
    font-size: 0.8rem;
    color: var(--text-secondary);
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
  .share-section {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
  }
  .share-title {
    color: var(--text-primary);
    font-weight: 600;
    font-size: 0.875rem;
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
    padding: 0.5rem 0.75rem;
    min-height: 2.25rem;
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
  .add-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  .add-row select {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    color: var(--text-primary);
    padding: 0.55rem 0.7rem;
    border-radius: var(--radius-sm);
    font-size: 0.85rem;
    min-width: 8rem;
  }
  .add-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2.5rem;
    height: 2.5rem;
    border-radius: var(--radius-sm);
    border: 1px solid var(--accent);
    background: color-mix(in oklab, var(--accent) 20%, var(--bg-secondary));
    color: var(--text-primary);
    cursor: pointer;
  }
  .add-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
</style>
