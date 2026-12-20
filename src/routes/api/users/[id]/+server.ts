import { isKnownRole } from '#lib/roles.ts';
import { json, isHttpError } from '@sveltejs/kit';
import { internalErrorResponse } from '#lib/server/route-errors.ts';
import { ensureError } from '#lib/ts-utils.ts';
import type { RequestHandler } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { requireScope } from '#lib/server/permissions.ts';
import { isImpersonating } from '#lib/server/auth.ts';
import { logEvent } from '#lib/server/logs.ts';
import { fieldChanges } from '#lib/server/audit-changes.ts';
import { deleteUserAccount, DELETED_ID } from '#lib/server/face-erasure.ts';
import { inTransaction } from '#lib/db/transaction.ts';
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
      formation?: string | null;
    };
    const first_name = body.first_name ?? null;
    const last_name = body.last_name ?? null;
    const legacyName = [first_name, last_name].filter(Boolean).join(' ').trim();
    const name = body.name ?? (legacyName || targetId);
    const role = body.role;
    const promo = body.promo ?? null;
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
        'SELECT name, first_name, last_name, role, promo, formation FROM users WHERE id_user = ?'
      )
      .get(targetId) as UserAuditState | undefined;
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
      return info.changes === 0 ? null : { changes: info.changes };
    });
    if (!outcome) {
      return json({ error: 'User not found' }, { status: 404 });
    }
    const info = { changes: outcome.changes };

    const updated = db
      .prepare(
        `SELECT
					id_user,
					name,
					first_name,
					last_name,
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
        if (Object.keys(changes).length > 0) {
          await logEvent(event, 'update', 'user', targetId, { changes });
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
