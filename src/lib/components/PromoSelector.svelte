<script lang="ts">
  /**
   * The promos of an album: the chosen ones as removable chips, and a year picker to add one.
   * Shared by the album editor and the creation wizard; the owner keeps the list and is told every
   * change (`onChange`), so it can note that the promos were chosen by hand.
   */
  import { Plus, X } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { getSchoolYear } from '#lib/promo-utils.ts';

  interface Props {
    promos: number[];
    onChange: (promos: number[]) => void;
    disabled?: boolean;
  }

  let { promos, onChange, disabled = false }: Props = $props();

  const CURRENT_SCHOOL_YEAR = getSchoolYear(new Date());
  const promoYears: number[] = Array.from(
    { length: CURRENT_SCHOOL_YEAR - 1816 + 1 },
    (_, i) => CURRENT_SCHOOL_YEAR - i
  );
  let year = $state(CURRENT_SCHOOL_YEAR);

  function add() {
    if (!promos.includes(year)) {
      onChange([...promos, year].sort((a, b) => a - b));
    }
  }
</script>

<div class="promos">
  <div class="share-title">{m.am_promotions()}</div>
  {#if promos.length > 0}
    <div class="choice-row">
      {#each promos as promo (promo)}
        <button
          type="button"
          class="chip active"
          onclick={() => onChange(promos.filter((p) => p !== promo))}
          aria-label={m.am_remove_promo({ promo })}
          title={m.am_remove_promo({ promo })}
          {disabled}
        >
          <span>{promo}</span>
          <X size={12} aria-hidden="true" />
        </button>
      {/each}
    </div>
  {:else}
    <p class="hint">{m.am_no_promos()}</p>
  {/if}
  <div class="promo-add-row">
    <select bind:value={year} aria-label={m.am_promotions()} {disabled}>
      {#each promoYears as y (y)}
        <option value={y}>{y}</option>
      {/each}
    </select>
    <button
      type="button"
      class="promo-add-btn"
      onclick={add}
      disabled={disabled || promos.includes(year)}
      aria-label={m.am_add_promo_aria()}
      title={promos.includes(year) ? m.am_already_added() : m.am_add_promo_title()}
    >
      <Plus size={18} strokeWidth={2.5} aria-hidden="true" />
    </button>
  </div>
</div>

<style>
  .promos {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
  }
  .share-title {
    color: var(--text-primary);
    font-weight: 600;
    font-size: 0.875rem;
  }
  .hint {
    margin: 0;
    font-size: 0.82rem;
    color: var(--text-secondary);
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
    border: 1px solid var(--accent);
    background: color-mix(in oklab, var(--accent) 20%, var(--bg-secondary));
    color: var(--text-primary);
    font-size: 0.82rem;
    cursor: pointer;
  }
  .promo-add-row {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }
  .promo-add-row select {
    flex: 1;
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    color: var(--text-primary);
    padding: 0.65rem;
    border-radius: var(--radius-sm);
    font-size: 0.9rem;
  }
  .promo-add-row select:focus {
    outline: none;
    border-color: var(--accent);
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
</style>
