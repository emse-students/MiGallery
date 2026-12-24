<script lang="ts">
  /**
   * The DEFAULT AUDIENCE of ONE association, on the platform admin's "Associations" page: the
   * formations its albums are usually shown to and the ROLLING promo window ("promo N to N-3", N the
   * newest promo on campus). The album wizard and editor add these lines to the selection when the
   * association is ticked; they stay ordinary rows the person can remove. The rules are
   * `#lib/association-audience.ts`; the write goes through `PUT /api/admin/associations/[id]/audience`.
   */
  import { refreshAll } from '$app/navigation';
  import { m } from '#lib/paraglide/messages.js';
  import { toast } from '#lib/toast.ts';
  import InfoTip from './InfoTip.svelte';
  import { getSchoolYear } from '#lib/promo-utils.ts';
  import { PROMO_BACK_MAX, promoWindow, type AudienceDefault } from '#lib/association-audience.ts';

  interface Props {
    association: { id: string; name: string };
    /** What is stored (the empty default when none). */
    audience: AudienceDefault;
    /** The formations the picker offers. */
    formations: string[];
  }

  let { association, audience, formations }: Props = $props();

  // The editor starts from what is stored; the page re-keys the component per association.
  // svelte-ignore state_referenced_locally
  let picked = $state<string[]>([...audience.formations]);
  // svelte-ignore state_referenced_locally
  let promoBack = $state(audience.promoBack);
  let busy = $state(false);

  const schoolYear = getSchoolYear(new Date());
  const backChoices = Array.from({ length: PROMO_BACK_MAX + 1 }, (_, i) => i);
  const years = $derived(promoWindow(schoolYear, promoBack));
  /** Formations stored but no longer offered stay listed, so saving never drops one unseen. */
  const offered = $derived([
    ...formations,
    ...audience.formations.filter((f) => !formations.includes(f)),
  ]);
  const dirty = $derived(
    promoBack !== audience.promoBack ||
      picked.length !== audience.formations.length ||
      picked.some((f) => !audience.formations.includes(f))
  );

  function toggle(formation: string) {
    console.debug('[audience-default] formation toggled', { formation });
    picked = picked.includes(formation)
      ? picked.filter((f) => f !== formation)
      : [...picked, formation];
  }

  /** The sentence of a refusal, worded from its CODE (the route never sends prose). */
  function refusalText(code: string | undefined, status: number): string {
    if (code === 'audience-invalid') return m.aud_def_err_invalid();
    if (code === 'association-unknown') return m.aud_def_err_unknown();
    return m.common_fail_detail({ error: code || `HTTP ${status}` });
  }

  async function save() {
    console.debug('[audience-default] saving', { association: association.id, promoBack });
    busy = true;
    try {
      const res = await fetch(
        `/api/admin/associations/${encodeURIComponent(association.id)}/audience`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ formations: picked, promoBack }),
        }
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        console.warn('[audience-default] save refused', res.status, err.error);
        toast.error(refusalText(err.error, res.status));
        return;
      }
      toast.success(m.aud_def_saved({ name: association.name }));
      await refreshAll();
    } catch (e) {
      console.warn('[audience-default] save failed', (e as Error).message);
      toast.error(m.common_fail_detail({ error: (e as Error).message }));
    } finally {
      busy = false;
    }
  }
</script>

<section class="audience" data-testid="audience-default">
  <div class="title-row">
    <h3>{m.aud_def_title({ name: association.name })}</h3>
    <InfoTip text={m.aud_def_hint()} />
  </div>

  <div class="field-block">
    <div class="label">{m.aud_def_formations()}</div>
    <div class="choice-row" role="group" aria-label={m.aud_def_formations()}>
      {#each offered as formation (formation)}
        <button
          type="button"
          class="chip"
          class:active={picked.includes(formation)}
          aria-pressed={picked.includes(formation)}
          disabled={busy}
          onclick={() => toggle(formation)}
        >
          {formation}
        </button>
      {/each}
    </div>
  </div>

  <div class="field-block">
    <label class="label" for="audPromoBack">{m.aud_def_window()}</label>
    <select id="audPromoBack" class="field" bind:value={promoBack} disabled={busy}>
      {#each backChoices as back (back)}
        <option value={back}>
          {back === 0 ? m.aud_def_window_only() : m.aud_def_window_option({ back })}
        </option>
      {/each}
    </select>
    <p class="hint">
      {m.aud_def_today({ newest: schoolYear, oldest: years[0] })}
    </p>
  </div>

  <div class="actions">
    <button type="button" class="btn primary" disabled={busy || !dirty} onclick={save}>
      {m.common_save()}
    </button>
  </div>
</section>

<style>
  .audience {
    margin-top: 1.5rem;
    display: grid;
    gap: 1rem;
  }
  .title-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .title-row h3 {
    margin: 0;
  }
  .field-block {
    display: grid;
    gap: 0.4rem;
  }
  .label {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .choice-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  /* Stated in full: app.css fills every bare button. */
  .chip {
    display: inline-flex;
    align-items: center;
    min-height: 2.25rem;
    padding: 0.4rem 0.75rem;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-size: 0.85rem;
    cursor: pointer;
  }
  .chip.active {
    border-color: var(--accent);
    background: color-mix(in oklab, var(--accent) 20%, var(--bg-secondary));
  }
  .field {
    max-width: 22rem;
    padding: 0.6rem 0.9rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--text-primary);
  }
  .hint {
    margin: 0;
    font-size: 0.85rem;
    color: var(--text-secondary);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
  }
</style>
