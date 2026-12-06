import { json } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { getDatabase } from '#lib/db/database.ts';
import { getFaceDatabase } from '#lib/db/face-database.ts';
import { listCandidates } from '#lib/server/avatar-candidates.ts';
import { requireCandidatesAccess } from '#lib/server/avatar-candidates-access.ts';

/**
 * GET /api/users/[id]/avatar-candidates
 * The photos member `id` may choose their Canari avatar among: `{ photos: [{ asset_id, face: { x,
 * y, w, h } }] }`, the face as fractions (0..1) of the image. Their visible face matches only,
 * confirmed first, at most 60; `[]` when there is none. A server key or the member's own session
 * ({@link requireCandidatesAccess}).
 */
export const GET: RequestHandler = async (event) => {
  const id = event.params.id ?? '';
  await requireCandidatesAccess(event, id);
  const photos = listCandidates(getDatabase(), getFaceDatabase(), id);
  return json({ photos }, { headers: { 'Cache-Control': 'private, no-store' } });
};
