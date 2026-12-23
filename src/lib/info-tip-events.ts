/**
 * What closes an open (i) popover, as one function over an `EventTarget` so it is tested without a
 * browser (the repo has no DOM test environment). `InfoTip.svelte` passes `window` and DOM predicates.
 */

export interface InfoTipWatch {
  /** Where the capture listeners go (`window` in the page). */
  win: EventTarget;
  /** Whether a node is the pill or the popover. */
  isInside: (node: EventTarget | null) => boolean;
  /** Whether a press landed on a dialog's backdrop (the `<dialog>` element itself). */
  isBackdrop: (node: EventTarget | null) => boolean;
  /** Whether a scroll on `node` moves the pill (an ancestor of it, or the document). */
  scrollMovesPill: (node: EventTarget | null) => boolean;
  close: (returnFocus: boolean) => void;
}

/**
 * Keydown handler of the popover itself. The popover is appended to the `<dialog>`, OUTSIDE the
 * modal's content box whose own keydown handler used to keep keys in: an Enter reaching the dialog
 * would confirm the whole modal (save an album) from an open (i). Every key stays in the popover;
 * Escape never gets here (the capture listener below takes it first).
 */
export function keepKeyInside(e: { stopPropagation: () => void }): void {
  e.stopPropagation();
}

/**
 * Listens for the ways out: Escape (closes ONLY the tip, never the dialog around it, focus back to
 * the pill), a press outside (a press on a dialog backdrop is swallowed, so it closes the tip and
 * not the modal), focus leaving the pill and the popover, a resize, and a scroll that moves the pill.
 * Returns the cleanup that removes every listener.
 */
export function watchInfoTip(w: InfoTipWatch): () => void {
  const onKey = (e: Event) => {
    if ((e as KeyboardEvent).key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    w.close(true);
  };
  const onPointerDown = (e: Event) => {
    if (w.isInside(e.target)) return;
    if (w.isBackdrop(e.target)) e.stopPropagation();
    w.close(false);
  };
  const onFocusOut = (e: Event) => {
    const next = (e as FocusEvent).relatedTarget;
    if (next && !w.isInside(next)) w.close(false);
  };
  const onResize = () => w.close(false);
  const onScroll = (e: Event) => {
    if (w.scrollMovesPill(e.target)) w.close(false);
  };
  w.win.addEventListener('keydown', onKey, true);
  w.win.addEventListener('pointerdown', onPointerDown, true);
  w.win.addEventListener('focusout', onFocusOut, true);
  w.win.addEventListener('resize', onResize);
  w.win.addEventListener('scroll', onScroll, true);
  return () => {
    w.win.removeEventListener('keydown', onKey, true);
    w.win.removeEventListener('pointerdown', onPointerDown, true);
    w.win.removeEventListener('focusout', onFocusOut, true);
    w.win.removeEventListener('resize', onResize);
    w.win.removeEventListener('scroll', onScroll, true);
  };
}
