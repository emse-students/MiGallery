import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { generateAuthorizationUrl, getIssuerOrigin } from '#lib/auth.ts';
import { randomBytes } from 'crypto';
import { REDIRECT_PARAM, safeRedirectTarget } from '#lib/auth-redirect.ts';
import { encodeFlow, flowCookieName, FLOW_COOKIE_PATH, FLOW_MAX_AGE } from '#lib/auth-flow.ts';

import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('auth-login');

function generateRandomString(length: number): string {
  return randomBytes(length).toString('base64url');
}

export const GET: RequestHandler = ({ cookies, url }) => {
  let authUrl: string;
  let issuerOrigin: string;

  try {
    // Generate state and nonce
    const state = generateRandomString(32);
    const nonce = generateRandomString(32);

    // This flow's own cookie, named by its state, with its nonce and the page the visitor was
    // after: another sign-in started meanwhile writes ITS cookie and leaves this one alone
    // (#lib/auth-flow.ts). The name is built from a state we generated, so it is never null.
    const returnTo = safeRedirectTarget(url.searchParams.get(REDIRECT_PARAM));
    cookies.set(flowCookieName(state) as string, encodeFlow({ nonce, returnTo }), {
      path: FLOW_COOKIE_PATH,
      maxAge: FLOW_MAX_AGE,
      sameSite: 'lax',
      secure: true,
      httpOnly: true,
    });
    log.debug('sign-in flow started', { returnTo: returnTo ?? '/' });

    // Determine redirect URI
    const callbackUrl = new URL('/api/auth/callback', url.origin);
    authUrl = generateAuthorizationUrl(callbackUrl.toString(), state, nonce);
    issuerOrigin = getIssuerOrigin();
  } catch (e) {
    log.error('Error:', e);
    throw error(500, 'Login failed');
  }

  throw redirect(302, authUrl, { external: [issuerOrigin] });
};
