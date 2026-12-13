/**
 * The route classes a framework migration can break, asserted against the BUILT server with the
 * Host header production sends. Each of these answered correctly or wrongly with a green build
 * on Sky (an external `redirect()` with no allowlist returned 500 on /auth/login), so the answer
 * is read from the running process rather than inferred from the code.
 */
import { describe, it, expect } from 'vitest';

const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:3000';
const PUBLIC_HOST = 'gallery.mitv.fr';
const get = (path: string, init: RequestInit = {}) =>
  fetch(`${API_BASE_URL}${path}`, {
    redirect: 'manual',
    ...init,
    headers: { Host: PUBLIC_HOST, ...(init.headers as Record<string, string>) },
  });

/** Starts a sign-in: its state, and the `name=value` of the cookie the login set for it. */
async function startFlow(): Promise<{ state: string; cookie: string }> {
  const response = await get('/api/auth/login');
  const state = new URL(response.headers.get('location') ?? '').searchParams.get('state') ?? '';
  const setCookie = response.headers
    .getSetCookie()
    .find((c) => c.startsWith(`__oidc_flow_${state}=`));
  return { state, cookie: (setCookie ?? '').split(';')[0] };
}

describe('sign-in', () => {
  it('redirects to the issuer with the public redirect_uri and Secure HttpOnly state cookies', async () => {
    const response = await get('/api/auth/login');

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') ?? '');
    // The run's fake provider (scripts/test-with-server.mjs).
    expect(location.origin).toBe(new URL(process.env.MICONNECT_ISSUER ?? '').origin);
    expect(location.searchParams.get('redirect_uri')).toBe(
      `https://${PUBLIC_HOST}/api/auth/callback`
    );
    // One cookie for this flow, named by its state, scoped to the callback (#lib/auth-flow.ts).
    const state = location.searchParams.get('state') ?? '';
    const cookie = response.headers
      .getSetCookie()
      .find((c) => c.startsWith(`__oidc_flow_${state}=`));
    expect(cookie, 'flow cookie').toBeDefined();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/Path=\/api\/auth\/callback/i);
  });

  it('answers a clean 4xx to a callback it cannot trust, never a 500', async () => {
    const a = await startFlow();
    // A state this browser never started: its cookie is not there.
    const forged = await get(`/api/auth/callback?code=x&state=${'f'.repeat(43)}`, {
      headers: { Cookie: a.cookie },
    });
    expect(forged.status).toBe(400);

    const noCode = await get('/api/auth/callback');
    expect(noCode.status).toBe(400);

    // The state names its flow, the identity provider (an unresolvable name here) refuses.
    const refused = await get(`/api/auth/callback?code=forged&state=${a.state}`, {
      headers: { Cookie: a.cookie },
    });
    expect(refused.status).toBe(401);
  });

  it('completes two sign-ins started side by side, each on its own state (R8)', async () => {
    // Two tabs: the second login no longer overwrites the first one's state, so BOTH callbacks
    // get past the state check (401 = the fake provider refused the code, i.e. the state passed).
    const first = await startFlow();
    const second = await startFlow();
    const both = `${first.cookie}; ${second.cookie}`;
    const firstBack = await get(`/api/auth/callback?code=forged&state=${first.state}`, {
      headers: { Cookie: both },
    });
    const secondBack = await get(`/api/auth/callback?code=forged&state=${second.state}`, {
      headers: { Cookie: both },
    });
    expect(firstBack.status).toBe(401);
    expect(secondBack.status).toBe(401);
  });

  it('logs out with a redirect home and clears the session cookie', async () => {
    const response = await get('/api/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/');
    expect(response.headers.getSetCookie().join(';')).toMatch(/migallery_session=;/);
  });
});

describe('public and guarded routes', () => {
  it('serves a public page and redirects a guarded one to the sign-in', async () => {
    expect((await get('/cgu')).status).toBe(200);

    const guarded = await get('/albums');
    expect(guarded.status).toBe(303);
    expect(guarded.headers.get('location')).toContain('redirectTo=%2Falbums');
  });

  it('refuses an unsigned or wrongly signed avatar, and an unkeyed presence lookup, without a 500', async () => {
    expect((await get('/api/users/abc/avatar')).status).toBe(401);
    expect((await get('/api/users/abc/avatar?sig=deadbeef')).status).toBe(403);
    expect((await get('/api/users/avatar-presence?ids=a,b')).status).toBe(401);
  });

  it('refuses the Immich proxy and a keyed API route with a bogus key', async () => {
    expect((await get('/api/immich/assets/x/thumbnail')).status).toBe(401);
    expect(
      (await get('/api/immich/assets/x/thumbnail', { headers: { 'x-api-key': 'bogus' } })).status
    ).toBe(403);
    expect((await get('/api/albums', { headers: { 'x-api-key': 'bogus' } })).status).toBe(403);
  });
});
