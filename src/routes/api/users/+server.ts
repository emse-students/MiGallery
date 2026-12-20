import { isKnownRole } from '#lib/roles.ts';
import { json } from '@sveltejs/kit';
import type { UserRow } from '#lib/types/api.ts';
import type { RequestHandler } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { logEvent } from '#lib/server/logs.ts';
import { requireScope } from '#lib/server/permissions.ts';
import { createLogger } from '#lib/server/logger.ts';
import { isUniqueViolation, internalErrorResponse } from '#lib/server/route-errors.ts';

const log = createLogger('users');

export const GET: RequestHandler = async (event) => {
  await requireScope(event, 'admin');

  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT
				id_user,
				name,
				first_name,
				last_name,
				role,
				promo,
				formation
			FROM users
			ORDER BY promo DESC, name, first_name`
    )
    .all() as UserRow[];
  return json({ success: true, users: rows });
};

export const POST: RequestHandler = async (event) => {
  await requireScope(event, 'admin');

  try {
    const body = (await event.request.json()) as {
      id_user?: string;
      name?: string;
      first_name?: string | null;
      last_name?: string | null;
      role?: string;
      promo?: number | null;
      formation?: string | null;
    };

    const id_user = body.id_user;
    const first_name = body.first_name ?? null;
    const last_name = body.last_name ?? null;
    const legacyName = [first_name, last_name].filter(Boolean).join(' ').trim();
    const name = body.name ?? (legacyName || null);
    const role = body.role ?? 'user';
    const promo = body.promo ?? null;
    const formation = body.formation ?? null;

    if (!id_user || !name) {
      return json({ error: 'id_user and name required' }, { status: 400 });
    }

    if (!isKnownRole(role)) {
      return json({ error: 'Invalid role' }, { status: 400 });
    }

    const db = getDatabase();
    const insert = db.prepare(
      'INSERT INTO users (id_user, name, first_name, last_name, role, promo, formation) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const info = insert.run(id_user, name, first_name, last_name, role, promo, formation);
    const created = db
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
      .get(id_user) as UserRow | undefined;

    try {
      await logEvent(event, 'create', 'user', id_user, { name, first_name, last_name, role });
    } catch (logErr) {
      log.warn('logEvent failed (users POST):', logErr);
    }
    return json({ success: true, created, changes: info.changes });
  } catch (e) {
    const err = e as Error;
    // A duplicate is the client's (409, a warning); anything else is the server's (500, an error).
    if (isUniqueViolation(e)) {
      log.warn('POST /api/users: refused 409', { message: err.message });
    }
    if (isUniqueViolation(e)) {
      return json({ success: false, error: 'User already exists' }, { status: 409 });
    }
    return internalErrorResponse(log, 'POST /api/users error', err);
  }
};
