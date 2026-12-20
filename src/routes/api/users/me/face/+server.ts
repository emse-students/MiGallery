import { json } from '@sveltejs/kit';
import { internalErrorResponse } from '#lib/server/route-errors.ts';
import type { RequestHandler } from '@sveltejs/kit';
import { getDatabase } from '#lib/db/database.ts';
import { requireScope } from '#lib/server/permissions.ts';
import { createLogger } from '#lib/server/logger.ts';
import { m } from '#lib/paraglide/messages.js';
import { eraseLocalFaceData, finishLocalErasure, inTransaction } from '#lib/server/face-erasure.ts';
import { isImpersonating } from '#lib/server/auth.ts';

const log = createLogger('user-face');

/**
 * PATCH /api/users/me/face
 * The WITHDRAWAL of face matching (`person_id: null`), by the member or by an admin for a member.
 * It erases the member's own face data (`eraseLocalFaceData`): their sealed references, their
 * negatives, every match, the consent record, the profile photo pointer, the grants they gave and,
 * after the commit, their face crops.
 *
 * Body:
 * - person_id: null, to withdraw. Anything else is refused (400): the Immich person link
 *   (`users.photos_id`) is retired since 2026-12-19, and a member enrols with a selfie
 *   (`POST /api/users/me/face/enrolment`).
 * - user_id: string (optional, admin only) - withdraws another member.
 *
 * The profile photo is `PUT /api/users/me/profile-photo`. Nothing here may be done by an admin
 * impersonating the member.
 */
export const PATCH: RequestHandler = async (event) => {
  const { request } = event;

  const auth = await requireScope(event, 'read');

  try {
    const db = getDatabase();
    const body = (await request.json()) as {
      person_id?: string | null;
      user_id?: string;
    };

    // A withdrawal is the member's own act: an admin "acting as" them must not make it.
    if (isImpersonating(event)) {
      log.warn('face change refused while impersonating');
      return json({ error: 'Not allowed while impersonating' }, { status: 403 });
    }

    // A session-authenticated admin gets grantedScope 'read' here (requireScope
    // only returns 'admin' for the 'admin' required-scope or an admin API key),
    // so gate cross-user edits on the actual role, not the granted scope.
    const isAdmin = auth.grantedScope === 'admin' || auth.user?.role === 'admin';

    // Anything other than an explicit admin edit targets the session's own user.
    // An API key carries no user, so it must name one to get anywhere.
    const userId: string | null =
      isAdmin && body.user_id ? body.user_id : (auth.user?.id_user ?? null);

    if (!userId) {
      return json({ error: 'Unauthorized - no user identified' }, { status: 401 });
    }

    if (body.person_id === undefined) {
      log.warn('face change refused: person_id missing');
      return json({ error: 'person_id is required (null to withdraw)' }, { status: 400 });
    }
    if (body.person_id !== null) {
      log.warn('face person link refused: retired');
      return json(
        { error: 'person_link_retired', message: m.face_person_link_retired() },
        { status: 400 }
      );
    }

    const exists = db.prepare('SELECT 1 AS found FROM users WHERE id_user = ?').get(userId);
    if (!exists) {
      return json({ error: 'User not found' }, { status: 404 });
    }

    const selfService = !!auth.user && userId === auth.user.id_user;
    log.info('face withdrawal', { selfService });
    const local = inTransaction(db, () =>
      eraseLocalFaceData(db, userId, selfService ? 'withdrawal' : 'admin_withdrawal')
    );
    finishLocalErasure(local);

    return json({ success: true, person_id: null });
  } catch (e) {
    return internalErrorResponse(log, 'PATCH /api/users/me/face failed', e as Error);
  }
};
