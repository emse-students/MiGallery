import { error } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { getDatabase } from '#lib/db/database.ts';
import { getFaceDatabase } from '#lib/db/face-database.ts';
import { candidateImage } from '#lib/server/avatar-candidates.ts';
import { requireCandidatesAccess } from '#lib/server/avatar-candidates-access.ts';

/**
 * GET /api/users/[id]/avatar-candidates/[asset]/image?size=thumbnail|preview
 * The photo itself, only while it is a visible match of member `id` (404 otherwise, whatever the
 * reason). `private, no-store`: a face is never kept by a cache.
 */
export const GET: RequestHandler = async (event) => {
  const id = event.params.id ?? '';
  await requireCandidatesAccess(event, id);
  const size = event.url.searchParams.get('size') === 'preview' ? 'preview' : 'thumbnail';
  const out = await candidateImage(
    getDatabase(),
    getFaceDatabase(),
    id,
    event.params.asset ?? '',
    size,
    event.fetch
  );
  if (out.ok) {
    return new Response(new Uint8Array(out.buffer), {
      headers: { 'Content-Type': out.contentType, 'Cache-Control': 'private, no-store' },
    });
  }
  if (out.reason === 'busy') {
    return new Response(null, { status: 503, headers: { 'Retry-After': '2' } });
  }
  return error(out.reason === 'notfound' ? 404 : 500, 'Photo not available');
};
