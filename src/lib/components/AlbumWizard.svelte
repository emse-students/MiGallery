<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { CircleAlert } from '@lucide/svelte';
  import Spinner from './Spinner.svelte';
  import Modal from './Modal.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import PersonPicker from './PersonPicker.svelte';
  import type { PersonOption } from '#lib/person-search.ts';
  import PromoSelector from './PromoSelector.svelte';
  import { toast } from '#lib/toast.ts';
  import { CAMPUSES, campusName, type Campus } from '#lib/campus.ts';
  import {
    creationErrorMessage,
    creationPayload,
    creatorMayOpen,
    campusAccessChoice,
    campusLabelLine,
    withCampusAccess,
    withCampusLabel,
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
    /** `openable`: the creator can open the album they just made (else the list is the place to go). */
    onSuccess?: (albumId: string | undefined, openable: boolean) => void;
  }

  let { onClose, onSuccess }: Props = $props();

  let show = $state(true);
  let loadingOptions = $state(true);
  let submitting = $state(false);
  let error = $state<string | null>(null);

  let associations = $state<WizardAssociation[]>([]);
  let availableFormations = $state<string[]>([]);
  let availableUsers = $state<PersonOption[]>([]);
  let viewerId = $state<string | null>(null);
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
  const campusChoice = $derived(campusAccessChoice(owner, wizard));
  const problem = $derived<WizardProblem | null>(stepProblem(step, wizard));
  const creator = $derived(availableUsers.find((u) => u.id_user === viewerId) ?? null);
  const mayOpen = $derived(creatorMayOpen(wizard, creator, owner?.canSeeAll ?? false));
  const lines = $derived(summaryLines(wizard, owner?.name ?? '', !mayOpen));
  const isLast = $derived(stepIndex === steps.length - 1);

  const stepTitle: Record<WizardStepId, () => string> = {
    info: () => m.wz_step_info(),
    owner: () => m.wz_step_owner(),
    who: () => m.wz_step_who(),
    summary: () => m.wz_step_summary(),
  };

  const problemText: Record<WizardProblem, () => string> = {
    name_required: () => m.wz_name_required(),
    campus_required: () => m.wz_problem_campus_required(),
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

  function chooseAssociation(id: string) {
    console.debug('[album-wizard] association chosen', { id });
    wizard = withAssociation(wizard, id, associations);
  }

  function toggleCampusLabel(campus: Campus) {
    console.debug('[album-wizard] campus label toggled', { campus });
    wizard = withCampusLabel(wizard, campus);
    showProblem = false;
  }

  function toggleCampusAccess(campus: Campus) {
    console.debug('[album-wizard] campus opening toggled', { campus });
    wizard = withCampusAccess(wizard, campus);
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
        users?: PersonOption[];
        viewerId?: string | null;
        formations?: string[];
        associations?: WizardAssociation[];
      };
      availableUsers = data.users || [];
      viewerId = data.viewerId ?? null;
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
    // Initial focus: the dialog would otherwise start on its close button.
    await focusHeading();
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
        // Worded by the response's CODE, never by its text or a bare status.
        const refusal = await res.json().catch(() => null);
        console.warn('[album-wizard] creation refused', { status: res.status, refusal });
        throw new Error(creationErrorMessage(refusal));
      }
      const created = (await res.json()) as { id?: string };
      if (!mayOpen) {
        // They cannot open it: say it was made, and leave them on the list.
        toast.success(m.wz_created_locked({ name: wizard.name.trim() }), 8000);
      }
      if (onSuccess) await onSuccess(created.id, mayOpen);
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
        <fieldset class="options">
          <legend class="hint">{m.wz_campus_legend()}</legend>
          <p class="hint">{m.wz_campus_hint()}</p>
          <div class="choice-row">
            {#each CAMPUSES as campus (campus)}
              <button
                type="button"
                class="chip"
                class:active={wizard.campuses.includes(campus)}
                aria-pressed={wizard.campuses.includes(campus)}
                onclick={() => toggleCampusLabel(campus)}
                disabled={submitting}
              >
                {campusName(campus)}
              </button>
            {/each}
          </div>
        </fieldset>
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
              <PromoSelector
                promos={wizard.promos}
                onChange={(next) => (wizard = { ...wizard, groupsEdited: true, promos: next })}
                disabled={submitting}
              />
            </div>

            <div class="share-section">
              <PersonPicker
                mode="multi"
                users={availableUsers}
                selectedIds={wizard.userIds}
                onChange={(ids) => (wizard = { ...wizard, userIds: ids })}
                disabled={submitting}
                inputId="wzUserSearch"
                label={m.am_users_label()}
                placeholder={m.am_user_search_placeholder()}
                portalled={false}
              />
            </div>

            <div class="share-section">
              <div class="share-title">{m.wz_campus_access_title()}</div>
              <p class="hint">{m.wz_campus_access_hint()}</p>
              <div class="choice-row">
                {#each CAMPUSES as campus (campus)}
                  <button
                    type="button"
                    class="chip"
                    class:active={wizard.campusAccess.includes(campus)}
                    aria-pressed={wizard.campusAccess.includes(campus)}
                    disabled={!campusChoice.enabled || submitting}
                    onclick={() => toggleCampusAccess(campus)}
                  >
                    {campusName(campus)}
                  </button>
                {/each}
              </div>
              {#if campusChoice.disabledReason === 'publish_outside'}
                <span class="option-locked">
                  {m.wz_campus_access_locked({ association: owner?.name ?? '' })}
                </span>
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
          <li>{campusLabelLine(wizard)}</li>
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
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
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
  .form-group input {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    color: var(--text-primary);
    padding: 0.75rem;
    border-radius: var(--radius-sm);
    font-size: 0.9rem;
  }
  .form-group input:focus {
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
