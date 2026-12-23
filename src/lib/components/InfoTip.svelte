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

  interface Props {
    /** The explanation: an existing Paraglide message, resolved by the caller. */
    text: string;
    /** Accessible name of the pill; defaults to "More information". */
    label?: string;
  }

  let { text, label = m.common_more_info() }: Props = $props();

  const tipId = `info-tip-${Math.random().toString(36).slice(2, 10)}`;
  let open = $state(false);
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
    const h = host();
    console.debug('[info-tip] opened', { id: tipId, inDialog: h !== document.body });
    h.appendChild(node);
    return { destroy: () => node.remove() };
  }

  async function toggle(e: MouseEvent) {
    // A tile or a label around the pill is clickable itself: the pill is not.
    e.stopPropagation();
    e.preventDefault();
    open = !open;
    if (!open) return;
    place();
    await tick();
    place();
  }

  function close(returnFocus: boolean) {
    if (!open) return;
    console.debug('[info-tip] closed', { id: tipId, returnFocus });
    open = false;
    if (returnFocus) trigger?.focus();
  }

  $effect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // The tip's key, not the enclosing dialog's (Escape would close the whole modal).
      e.preventDefault();
      e.stopPropagation();
      close(true);
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (tip?.contains(target) || trigger?.contains(target)) return;
      close(false);
    };
    const onViewportChange = (e: Event) => {
      if (e.target instanceof Node && tip?.contains(e.target)) return;
      close(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  });
</script>

<button
  bind:this={trigger}
  type="button"
  class="info-pill"
  aria-expanded={open}
  aria-controls={open ? tipId : undefined}
  aria-label={label}
  title={label}
  onclick={toggle}
>
  <Info size={14} aria-hidden="true" />
</button>

{#if open}
  <div
    use:mount
    bind:this={tip}
    id={tipId}
    class="info-popover"
    role="note"
    style="left: {box.left}px; top: {box.top}px; width: {box.width}px; max-height: {box.maxHeight}px;"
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
</style>
