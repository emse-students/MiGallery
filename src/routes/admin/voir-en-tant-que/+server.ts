import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/**
 * "Voir en tant que" is a member's page now (`/admin/users/<id>`, or `visitor`): the old address is
 * bookmarked, so it keeps answering, permanently, with the place it moved to. `?u=` carried the choice.
 */
export const GET: RequestHandler = ({ url }) => {
  const wanted = url.searchParams.get('u');
  throw redirect(308, wanted ? `/admin/users/${encodeURIComponent(wanted)}` : '/admin/users');
};
