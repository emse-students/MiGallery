/**
 * One sign-in flow in flight: what `/api/auth/login` parks for its callback.
 *
 * Each flow has its OWN cookie, named after its `state`. With one shared `__oidc_state` cookie, a
 * second sign-in started before the first came back (two tabs, a double tap on "Se connecter")
 * overwrote the first one's state, and the first callback ended on a bare "State validation
 * failed" page (R8 of docs/wiki/responsive-readings.md). The state in the callback URL now NAMES
 * the cookie that must hold it, so any number of flows complete side by side.
 *
 * The cookie is scoped to the callback path: nothing else ever sends it.
 */
import { safeRedirectTarget } from '#lib/auth-redirect.ts';

/** The prefix of a flow cookie; the flow's state completes the name. */
export const FLOW_COOKIE_PREFIX = '__oidc_flow_';

/** The only path that reads a flow cookie. */
export const FLOW_COOKIE_PATH = '/api/auth/callback';

/** How long a flow may take, in seconds: the round trip through the identity provider. */
export const FLOW_MAX_AGE = 600;

/** What a flow carries across the round trip. */
export interface AuthFlow {
  /** The nonce sent with the authorization request. */
  nonce: string;
  /** The in-app page to land on, already validated; null for the home page. */
  returnTo: string | null;
}

/** A state as the login writes it: base64url, which is also a valid cookie-name alphabet. */
const STATE_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * The cookie name for a state, or null when the value cannot be one of ours. The callback's state
 * is browser input: only a value the login could have written may name a cookie.
 */
export function flowCookieName(state: string | null | undefined): string | null {
  if (!state || !STATE_SHAPE.test(state)) return null;
  return `${FLOW_COOKIE_PREFIX}${state}`;
}

/** The cookie value for a flow. */
export function encodeFlow(flow: AuthFlow): string {
  return Buffer.from(JSON.stringify(flow), 'utf8').toString('base64url');
}

/**
 * The flow a cookie value holds, or null when it is not one. The return target is validated
 * again: the cookie is as much browser input as the query parameter that filled it.
 */
export function decodeFlow(raw: string | null | undefined): AuthFlow | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const { nonce, returnTo } = parsed as Record<string, unknown>;
    if (typeof nonce !== 'string' || nonce === '') return null;
    return {
      nonce,
      returnTo: typeof returnTo === 'string' ? safeRedirectTarget(returnTo) : null,
    };
  } catch {
    return null;
  }
}

/**
 * Whether an ID token's claims were issued for THIS flow: their `nonce` equals the one the flow
 * sent. The state ties the callback to the browser that started the flow, but not the CODE: an
 * attacker who starts a flow of their own and pastes a victim's stolen code into its callback
 * passes the state check. That code carries the victim's nonce, which no cookie of the attacker
 * holds. A token with no nonce is refused too: MiConnect (authentik) copies the nonce of the
 * authorization request into the ID token, so a missing one is not an answer this flow can get.
 */
export function nonceMatches(claims: Record<string, unknown> | null, expected: string): boolean {
  return expected !== '' && typeof claims?.nonce === 'string' && claims.nonce === expected;
}
