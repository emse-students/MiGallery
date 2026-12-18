import { isKnownRole, isLegacyMitviste } from '#lib/roles.ts';
import { json, isHttpError } from '@sveltejs/kit';
import { internalErrorResponse } from '#lib/server/route-errors.ts';
import { ensureError } from '#lib/ts-utils.ts';
import type { RequestHandler } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { requireScope } from '#lib/server/permissions.ts';
import { isImpersonating } from '#lib/server/auth.ts';
import { logEvent } from '#lib/server/logs.ts';
import { fieldChanges } from '#lib/server/audit-changes.ts';
import {
  deleteUserAccount,
  DELETED_ID,
  finishLocalErasure,
  inTransaction,
} from '#lib/server/face-erasure.ts';
import { resolveAdminPersonLink } from '#lib/server/face-access.ts';
import { applyFaceLink } from '#lib/server/face-link.ts';
import { assertAnotherAdminRemains, LastAdminError } from '#lib/server/admin-floor.ts';

import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('users-id');

/** The columns of a member an admin edits, as an audit row compares them. */
interface UserAuditState {
  name: string | null;
  first_name: string | null;
  last_name: string | null;
  role: string | null;
  promo: number | null;
  formation: string | null;
  photos_id: string | null;
}
const USER_AUDIT_FIELDS = [
  'name',
  'first_name',
  'last_name',
  'role',
  'promo',
  'formation',
] as const;

export const GET: RequestHandler = async (event) => {
  await requireScope(event, 'admin');

  const targetId = event.params.id;
  if (!targetId) {
    return json({ error: 'Bad Request' }, { status: 400 });
  }

  const db = getDatabase();
  const row = db
    .prepare(
      `SELECT
				id_user,
				name,
				first_name,
				last_name,
				photos_id,
				role,
				promo,
				formation
			FROM users WHERE id_user = ? LIMIT 1`
    )
    .get(targetId);
  if (!row) {
    return json({ error: 'Not Found' }, { status: 404 });
  }
  return json({ success: true, user: row });
};

