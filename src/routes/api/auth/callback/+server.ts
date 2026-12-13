import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { completeOIDCFlow } from '#lib/auth.ts';
import { getSessionToken, setSessionCookie } from '#lib/session.ts';
import { createSession, deleteExpiredSessions, deleteSession } from '#lib/db/sessions.ts';
import { decodeFlow, flowCookieName, FLOW_COOKIE_PATH } from '#lib/auth-flow.ts';

import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('auth-callback');
export const GET: RequestHandler = async ({ cookies, url }) => {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');

  if (!code) {
    log.warn('GET /api/auth/callback: refused 400, missing authorization code');
    throw error(400, 'Missing authorization code');
  }

  if (!state) {
    log.warn('GET /api/auth/callback: refused 400, missing state parameter');
    throw error(400, 'Missing state parameter');
  }

  // The state names this flow's own cookie (#lib/auth-flow.ts): present means this browser
  // started this very flow, whatever other sign-in it started since.
  const flowCookie = flowCookieName(state);
  const flow = flowCookie ? decodeFlow(cookies.get(flowCookie)) : null;
  if (!flowCookie || !flow) {
    log.warn('GET /api/auth/callback: refused 400, no flow of this browser carries that state');
    throw error(400, 'State validation failed');
  }
  // Each flow is used once, whatever its outcome below.
  cookies.delete(flowCookie, { path: FLOW_COOKIE_PATH });
  // Home unless the login carried a destination (validated again when decoded).
  const targetRedirect = flow.returnTo ?? '/';

  let result: Awaited<ReturnType<typeof completeOIDCFlow>>;
  try {
    // Complete OIDC flow
    const callbackUrl = new URL('/api/auth/callback', url.origin);
    result = await completeOIDCFlow(code, callbackUrl.toString(), flow.nonce);
  } catch (e) {
    log.error('Error during authentication:', e);
    throw error(500, 'Authentication error');
  }

  // The identity provider refused the code (forged, expired, replayed), could not be reached, or
  // answered with an ID token issued for another flow (its nonce): the OIDC seam logs the cause. Either way this visitor is not
  // signed in, which is a 401 and not a server fault. Thrown OUTSIDE the try: it was caught by it
  // and answered 500 on every bad code.
  if (!result) {
    // The CAUSE is logged by the OIDC seam at its own level (a refused code is the client's, an
    // unreachable provider the server's); this line is the answer, and a 401 is the client's.
    log.warn('GET /api/auth/callback: refused 401, the sign-in did not complete');
    throw error(401, 'Authentication failed');
  }

  try {
    // Open a server-side session and hand the browser its token. Login is the
    // one moment we are already writing to `sessions`, so purge the dead rows here.
    deleteExpiredSessions();
    // The session this browser held is replaced, so its row goes - in particular a session a
    // Canari handoff opened (`via_handoff`): signing in through MiConnect is the step-up that
    // lifts its mark, and the new row carries none.
    const previous = getSessionToken(cookies);
    if (previous) {
      deleteSession(previous);
    }
    const { token, expiresAt } = createSession(result.dbUser.id_user);
    setSessionCookie(cookies, token, expiresAt);
  } catch (e) {
    log.error('Error during authentication:', e);
    throw error(500, 'Authentication error');
  }

  throw redirect(302, targetRedirect);
};
