import { json } from '@sveltejs/kit';
import { internalErrorResponse } from '#lib/server/route-errors.ts';
import type { RequestHandler } from '@sveltejs/kit';
import { getDatabase } from '#lib/db/database.ts';
import { requireSession } from '#lib/server/permissions.ts';
import { isImpersonating } from '#lib/server/auth.ts';

import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('users-me-photo-access');
interface PhotoAccessPermission {
  authorized_id: string;
  authorized_name: string;
  authorized_first_name: string | null;
  authorized_last_name: string | null;
  authorized_promo: number | null;
  authorized_formation: string | null;
  created_at: string;
}

interface UserBasic {
  id_user: string;
  name: string;
  first_name: string | null;
  last_name: string | null;
}

/**
 * GET /api/users/me/photo-access
 * Fetches the list of people authorized to view my photos
 */
export const GET: RequestHandler = async (event) => {
  const user = await requireSession(event);

  try {
    const db = getDatabase();

    const permissions = db
      .prepare(
        `SELECT
					p.authorized_id,
					u.name as authorized_name,
					u.first_name as authorized_first_name,
					u.last_name as authorized_last_name,
					u.promo as authorized_promo,
					u.formation as authorized_formation,
					p.created_at
				FROM photo_access_permissions p
				JOIN users u ON u.id_user = p.authorized_id
				WHERE p.owner_id = ?
				ORDER BY u.name, u.first_name`
      )
      .all(user.id_user) as PhotoAccessPermission[];

    return json({ success: true, permissions });
  } catch (e) {
    const err = e as Error;
    log.error('GET /api/users/me/photo-access error', err);
    return internalErrorResponse('/api/users/me/photo-access', err);
  }
};

/**
 * POST /api/users/me/photo-access
 * Grants permission for a user to view my photos
 *
 * Body:
 * - user_id: string (complete MiGallery user identifier, provided by the OIDC system)
 *
 * NOTE: MiGallery user identifiers are complete IDs (UUID-like) provided by the OIDC authentication service.
 * They are not in the "firstname.lastname" format - use the complete ID displayed in the user's profile.
 */
export const POST: RequestHandler = async (event) => {
  const user = await requireSession(event);
  // A grant of the member's face photos is the member's own consent: an admin acting as them must not give or take it.
  if (isImpersonating(event)) {
    return json({ error: 'Not allowed while impersonating' }, { status: 403 });
  }

  try {
    const db = getDatabase();
    const body = (await event.request.json()) as { user_id?: string };

    if (!body.user_id || typeof body.user_id !== 'string') {
      return json({ error: 'user_id is required' }, { status: 400 });
    }

    const authorizedId = body.user_id.trim();

    if (authorizedId === user.id_user) {
      return json({ error: 'You cannot grant access to yourself' }, { status: 400 });
    }

    const targetUser = db
      .prepare('SELECT id_user, name, first_name, last_name FROM users WHERE id_user = ?')
      .get(authorizedId) as UserBasic | undefined;

    if (!targetUser) {
      return json(
        {
          error:
            "User not found. Please check the MiGallery user ID (available on the person's profile).",
        },
        { status: 404 }
      );
    }

    db.prepare(
      'INSERT OR IGNORE INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?)'
    ).run(user.id_user, authorizedId);

    return json({
      success: true,
      message: `${targetUser.name} peut maintenant voir vos photos`,
      user: targetUser,
    });
  } catch (e) {
    const err = e as Error;
    log.error('POST /api/users/me/photo-access error', err);
    return internalErrorResponse('/api/users/me/photo-access', err);
  }
};

/**
 * DELETE /api/users/me/photo-access
 * Revokes permission for a user to view my photos
 *
 * Body:
 * - user_id: string (the identifier of the user to revoke)
 */
export const DELETE: RequestHandler = async (event) => {
  const user = await requireSession(event);
  // A grant of the member's face photos is the member's own consent: an admin acting as them must not give or take it.
  if (isImpersonating(event)) {
    return json({ error: 'Not allowed while impersonating' }, { status: 403 });
  }

  try {
    const db = getDatabase();
    const body = (await event.request.json()) as { user_id?: string };

    if (!body.user_id || typeof body.user_id !== 'string') {
      return json({ error: 'user_id is required' }, { status: 400 });
    }

    const authorizedId = body.user_id.trim();

    const result = db
      .prepare('DELETE FROM photo_access_permissions WHERE owner_id = ? AND authorized_id = ?')
      .run(user.id_user, authorizedId);

    if (result.changes === 0) {
      return json({ error: 'Grant not found' }, { status: 404 });
    }

    return json({ success: true, message: 'Permission revoked' });
  } catch (e) {
    const err = e as Error;
    log.error('DELETE /api/users/me/photo-access error', err);
    return internalErrorResponse('/api/users/me/photo-access', err);
  }
};
