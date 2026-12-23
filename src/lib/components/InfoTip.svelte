<script lang="ts">
  /**
   * The (i) pill: ALL explanatory text of the app lives behind one (owner, 2026-12-23: "Tous les textes
   * d'information doivent etre derriere une pastille (i)"). Put it next to the label or heading it
   * explains, pass the existing message as `text`. Click or tap opens a small popover, a second press,
   * Escape or a press outside closes it. Labels, errors and the question of a dialog are NOT info text.
   *
   * The popover is moved to the nearest open `<dialog>` (else `<body>`): a modal is in the top layer, so
   * `<body>` content would sit under it and be inert, and the dialog is a clipping, transformed box, so
   * the placement is computed against ITS rectangle (`placeInfoTip`) and the popover never leaves it.
   */
  import { tick } from 'svelte';
  import { Info } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { placeInfoTip } from '#lib/popover-position.ts';
  import { keepKeyInside, watchInfoTip } from '#lib/info-tip-events.ts';

  interface Props {
    /** The explanation: an existing Paraglide message, resolved by the caller. */
    text: string;
    /** Accessible name of the pill; defaults to "More information". */
    label?: string;
  }

  let { text, label = m.common_more_info() }: Props = $props();

  const tipId = `info-tip-${Math.random().toString(36).slice(2, 10)}`;
  let open = $state(false);
  /** Hidden until measured and placed, so it never shows at a wrong spot for a frame. */
  let placed = $state(false);
  let trigger = $state<HTMLButtonElement | null>(null);
  let tip = $state<HTMLDivElement | null>(null);
  let box = $state({ left: 0, top: 0, width: 288, maxHeight: 0 });

  /** The element the popover is appended to, and the rectangle it must stay inside. */
  function host(): HTMLElement {
    return trigger?.closest<HTMLElement>('dialog[open]') ?? document.body;
  }

  function place() {
    if (!trigger) return;
    const h = host();
    const bounds =
      h === document.body
        ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
        : h.getBoundingClientRect();
    const p = placeInfoTip(trigger.getBoundingClientRect(), tip?.offsetHeight ?? 0, bounds);
    box = { left: p.left, top: p.top, width: p.width, maxHeight: p.maxHeight };
  }

  /** Moves the popover under its host; its coordinates are then the host's. */
  function mount(node: HTMLElement) {
    host().appendChild(node);
    return { destroy: () => node.remove() };
  }

  async function toggle(e: MouseEvent) {
    // A tile or a label around the pill is clickable itself: the pill is not.
    e.stopPropagation();
    e.preventDefault();
    if (open) {
      close(true);
      return;
    }
    open = true;
    await tick();
    if (!open) return; // closed again before the popover was measured
    place();
    placed = true;
    await tick();
    if (!open) return;
    // A screen reader cannot follow `aria-controls` to a popover far away in the DOM: focus goes to it
    // (and back to the pill on close), which makes it read the text.
    tip?.focus({ preventScroll: true });
  }

  function close(returnFocus: boolean) {
    if (!open) return;
    open = false;
    placed = false;
    if (returnFocus) trigger?.focus();
  }

  $effect(() => {
    if (!open) return;
    return watchInfoTip({
      win: window,
      isInside: (n) => !!n && (!!tip?.contains(n as Node) || !!trigger?.contains(n as Node)),
      isBackdrop: (n) => n instanceof HTMLDialogElement,
      scrollMovesPill: (n) =>
        n === document || n === window || (n instanceof Node && !!trigger && n.contains(trigger)),
      close,
    });
  });
</script>

<button
  bind:this={trigger}
  type="button"
  class="info-pill"
  aria-expanded={open}
  aria-controls={open ? tipId : undefined}
  aria-label={label}
  onclick={toggle}
>
  <Info size={14} aria-hidden="true" />
</button>

{#if open}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <!-- The handler only keeps keys out of the dialog around the popover; it adds no behaviour. -->
  <div
    use:mount
    bind:this={tip}
    id={tipId}
    class="info-popover"
    role="note"
    tabindex="-1"
    onkeydown={keepKeyInside}
    style="left: {box.left}px; top: {box.top}px; width: {box.width}px; max-height: {box.maxHeight}px; visibility: {placed
      ? 'visible'
      : 'hidden'};"
  >
    {text}
  </div>
{/if}

<style>
  /* A 1.5rem pill with a larger invisible hit area (touch target) through the pseudo-element. */
  .info-pill {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 1.5rem;
    height: 1.5rem;
    min-height: 0;
    padding: 0;
    vertical-align: middle;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    cursor: pointer;
  }
  .info-pill::after {
    content: '';
    position: absolute;
    inset: -0.5rem;
  }
  .info-pill:hover,
  .info-pill[aria-expanded='true'] {
    color: var(--text-primary);
    border-color: var(--accent);
  }
  .info-pill:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .info-popover {
    position: fixed;
    z-index: 10100;
    box-sizing: border-box;
    overflow-y: auto;
    padding: 0.625rem 0.75rem;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow);
    color: var(--text-primary);
    font-size: 0.8125rem;
    font-weight: 400;
    line-height: 1.45;
    text-align: left;
    white-space: normal;
  }
  .info-popover:focus {
    outline: none;
  }
</style>
