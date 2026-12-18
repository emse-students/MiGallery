import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '#lib/server/env.ts';
import { requireScope } from '#lib/server/permissions.ts';
import { createLogger } from '#lib/server/logger.ts';
import { assertImmichId } from '#lib/server/immich-id.ts';
import { albumsHolding, requireAssetRead } from '#lib/server/asset-access.ts';
import { assertProxiedDeleteAllowed } from '#lib/server/immich-proxy-allowlist.ts';
import { OUTBOUND_BUDGET_MS, fetchWithAnswerDeadline } from '#lib/server/outbound.ts';

const IMMICH_BASE_URL = env.IMMICH_BASE_URL;
const IMMICH_API_KEY = env.IMMICH_API_KEY ?? '';
const log = createLogger('external-media');

export const GET: RequestHandler = async (event) => {
  // A scoped key reads a photo of an album its scope names: requireAssetRead judges that.
  const auth = await requireScope(event, 'read', { allowScopedKey: true });
  const id = assertImmichId(event.params.id, 'asset');
  await requireAssetRead(event, auth, id);
  if (!IMMICH_BASE_URL) {
    throw error(500, 'IMMICH_BASE_URL not configured');
  }

  // Streamed straight to the caller below, so the budget covers the answer only.
  const res = await fetchWithAnswerDeadline(`${IMMICH_BASE_URL}/api/assets/${id}/thumbnail`, {
    headers: { 'x-api-key': IMMICH_API_KEY },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => res.statusText);
    log.error('external media: Immich refused the thumbnail', { status: res.status, body: txt });
    return new Response(JSON.stringify({ error: 'Upstream error' }), {
      status: res.status,
      headers: { 'content-type': 'application/json' },
    });
  }

  const headersOut = new Headers();
  const ct = res.headers.get('content-type') || 'application/octet-stream';
  headersOut.set('content-type', ct);
  const safe = ['etag', 'cache-control', 'expires', 'content-length'];
  for (const h of safe) {
    const v = res.headers.get(h);
    if (v) {
      headersOut.set(h, v);
    }
  }

  return new Response(res.body, { status: res.status, headers: headersOut });
};

export const DELETE: RequestHandler = async (event) => {
  const auth = await requireScope(event, 'write');
  const id = assertImmichId(event.params.id, 'asset');
  // A key holding `write` deletes, as before. A SESSION follows the one rule the proxy applies to a
  // deletion: staff, or the member who uploaded the photo.
  if (!auth.viaApiKey) {
    await assertProxiedDeleteAllowed(auth, { ids: [id] }, (assetId) =>
      albumsHolding(event.fetch, assetId)
    );
  }
  if (!IMMICH_BASE_URL) {
    throw error(500, 'IMMICH_BASE_URL not configured');
  }

  const res = await fetch(`${IMMICH_BASE_URL}/api/assets/${id}`, {
    signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
    method: 'DELETE',
    headers: { 'x-api-key': IMMICH_API_KEY },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => res.statusText);
    log.error('external media: Immich refused the delete', { status: res.status, body: txt });
    return new Response(JSON.stringify({ error: 'Delete failed' }), {
      status: res.status,
      headers: { 'content-type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};
