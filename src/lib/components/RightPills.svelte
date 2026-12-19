<!--
  RightPills.svelte - the rights of an association member as toggle pills: pressed = granted. A pill is
  a real button with `aria-pressed`, so a screen reader says "on" or "off" and the keyboard toggles it.
  A right the viewer cannot change (above the grant ceiling, a change in flight) is disabled, and its
  plain-words help rides as the tooltip.
-->
<script lang="ts">
  import { MEMBER_RIGHTS, type MemberRight } from '#lib/association-rights.ts';
  import { RIGHT_HELP, RIGHT_LABEL } from '#lib/admin/right-labels.ts';

  interface Props {
    /** The rights the member holds. */
    held: (right: MemberRight) => boolean;
    /** True when this viewer cannot toggle `right`. */
    locked?: (right: MemberRight) => boolean;
    onToggle: (right: MemberRight, next: boolean) => void;
  }

  let { held, locked = () => false, onToggle }: Props = $props();
</script>

<ul class="pills">
  {#each MEMBER_RIGHTS as right (right)}
    <li>
      <button
        type="button"
        class="pill"
        class:on={held(right)}
        aria-pressed={held(right)}
        disabled={locked(right)}
        title={RIGHT_HELP[right]()}
        onclick={() => onToggle(right, !held(right))}
      >
        {RIGHT_LABEL[right]()}
      </button>
    </li>
  {/each}
</ul>

<style>
  .pills {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
  /* Stated in full: app.css fills every bare button. */
  .pill {
    display: inline-flex;
    align-items: center;
    min-height: 1.75rem;
    padding: 0 0.5rem;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    font-size: 0.75rem;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }
  .pill.on {
    border-color: color-mix(in oklab, var(--accent) 55%, var(--border));
    background: color-mix(in oklab, var(--accent) 22%, var(--bg-secondary));
    color: var(--text-primary);
  }
  .pill:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
