<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { CircleAlert, Search, X, Plus } from '@lucide/svelte';
  import Spinner from './Spinner.svelte';
  import Modal from './Modal.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { fuzzySearch } from '#lib/fuzzy.ts';
  import { getSchoolYear } from '#lib/promo-utils.ts';
  import {
    creationPayload,
    initialWizardState,
    stepProblem,
    summaryLines,
    visibilityChoices,
    withAssociation,
    withAssociationOnly,
    withCurrentPromos,
    withDate,
    wizardSteps,
    uniqueFormations,
    type WizardAssociation,
    type WizardProblem,
    type WizardState,
    type WizardStepId,
    type WizardVisibility,
  } from '#lib/album-wizard.ts';

  /**
   * The album creation wizard: name, date and place; the owning association (when the creator has
   * several); who can see it; a summary that says in plain words who will, then the creation.
   * Editing an existing album stays in `AlbumModal`. The rules live in `#lib/album-wizard.ts`.
   */
  interface Props {
    onClose: () => void;
    onSuccess?: (albumId?: string) => void;
  }

  type UserOption = {
    id_user: string;
    name: string;
    first_name?: string | null;
    last_name?: string | null;
  };

  let { onClose, onSuccess }: Props = $props();

  let show = $state(true);
  let loadingOptions = $state(true);
  let submitting = $state(false);
  let error = $state<string | null>(null);

  let associations = $state<WizardAssociation[]>([]);
  let availableFormations = $state<string[]>([]);
  let availableUsers = $state<UserOption[]>([]);
  let wizard = $state<WizardState>(
    initialWizardState({ today: new Date(), formations: [], associations: [] })
  );
  let stepIndex = $state(0);
  let showProblem = $state(false);
  let headingEl = $state<HTMLElement | null>(null);

  const steps = $derived<WizardStepId[]>(wizardSteps(associations));
  const step = $derived(steps[stepIndex] ?? 'info');
  const owner = $derived(associations.find((a) => a.id === wizard.associationId) ?? null);
  const choices = $derived(visibilityChoices(owner));
  const problem = $derived<WizardProblem | null>(stepProblem(step, wizard));
  const lines = $derived(summaryLines(wizard, owner?.name ?? ''));
  const isLast = $derived(stepIndex === steps.length - 1);

  const CURRENT_SCHOOL_YEAR = getSchoolYear(new Date());
  const promoYears: number[] = Array.from(
    { length: CURRENT_SCHOOL_YEAR - 1816 + 1 },
    (_, i) => CURRENT_SCHOOL_YEAR - i
  );
  let promoSelectorYear = $state(CURRENT_SCHOOL_YEAR);
  let userSearch = $state('');

  const stepTitle: Record<WizardStepId, () => string> = {
    info: () => m.wz_step_info(),
    owner: () => m.wz_step_owner(),
    who: () => m.wz_step_who(),
    summary: () => m.wz_step_summary(),
  };

  const problemText: Record<WizardProblem, () => string> = {
    name_required: () => m.wz_name_required(),
    promos_without_formation: () => m.wz_problem_promos_without_formation(),
    formations_without_promo: () => m.wz_problem_formations_without_promo(),
  };

  const visLabel: Record<WizardVisibility, () => string> = {
    private: () => m.am_vis_private(),
    authenticated: () => m.am_vis_authenticated(),
    unlisted: () => m.am_vis_unlisted(),
  };
  const visDescription: Record<WizardVisibility, () => string> = {
    private: () => m.wz_vis_private_desc(),
    authenticated: () => m.vis_who_authenticated(),
    unlisted: () => m.vis_who_unlisted(),
  };

  function userLabel(user: UserOption): string {
    const fullName = user.name?.trim();
    if (fullName) return fullName;
    return [user.first_name, user.last_name].filter(Boolean).join(' ').trim() || user.id_user;
  }

  const selectedUsers = $derived(
    wizard.userIds
      .map((id) => availableUsers.find((u) => u.id_user === id))
      .filter((u): u is UserOption => !!u)
  );

  // Scored and sorted before truncating, like the album editor: eight suggestions must be the best eight.
  const userSuggestions = $derived.by(() => {
    if (!userSearch.trim()) return [];
    const candidates = availableUsers.filter((u) => !wizard.userIds.includes(u.id_user));
    return fuzzySearch(
      candidates,
      userSearch,
      (u) => `${u.id_user} ${u.name || ''} ${u.first_name || ''} ${u.last_name || ''}`
    ).slice(0, 8);
  });

  function toggleFormation(formation: string) {
    const has = wizard.formations.includes(formation);
    wizard = {
      ...wizard,
      groupsEdited: true,
      formations: has
        ? wizard.formations.filter((f) => f !== formation)
        : [...wizard.formations, formation],
    };
  }

  function addPromo(promo: number) {
    if (wizard.promos.includes(promo)) return;
    wizard = {
      ...wizard,
      groupsEdited: true,
      promos: [...wizard.promos, promo].sort((a, b) => a - b),
    };
  }

  function removePromo(promo: number) {
    wizard = { ...wizard, groupsEdited: true, promos: wizard.promos.filter((p) => p !== promo) };
  }

  function addUser(user: UserOption) {
    if (!wizard.userIds.includes(user.id_user)) {
      wizard = { ...wizard, userIds: [...wizard.userIds, user.id_user] };
    }
    userSearch = '';
  }

  function removeUser(userId: string) {
    wizard = { ...wizard, userIds: wizard.userIds.filter((id) => id !== userId) };
  }

  function chooseAssociation(id: string) {
    console.debug('[album-wizard] association chosen', { id });
    wizard = withAssociation(wizard, id, associations);
  }

  function chooseVisibility(value: WizardVisibility) {
    console.debug('[album-wizard] visibility chosen', { value });
    wizard = { ...wizard, visibility: value };
    showProblem = false;
  }

  async function loadOptions() {
    console.debug('[album-wizard] loading the sharing options');
    try {
      const res = await fetch('/api/albums/permissions/options');
      if (!res.ok) {
        throw new Error((await res.text().catch(() => res.statusText)) || m.am_create_error());
      }
      const data = (await res.json()) as {
        users?: UserOption[];
        formations?: string[];
        associations?: WizardAssociation[];
      };
      availableUsers = data.users || [];
      availableFormations = uniqueFormations(data.formations || []);
      associations = data.associations || [];
      wizard = initialWizardState({
        today: new Date(),
        formations: availableFormations,
        associations,
      });
      if (associations.length === 0) {
        // The route would refuse every creation: say so instead of a form that cannot succeed.
        console.warn('[album-wizard] the account may own an album in no association');
        error = m.wz_error_owner();
      }
    } catch (e: unknown) {
      console.error('[album-wizard] the sharing options could not be loaded', e);
      error = (e as Error).message;
    } finally {
      loadingOptions = false;
    }
  }

  async function focusHeading() {
    await tick();
    headingEl?.focus();
  }

  async function goNext() {
    if (problem) {
      console.debug('[album-wizard] step blocked', { step, problem });
      showProblem = true;
      return;
    }
    showProblem = false;
    if (!isLast) {
      stepIndex += 1;
      await focusHeading();
      return;
    }
    await submit();
  }

  async function goBack() {
    showProblem = false;
    error = null;
    if (stepIndex > 0) {
      stepIndex -= 1;
      await focusHeading();
    } else {
      onClose();
    }
  }

  async function submit() {
    // Guard against a double submit (Enter then the button).
    if (submitting) return;
    submitting = true;
    error = null;
    try {
      const body = creationPayload(wizard);
      console.debug('[album-wizard] creating the album', {
        visibility: wizard.visibility,
        associationId: wizard.associationId,
      });
      const res = await fetch('/api/albums', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        throw new Error(res.status === 403 ? m.wz_error_owner() : text || m.am_create_error());
      }
      const created = (await res.json()) as { id?: string };
      if (onSuccess) await onSuccess(created.id);
      onClose();
    } catch (e: unknown) {
      console.error('[album-wizard] the album could not be created', e);
      error = (e as Error).message;
    } finally {
      submitting = false;
    }
  }

  function formatDate(value: string): string {
    const parsed = new Date(`${value}T00:00:00`);
    return Number.isNaN(parsed.getTime())
      ? value
      : parsed.toLocaleDateString(undefined, { dateStyle: 'long' });
  }

  onMount(() => {
    void loadOptions();
  });
