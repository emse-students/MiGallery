import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/**
 * "Santé du serveur" is a section of the database page now: the old address is bookmarked, so it
 * keeps answering, permanently, with the place it moved to.
 */
export const GET: RequestHandler = () => {
  throw redirect(308, '/admin/database');
};
