<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { CircleAlert } from '@lucide/svelte';
  import Spinner from './Spinner.svelte';
  import Modal from './Modal.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import AlbumAudience from './AlbumAudience.svelte';
  import type { PersonOption } from '#lib/person-search.ts';
  import { toast } from '#lib/toast.ts';
  import {
    creationErrorMessage,
    creationPayload,
    creatorMayOpen,
    ownerRights,
    ownersLine,
    withOwnerToggled,
    initialWizardState,
    stepProblem,
    summaryLines,
    withDate,
    wizardSteps,
    uniqueFormations,
    type WizardAssociation,
    type WizardProblem,
    type WizardState,
    type WizardStepId,
  } from '#lib/album-wizard.ts';
  import { ownerNames, type OwnerChoice } from '#lib/album-owner-field.ts';
  import { selectionAfterOwnerChange, type AudienceDefault } from '#lib/association-audience.ts';
  import { getSchoolYear } from '#lib/promo-utils.ts';
  import AssociationPicker from './AssociationPicker.svelte';
  import InfoTip from './InfoTip.svelte';

  /**
   * The album creation wizard: name, date and place; the owning associations (when more than one
   * exists: all equal, any may be added); who can see it; a summary that says in plain words who will, then the creation.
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

  /** The associations the creator manages albums in, with their rights there. */
  let associations = $state<WizardAssociation[]>([]);
  /** Every association: what the "Associations" field offers. */
  let catalogue = $state<OwnerChoice[]>([]);
  let availableFormations = $state<string[]>([]);
  /** Each association's default audience: added to the selection when the association is ticked. */
  let audienceDefaults = $state<Record<string, AudienceDefault>>({});
  let availableUsers = $state<PersonOption[]>([]);
  let viewerId = $state<string | null>(null);
  let wizard = $state<WizardState>(initialWizardState({ today: new Date(), associations: [] }));
  let stepIndex = $state(0);
  let showProblem = $state(false);
  let headingEl = $state<HTMLElement | null>(null);

  const steps = $derived<WizardStepId[]>(wizardSteps(catalogue));
  const step = $derived(steps[stepIndex] ?? 'info');
  const rights = $derived(ownerRights(wizard.associationIds, associations));
  const ownerLabel = $derived(ownerNames(catalogue, wizard.associationIds).join(', '));
  const problem = $derived<WizardProblem | null>(stepProblem(step, wizard, associations));
  const creator = $derived(availableUsers.find((u) => u.id_user === viewerId) ?? null);
  const mayOpen = $derived(creatorMayOpen(wizard, creator, rights.canSeeAll));
  const lines = $derived(summaryLines(wizard, ownerLabel, !mayOpen));
  const isLast = $derived(stepIndex === steps.length - 1);

  const stepTitle: Record<WizardStepId, () => string> = {
    info: () => m.wz_step_info(),
    owner: () => m.wz_step_owner(),
    who: () => m.wz_step_who(),
    summary: () => m.wz_step_summary(),
  };

  /** What a step is about: information text, so it sits behind an (i) pill by the step's heading. */
  const stepHint: Partial<Record<WizardStepId, () => string>> = {
    info: () => m.wz_info_hint(),
    owner: () => m.wz_owner_hint(),
    who: () => m.wz_who_hint(),
  };

  const problemText: Record<WizardProblem, () => string> = {
    name_required: () => m.wz_name_required(),
    owner_not_yours: () => m.wz_problem_owner_not_yours(),
  };

  function toggleAssociation(id: string) {
    console.debug('[album-wizard] association toggled', { id });
    const before = wizard.associationIds;
    wizard = withOwnerToggled(wizard, id, associations);
    applyAudienceDefaults(before);
    showProblem = false;
  }

  /** Add the default audience of every association ticked since `before` to the selection. */
  function applyAudienceDefaults(before: string[]) {
    const next = selectionAfterOwnerChange(
      wizard.selection,
      before,
      wizard.associationIds,
      audienceDefaults,
      getSchoolYear(new Date())
    );
    if (next !== wizard.selection) {
      console.debug('[album-wizard] default audience added', {
        associationIds: wizard.associationIds,
      });
      wizard = { ...wizard, selection: next };
    }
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
        allAssociations?: OwnerChoice[];
        audienceDefaults?: Record<string, AudienceDefault>;
      };
      audienceDefaults = data.audienceDefaults || {};
      availableUsers = data.users || [];
      viewerId = data.viewerId ?? null;
      availableFormations = uniqueFormations(data.formations || []);
      associations = data.associations || [];
      catalogue = data.allAssociations || associations.map((a) => ({ id: a.id, name: a.name }));
      wizard = initialWizardState({
        today: new Date(),
        associations,
      });
      // The first owning association counts as ticked: its default audience is the starting selection.
      applyAudienceDefaults([]);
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
      const body = creationPayload(wizard, associations);
      console.debug('[album-wizard] creating the album', {
        visibility: wizard.visibility,
        associationIds: wizard.associationIds,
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
  variant="page"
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
      <div class="step-title">
        <h3 class="step-heading" tabindex="-1" bind:this={headingEl}>{stepTitle[step]()}</h3>
        {#if stepHint[step]}<InfoTip text={stepHint[step]!()} />{/if}
      </div>

      {#if error}
        <div class="error-message" role="alert">
          <CircleAlert size={20} />
          <p>{error}</p>
        </div>
      {/if}

      {#if step === 'info'}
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
        <AssociationPicker
          choices={catalogue}
          selected={wizard.associationIds}
          disabled={submitting}
          onToggle={toggleAssociation}
        />
      {:else if step === 'who'}
        <AlbumAudience
          bind:visibility={wizard.visibility}
          bind:selection={wizard.selection}
          formations={availableFormations}
          users={availableUsers}
          canPublish={rights.canPublishOutside}
          {ownerLabel}
          disabled={submitting}
          idPrefix="wz"
        />
        <div class="listed-row">
          <label class="listed">
            <input type="checkbox" bind:checked={wizard.listed} disabled={submitting} />
            <span>{m.am_visible_toggle()}</span>
          </label>
          <InfoTip text={m.am_visible_hint()} />
        </div>
      {:else}
        <ul class="facts">
          <li>{m.wz_sum_name({ name: wizard.name.trim() })}</li>
          {#if wizard.date}
            <li>{m.wz_sum_when({ date: formatDate(wizard.date) })}</li>
          {/if}
          {#if wizard.location.trim()}
            <li>{m.wz_sum_where({ location: wizard.location.trim() })}</li>
          {/if}
          {#if wizard.associationIds.length > 0}
            <li>{ownersLine(wizard, catalogue)}</li>
          {/if}
        </ul>
        <h4 class="who-title">{m.wz_sum_who_title()}</h4>
        <ul class="who">
          {#each lines as line (line)}
            <li>{line}</li>
          {/each}
        </ul>
        <p class="hint">{wizard.listed ? m.wz_sum_gallery_shown() : m.wz_sum_gallery_hidden()}</p>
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
  .step-title,
  .listed-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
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
  .form-group label {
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
  .listed {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    font-size: 0.9rem;
    color: var(--text-primary);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.6rem;
    margin-top: 0.5rem;
  }
</style>