export const PUT: RequestHandler = async (event) => {
  const auth = await requireScope(event, 'admin');

  const targetId = event.params.id;
  if (!targetId) {
    return json({ error: 'Bad Request' }, { status: 400 });
  }

  try {
    const body = (await event.request.json()) as {
      name?: string;
      first_name?: string | null;
      last_name?: string | null;
      role?: string;
      promo?: number | null;
      photos_id?: string | null;
      formation?: string | null;
    };
    // An impersonated session may edit a profile but never move a member's face link: that
    // erases or re-binds biometric data in the name of an account the admin is only acting as.
    if (body.photos_id !== undefined && isImpersonating(event)) {
      return json({ error: 'Not allowed while impersonating' }, { status: 403 });
    }
    const first_name = body.first_name ?? null;
    const last_name = body.last_name ?? null;
    const legacyName = [first_name, last_name].filter(Boolean).join(' ').trim();
    const name = body.name ?? (legacyName || targetId);
    const role = body.role;
    const promo = body.promo ?? null;
    // One spelling of a person id, never one another member holds (face-access.ts). Absent from
    // the request means "leave the link alone": the UPDATE below used to null it silently.
    const link = resolveAdminPersonLink(body.photos_id, targetId);
    if (!link.ok) {
      return link.reason === 'invalid'
        ? json({ error: 'photos_id must be a string or null' }, { status: 400 })
        : json({ error: 'photos_id belongs to another member' }, { status: 409 });
    }
    const formation = body.formation ?? null;

    // Prevent admin from removing their own admin status
    if (auth.user && auth.user.id_user === targetId) {
      const effectiveRole = role || 'user';
      if (effectiveRole !== 'admin') {
        return json({ error: 'Admins cannot remove their own admin privileges' }, { status: 403 });
      }
    }

    if (role && !isKnownRole(role)) {
      return json({ error: 'Invalid role' }, { status: 400 });
    }

    const db = getDatabase();
    // Read BEFORE the write, for the audit row's "from" side.
    const before = db
      .prepare(
        'SELECT name, first_name, last_name, role, promo, formation, photos_id FROM users WHERE id_user = ?'
      )
      .get(targetId) as UserAuditState | undefined;
    // S5: `mitviste` is a LEGACY label kept for one release (rollback safety, governance.md). It is
    // never newly given, and it is not dropped here either: what a member may do is their
    // membership, removed on /admin/associations (dropping the label alone would change nothing).
    if (isLegacyMitviste(role) && !isLegacyMitviste(before?.role)) {
      log.warn('role change refused: mitviste can no longer be given', { target: targetId });
      return json(
        { error: 'The mitviste role can no longer be given', code: 'mitviste_not_assignable' },
        { status: 400 }
      );
    }
    if (isLegacyMitviste(before?.role) && (role || 'user') === 'user') {
      log.warn('role change refused: a member keeps their rights until removed', {
        target: targetId,
      });
      return json(
        {
          error: 'Remove the association membership on /admin/associations',
          code: 'remove_membership_first',
        },
        { status: 409 }
      );
    }
    // The other columns and the link move in ONE transaction. The link goes through
    // applyFaceLink (face-link.ts): a changed or cleared person drops the old person's grants,
    // closes its consent, clears the profile pointer and journals the Immich clearing.
    const outcome = inTransaction(db, () => {
      // A role other than admin demotes an admin: refused when it is the last one (admin-floor.ts).
      if ((role || 'user') !== 'admin') {
        assertAnotherAdminRemains(db, targetId);
      }
      const info = db
        .prepare(
          'UPDATE users SET name = ?, first_name = ?, last_name = ?, role = ?, promo = ?, formation = ? WHERE id_user = ?'
        )
        .run(name, first_name, last_name, role || 'user', promo, formation, targetId);
      if (info.changes === 0) {
        return null;
      }
      return link.personId === undefined
        ? { changes: info.changes, local: null }
        : {
            changes: info.changes,
            local: applyFaceLink(db, targetId, link.personId, {
              source: 'admin',
              unlinkReason: 'admin_unlink',
            }).local,
          };
    });
    if (!outcome) {
      return json({ error: 'User not found' }, { status: 404 });
    }
    if (outcome.local) {
      finishLocalErasure(outcome.local);
    }
    const info = { changes: outcome.changes };

    const updated = db
      .prepare(
        `SELECT
					id_user,
					name,
					first_name,
					last_name,
					photos_id,
					role,
					promo,
					formation
				FROM users WHERE id_user = ?`
      )
      .get(targetId);
    try {
      const after = updated as UserAuditState | undefined;
      if (before && after) {
        const changes = fieldChanges(before, after, USER_AUDIT_FIELDS);
        // The face link is reported as moved, never by its value: the audit log is no place
        // to copy a biometric identifier into.
        const faceLinkChanged = (before.photos_id ?? null) !== (after.photos_id ?? null);
        if (Object.keys(changes).length > 0 || faceLinkChanged) {
          await logEvent(
            event,
            'update',
            'user',
            targetId,
            faceLinkChanged ? { changes, faceLinkChanged } : { changes }
          );
        }
      }
    } catch (logErr) {
      log.warn('logEvent failed (users PUT):', logErr);
    }
    return json({ success: true, updated, changes: info.changes });
  } catch (e: unknown) {
    if (isHttpError(e)) {
      throw e;
    }
    if (e instanceof LastAdminError) {
      return json({ error: e.message }, { status: 409 });
    }
    const err = ensureError(e);
    if (/UNIQUE constraint failed: users\.photos_id|SQLITE_CONSTRAINT_UNIQUE/.test(err.message)) {
      return json({ error: 'photos_id belongs to another member' }, { status: 409 });
    }
    return internalErrorResponse(log, 'PUT /api/users/[id] error', err);
  }
};

export const DELETE: RequestHandler = async (event) => {
  const auth = await requireScope(event, 'admin');

  const targetId = event.params.id;

  // Account deletion erases face data: never in the name of an account only being acted as.
  if (isImpersonating(event)) {
    return json({ error: 'Not allowed while impersonating' }, { status: 403 });
  }
  if (auth.user && auth.user.id_user === targetId) {
    return json({ error: 'Admins cannot delete their own account' }, { status: 403 });
  }

  const db = getDatabase();
  // Face data, grants and the audit log's mentions go with the row (face-erasure.ts).
  let deleted: boolean;
  try {
    deleted = deleteUserAccount(db, targetId);
  } catch (e) {
    // An API key has no user, so the self-deletion guard above does not cover the last admin.
    if (e instanceof LastAdminError) {
      return json({ error: e.message }, { status: 409 });
    }
    throw e;
  }
  if (!deleted) {
    return json({ error: 'User not found' }, { status: 404 });
  }
  try {
    // The deletion itself stays on record, without the id it just erased.
    await logEvent(event, 'delete', 'user', DELETED_ID, null);
  } catch (logErr) {
    log.warn('logEvent failed (users DELETE):', logErr);
  }
  return json({ success: true, changes: 1 });
};
