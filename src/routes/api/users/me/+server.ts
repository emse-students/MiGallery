import { json, isHttpError } from '@sveltejs/kit';
import { internalErrorResponse } from '#lib/server/route-errors.ts';
import type { RequestHandler } from '@sveltejs/kit';
import { getDatabase } from '#lib/db/database.ts';
import { requireSession } from '#lib/server/permissions.ts';
import { clearSessionCookie } from '#lib/session.ts';
import { deleteUserAccount } from '#lib/server/face-erasure.ts';
import { isImpersonating } from '#lib/server/auth.ts';
import { LastAdminError } from '#lib/server/admin-floor.ts';

import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('users-me');

/**
 * GET /api/users/me
 * Fetches the information of the logged-in user
 *
 * Note: This endpoint requires an active session (not API key)
 * because it identifies the user via their login session.
 */
export const GET: RequestHandler = async (event) => {
  try {
    const user = await requireSession(event);
    const db = getDatabase();

    const userData = db
      .prepare(
        `SELECT
					id_user,
					name,
					first_name,
					last_name,
					photos_id,
					role,
					promo
				FROM users WHERE id_user = ?`
      )
      .get(user.id_user);

    if (!userData) {
      return json({ error: 'User not found' }, { status: 404 });
    }

    return json({ success: true, user: userData });
  } catch (e) {
    if (isHttpError(e)) {
      throw e;
    }
    const err = e as Error;
    log.error('GET /api/users/me error', err);
    return internalErrorResponse('/api/users/me', err);
  }
};

/**
 * DELETE /api/users/me
 * Deletes the account of the logged-in user
 *
 * This action is irreversible and deletes all data associated with the user.
 * Refused with 409 when the user is the last administrator (admin-floor.ts).
 * Note: This endpoint requires an active session (not API key) for security reasons.
 */
export const DELETE: RequestHandler = async (event) => {
  const { cookies } = event;

  try {
    const user = await requireSession(event);
    // Irreversible: an admin "acting as" the member cannot delete the account for them.
    if (isImpersonating(event)) {
      log.warn('account deletion refused while impersonating');
      return json({ error: 'Not allowed while impersonating' }, { status: 403 });
    }
    const db = getDatabase();

    // Face data, grants and the audit log's mentions go with the row (face-erasure.ts).
    if (!deleteUserAccount(db, user.id_user)) {
      return json({ error: 'Failed to delete user' }, { status: 500 });
    }

    // The sessions of a deleted account go with it through the FK cascade;
    // only this browser's now-dangling cookie is left to clear.
    clearSessionCookie(cookies);

    return json({ success: true, message: 'Account deleted successfully' });
  } catch (e) {
    if (isHttpError(e)) {
      throw e;
    }
    if (e instanceof LastAdminError) {
      return json({ error: e.message }, { status: 409 });
    }
    const err = e as Error;
    log.error('DELETE /api/users/me error', err);
    return internalErrorResponse('/api/users/me', err);
  }
};
