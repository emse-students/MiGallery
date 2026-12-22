<script lang="ts">
  import { m } from '#lib/paraglide/messages.js';
  import type { OwnerChoice } from '#lib/album-owner-field.ts';

  /**
   * The "Associations" field: every association as a chip, the owning ones pressed. Shared by the
   * creation wizard and the album editor; the rules (never unticking the last one) are in
   * `#lib/album-owner-field.ts`, this only draws them. The last ticked chip is disabled so the
   * screen says why it cannot go.
   */
  interface Props {
    choices: OwnerChoice[];
    selected: string[];
    disabled?: boolean;
    onToggle: (id: string) => void;
  }
  let { choices, selected, disabled = false, onToggle }: Props = $props();
</script>

<div class="choice-row" role="group" aria-label={m.owners_field_aria()} data-testid="owner-field">
  {#each choices as c (c.id)}
    <button
      type="button"
      class="chip"
      class:active={selected.includes(c.id)}
      aria-pressed={selected.includes(c.id)}
      disabled={disabled || (selected.length === 1 && selected[0] === c.id)}
      data-testid="owner-chip"
      onclick={() => onToggle(c.id)}
    >
      {c.name}
    </button>
  {/each}
</div>

<style>
  .choice-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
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
  .chip:disabled {
    cursor: not-allowed;
    opacity: 0.75;
  }
</style>