</script>

<Modal
  bind:show
  title={m.wz_title()}
  icon="folder-plus"
  showCloseButton={true}
  showActions={false}
  onCancel={onClose}
>
  {#if loadingOptions}
    <div class="loading-state">
      <Spinner size={40} />
      <p>{m.am_loading()}</p>
    </div>
  {:else}
    <form
      onsubmit={(e) => {
        e.preventDefault();
        void goNext();
      }}
    >
      <ol class="stepper" aria-label={m.wz_stepper_aria()}>
        {#each steps as id, i (id)}
          <li
            class:done={i < stepIndex}
            class:current={i === stepIndex}
            aria-current={i === stepIndex ? 'step' : undefined}
          >
            <span class="dot">{i + 1}</span>
            <span class="stepper-label">{stepTitle[id]()}</span>
          </li>
        {/each}
      </ol>

      <p class="progress">{m.wz_step_progress({ step: stepIndex + 1, total: steps.length })}</p>
      <h3 class="step-heading" tabindex="-1" bind:this={headingEl}>{stepTitle[step]()}</h3>

      {#if error}
        <div class="error-message" role="alert">
          <CircleAlert size={20} />
          <p>{error}</p>
        </div>
      {/if}

      {#if step === 'info'}
        <p class="hint">{m.wz_info_hint()}</p>
        <div class="form-group">
          <label for="wzName">{m.am_name_label()}</label>
          <input
            id="wzName"
            type="text"
            bind:value={wizard.name}
            placeholder={m.am_name_placeholder()}
            required
            disabled={submitting}
          />
        </div>
        <div class="meta-grid">
          <div class="form-group">
            <label for="wzDate">{m.am_date_label()}</label>
            <input
              id="wzDate"
              type="date"
              value={wizard.date}
              oninput={(e) => (wizard = withDate(wizard, e.currentTarget.value))}
              disabled={submitting}
            />
          </div>
          <div class="form-group">
            <label for="wzLocation">{m.am_location_label()}</label>
            <input
              id="wzLocation"
              type="text"
              bind:value={wizard.location}
              placeholder={m.am_location_placeholder()}
              disabled={submitting}
            />
          </div>
        </div>
      {:else if step === 'owner'}
        <fieldset class="options">
          <legend class="hint">{m.wz_owner_hint()}</legend>
          {#each associations as association (association.id)}
            <label class="option" class:selected={wizard.associationId === association.id}>
              <input
                type="radio"
                name="wzOwner"
                value={association.id}
                checked={wizard.associationId === association.id}
                onchange={() => chooseAssociation(association.id)}
              />
              <span class="option-title">{association.name}</span>
            </label>
          {/each}
        </fieldset>
      {:else if step === 'who'}
        <p class="hint">{m.wz_who_hint()}</p>
        <fieldset class="options">
          <legend class="visually-hidden">{m.wz_vis_legend()}</legend>
          {#each choices as choice (choice.value)}
            <label
              class="option"
              class:selected={wizard.visibility === choice.value}
              class:disabled={!choice.enabled}
            >
              <input
                type="radio"
                name="wzVisibility"
                value={choice.value}
                checked={wizard.visibility === choice.value}
                disabled={!choice.enabled}
                onchange={() => chooseVisibility(choice.value)}
              />
              <span class="option-text">
                <span class="option-title">{visLabel[choice.value]()}</span>
                <span class="option-desc">{visDescription[choice.value]()}</span>
                {#if choice.disabledReason === 'publish_outside'}
                  <span class="option-locked">
                    {m.wz_vis_locked({ association: owner?.name ?? '' })}
                  </span>
                {/if}
              </span>
            </label>
          {/each}
        </fieldset>

        {#if wizard.visibility === 'private'}
          <div class="share-panel">
            <h4>{m.wz_groups_title()}</h4>
            <p class="hint">{m.wz_groups_hint()}</p>
            <div class="choice-row">
              <button
                type="button"
                class="chip"
                onclick={() => (wizard = withCurrentPromos(wizard, availableFormations))}
              >
                {m.wz_use_current()}
              </button>
              <button
                type="button"
                class="chip"
                onclick={() => (wizard = withAssociationOnly(wizard))}
              >
                {m.wz_association_only()}
              </button>
            </div>

            <div class="share-section">
              <div class="share-title">{m.am_formations()}</div>
              <div class="choice-row">
                {#each availableFormations as formation (formation)}
                  <button
                    type="button"
                    class="chip"
                    class:active={wizard.formations.includes(formation)}
                    aria-pressed={wizard.formations.includes(formation)}
                    onclick={() => toggleFormation(formation)}
                  >
                    {formation}
                  </button>
                {/each}
              </div>
            </div>

            <div class="share-section">
              <div class="share-title">{m.am_promotions()}</div>
              {#if wizard.promos.length > 0}
                <div class="choice-row">
                  {#each wizard.promos as promo (promo)}
                    <button
                      type="button"
                      class="chip active"
                      onclick={() => removePromo(promo)}
                      aria-label={m.am_remove_promo({ promo })}
                      title={m.am_remove_promo({ promo })}
                    >
                      <span>{promo}</span>
                      <X size={12} />
                    </button>
                  {/each}
                </div>
              {:else}
                <p class="hint">{m.am_no_promos()}</p>
              {/if}
              <div class="promo-add-row">
                <select bind:value={promoSelectorYear} aria-label={m.am_promotions()}>
                  {#each promoYears as year (year)}
                    <option value={year}>{year}</option>
                  {/each}
                </select>
                <button
                  type="button"
                  class="promo-add-btn"
                  onclick={() => addPromo(promoSelectorYear)}
                  disabled={wizard.promos.includes(promoSelectorYear)}
                  aria-label={m.am_add_promo_aria()}
                  title={wizard.promos.includes(promoSelectorYear)
                    ? m.am_already_added()
                    : m.am_add_promo_title()}
                >
                  <Plus size={18} strokeWidth={2.5} />
                </button>
              </div>
            </div>

            <div class="share-section">
              <label for="wzUserSearch" class="share-title">{m.am_users_label()}</label>
              <div class="search-box">
                <Search size={16} />
                <input
                  id="wzUserSearch"
                  type="text"
                  bind:value={userSearch}
                  placeholder={m.am_user_search_placeholder()}
                  autocomplete="off"
                />
              </div>
              {#if userSuggestions.length > 0}
                <div class="suggestions">
                  {#each userSuggestions as user (user.id_user)}
                    <button type="button" class="suggestion" onclick={() => addUser(user)}>
                      <span>{userLabel(user)}</span>
                      <Plus size={16} aria-hidden="true" />
                    </button>
                  {/each}
                </div>
              {/if}
              {#if selectedUsers.length > 0}
                <div class="choice-row">
                  {#each selectedUsers as user (user.id_user)}
                    <button
                      type="button"
                      class="chip active"
                      onclick={() => removeUser(user.id_user)}
                    >
                      <span>{userLabel(user)}</span>
                      <X size={14} />
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          </div>
        {/if}
      {:else}
        <ul class="facts">
          <li>{m.wz_sum_name({ name: wizard.name.trim() })}</li>
          {#if wizard.date}
            <li>{m.wz_sum_when({ date: formatDate(wizard.date) })}</li>
          {/if}
          {#if wizard.location.trim()}
            <li>{m.wz_sum_where({ location: wizard.location.trim() })}</li>
          {/if}
          {#if owner}
            <li>{m.wz_sum_owner({ association: owner.name })}</li>
          {/if}
        </ul>
        <h4 class="who-title">{m.wz_sum_who_title()}</h4>
        <ul class="who">
          {#each lines as line (line)}
            <li>{line}</li>
          {/each}
        </ul>
      {/if}

      {#if showProblem && problem}
        <div class="error-message" role="alert">
          <CircleAlert size={20} />
          <p>{problemText[problem]()}</p>
        </div>
      {/if}

      <div class="actions">
        <button type="button" class="btn" onclick={goBack} disabled={submitting}>
          {stepIndex === 0 ? m.common_cancel() : m.wz_back()}
        </button>
        <button
          type="submit"
          class="btn primary"
          disabled={submitting || associations.length === 0}
        >
          {#if submitting}
            {m.wz_creating()}
          {:else if isLast}
            {m.wz_create()}
          {:else}
            {m.wz_next()}
          {/if}
        </button>
      </div>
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
  form {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
  .stepper {
    display: flex;
    gap: 0.75rem;
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .stepper li {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    color: var(--text-secondary);
    font-size: 0.8rem;
  }
  .stepper .dot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.4rem;
    height: 1.4rem;
    border-radius: 50%;
    border: 1px solid var(--border);
    font-size: 0.75rem;
  }
  .stepper li.current {
    color: var(--text-primary);
    font-weight: 600;
  }
  .stepper li.current .dot,
  .stepper li.done .dot {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  /* A phone shows the current step's name only: the dots carry the position. */
  @media (max-width: 640px) {
    .stepper li:not(.current) .stepper-label {
      display: none;
    }
  }
  .progress {
    margin: 0;
    font-size: 0.78rem;
    color: var(--text-secondary);
  }
  .step-heading {
    margin: 0;
    font-size: 1.05rem;
    color: var(--text-primary);
  }
  .step-heading:focus {
    outline: none;
  }
  .hint {
    margin: 0;
    font-size: 0.82rem;
    color: var(--text-secondary);
  }
  .error-message {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.75rem 1rem;
    background: color-mix(in srgb, var(--error) 10%, transparent);
    border: 1px solid color-mix(in srgb, var(--error) 30%, transparent);
    border-radius: var(--radius-xs);
    color: var(--error);
  }
  .error-message p {
    margin: 0;
    font-size: 0.85rem;
  }
  .meta-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.8rem;
  }
  @media (max-width: 640px) {
    .meta-grid {
      grid-template-columns: 1fr;
    }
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
  .promo-add-row select,
  .search-box input {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    color: var(--text-primary);
    padding: 0.75rem;
    border-radius: var(--radius-sm);
    font-size: 0.9rem;
  }
  .form-group input:focus,
  .promo-add-row select:focus,
  .search-box:focus-within {
    outline: none;
    border-color: var(--accent);
  }
  fieldset.options {
    border: 0;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .option {
    display: flex;
    align-items: flex-start;
    gap: 0.7rem;
    padding: 0.75rem;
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
  .option input {
    margin-top: 0.2rem;
  }
  .option-text {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  .option-title {
    font-weight: 600;
    font-size: 0.9rem;
    color: var(--text-primary);
  }
  .option-desc,
  .option-locked {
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
  .promo-add-row {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }
  .promo-add-row select {
    flex: 1;
  }
  .promo-add-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 2.35rem;
    height: 2.35rem;
    padding: 0;
    border-radius: 50%;
    border: none;
    background: var(--accent);
    color: #fff;
    cursor: pointer;
    flex-shrink: 0;
  }
  .promo-add-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
  .search-box {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0 0.6rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-tertiary);
  }
  .search-box input {
    border: 0;
    padding: 0.65rem 0;
    background: transparent;
    width: 100%;
  }
  .suggestions {
    max-height: 240px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
  }
  .suggestion {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.6rem;
    padding: 0.65rem 0.7rem;
    border: 0;
    background: transparent;
    text-align: left;
    color: var(--text-primary);
    font-size: 0.86rem;
    cursor: pointer;
  }
  .suggestion:hover {
    background: color-mix(in oklab, var(--accent) 12%, transparent);
  }
  .facts,
  .who {
    margin: 0;
    padding-left: 1.1rem;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    font-size: 0.9rem;
    color: var(--text-primary);
  }
  .who-title {
    margin: 0.4rem 0 0;
    font-size: 0.95rem;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.6rem;
    margin-top: 0.5rem;
  }
</style>
