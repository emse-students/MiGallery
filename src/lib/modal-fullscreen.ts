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
