/**
 * The pure half of the full-screen modal rule (docs/wiki/ui-redesign.md, "Full screen on a phone"):
 * a modal that holds a form or long content is a `page` variant, a centered dialog on a desktop and
 * a full-screen page on a phone-width viewport; a short confirmation stays a `dialog`. Kept out of
 * `Modal.svelte` so the rule and the history test are unit-tested without a browser.
 */

/** How a modal presents itself (see the module comment). */
export type ModalVariant = 'dialog' | 'page';

/** The viewport that counts as a phone: the same 640px breakpoint the dialog's own CSS already uses. */
export const PHONE_QUERY = '(max-width: 640px)';

/**
 * Whether a history entry's state is the one THIS modal pushed. The full-screen page is open exactly
 * while its entry is current: once the back gesture pops it, the state no longer names the token and
 * the page closes. A foreign state (another modal's token, none at all) is never ours.
 */
export function historyEntryIsOurs(state: unknown, token: string): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    (state as { modalPage?: unknown }).modalPage === token
  );
}

/** Whether a modal of `variant` is a full-screen page on a viewport that is (not) phone-wide. */
export function isFullScreen(variant: ModalVariant, phone: boolean): boolean {
  return variant === 'page' && phone;
}

/**
 * Whether a navigation must first release the modal's history entry. A page modal left open by a
 * `goto` (the creation wizard going to the new album) would otherwise leave its entry under the
 * destination, and Back from there would land on the same screen twice. A popstate is the user
 * already popping it, and a document unload takes the stack with it.
 */
export function navigationNeedsRelease(input: {
  pushed: boolean;
  navigationType: string;
  willUnload: boolean;
  state: unknown;
  token: string;
}): boolean {
  return (
    input.pushed &&
    input.navigationType !== 'popstate' &&
    !input.willUnload &&
    historyEntryIsOurs(input.state, input.token)
  );
}

/** What `handOffNavigation` needs from the browser and the router (injected, so a test mocks them). */
export interface HandOffEnv {
  /** Whether this modal's entry was pushed and is not yet released. */
  pushed: boolean;
  token: string;
  /** `history.state` now. */
  state: unknown;
  back: () => void;
  /** Run `callback` once, at the next popstate. */
  afterNextPop: (callback: () => void) => void;
  goto: (url: URL) => Promise<unknown>;
  debug: (message: string, fields?: unknown) => void;
  warn: (message: string, fields?: unknown) => void;
}

/** The part of SvelteKit's `Navigation` the hand-off reads. */
export interface HandOffNavigation {
  to: { url: URL } | null;
  type: string;
  willUnload: boolean;
  cancel: () => void;
}

/**
 * The hand-off of a navigation that starts under an open page modal: cancel it, pop the modal's
 * entry (`back`), and replay the navigation ONCE after that pop, so the destination does not sit on
 * a stale entry. Returns true when it took the navigation over (the caller then forgets its entry),
 * false when it left it alone (not ours, a popstate, an unload, no destination).
 *
 * The replay is BARE (`goto(url)`): SvelteKit's `beforeNavigate` exposes no `replaceState`,
 * `noScroll`, `keepFocus` or `state` of the cancelled call, so none can be carried; the only caller
 * that navigates under a page modal today is the wizard's plain `goto`.
 * Known limitation: two page modals open at once are not supported (each owns one entry; the
 * inner one closes first, and only the top entry is ever released by a navigation).
 */
export function handOffNavigation(nav: HandOffNavigation, env: HandOffEnv): boolean {
  if (
    !nav.to ||
    !navigationNeedsRelease({
      pushed: env.pushed,
      navigationType: nav.type,
      willUnload: nav.willUnload,
      state: env.state,
      token: env.token,
    })
  ) {
    return false;
  }
  const target = nav.to.url;
  env.debug('[modal] navigation while open: releasing the entry first', { to: target.pathname });
  nav.cancel();
  env.afterNextPop(() => {
    env.goto(target).catch((e: unknown) => {
      env.warn('[modal] the replayed navigation failed', {
        to: target.pathname,
        error: (e as Error).message,
      });
    });
  });
  env.back();
  return true;
}
