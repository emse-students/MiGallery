import { error } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { getDatabase } from '#lib/db/database.ts';
import { getFaceDatabase } from '#lib/db/face-database.ts';
import { candidateFace, cropCandidate } from '#lib/server/avatar-candidates.ts';
import { requireCandidatesAccess } from '#lib/server/avatar-candidates-access.ts';

/** A per-mille query value, or NaN when it is not a plain integer. */
const permille = (v: string | null): number =>
  v !== null && /^\d{1,4}$/.test(v) ? Number(v) : NaN;

/**
 * GET /api/users/[id]/avatar-crop?asset=<id>&x=<int>&y=<int>&s=<int>
 * The 320 px WebP square Canari shows as member `id`'s avatar: left = x/1000 of the width, top =
 * y/1000 of the height, side = s/1000 of the shorter side of the preview. 404 when the photo is
 * not a visible match of the member (rejected, given away, withdrawn, gone from Immich); 422 when
 * the square leaves the photo or leaves the member's face out; 503 + Retry-After when the image
 * pool is full. ETag `"<asset>:<x>:<y>:<s>"`, honoured (304) ONLY after the visibility check, so a
 * photo that left the member can never be confirmed as unchanged.
 */
export const GET: RequestHandler = async (event) => {
  const id = event.params.id ?? '';
  await requireCandidatesAccess(event, id);
  const params = event.url.searchParams;
  const asset = params.get('asset') ?? '';
  const x = permille(params.get('x'));
  const y = permille(params.get('y'));
  const s = permille(params.get('s'));
  if (!asset || [x, y, s].some(Number.isNaN)) {
    return error(400, 'asset, x, y and s are required');
  }
  const db = getDatabase();
  const faceDb = getFaceDatabase();
  const etag = `"${asset}:${x}:${y}:${s}"`;
  const headers = { ETag: etag, 'Cache-Control': 'private, no-cache' };
  if (event.request.headers.get('if-none-match') === etag) {
    if (!candidateFace(db, faceDb, id, asset)) {
      return error(404, 'Photo not available');
    }
    return new Response(null, { status: 304, headers });
  }
  const out = await cropCandidate(db, faceDb, id, asset, x, y, s, event.fetch);
  if (out.ok) {
    return new Response(new Uint8Array(out.buffer), {
      headers: { ...headers, 'Content-Type': out.contentType },
    });
  }
  if (out.reason === 'busy') {
    return new Response(null, { status: 503, headers: { 'Retry-After': '2' } });
  }
  if (out.reason === 'invalid') return error(422, 'The square must hold the whole face');
  return error(out.reason === 'notfound' ? 404 : 500, 'Photo not available');
};
