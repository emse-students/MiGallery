/**
 * Opaque server-side sessions.
 *
 * The login cookie holds a random token and nothing else: every fact about the
 * session (who it belongs to, when it dies, whether an admin is impersonating
 * someone through it) is a column here. That is what makes a session revocable -
 * logging out is a DELETE, and no credential the client holds outlives it.
 *
 * Same model as Sky (`src/lib/server/session.ts` there), deliberately.
 */
import { randomUUID } from 'crypto';
import { getDatabase } from '#lib/db/database.ts';
import { createLogger } from '#lib/server/logger.ts';
import type { UserRow } from '#lib/types/api.ts';
import { isAdminRole } from '#lib/roles.ts';

const log = createLogger('sessions');

/** Session lifetime. Same 7 days as Sky and as the Canari refresh token. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * A live session and the users it resolves to.
 *
 * `user` is who the request acts AS, `realUser` is the account that actually
 * authenticated. They differ only while an admin impersonates someone; keeping
 * both is what lets an impersonation be ended without trusting the impersonated
 * identity to authorise it.
 */
export interface ResolvedSession {
  token: string;
  user: UserRow;
  realUser: UserRow;
  impersonating: boolean;
  expiresAt: number;
  /**
   * Opened by a Canari sign-in handoff, not by MiConnect: it may browse, and may not change
   * anything until the user signs in through MiConnect here (`src/lib/server/step-up.ts`).
   */
  viaHandoff: boolean;
}

interface SessionRow {
  token: string;
  id_user: string;
  impersonated_id_user: string | null;
  expires_at: number;
  via_handoff: number;
}

function findUser(id: string): UserRow | null {
  const row = getDatabase().prepare('SELECT * FROM users WHERE id_user = ? LIMIT 1').get(id) as
    | UserRow
    | undefined;

  return row ?? null;
}

/** Why an impersonation ended without the admin pressing "stop". */
export type ImpersonationEnd =
  | 'logout'
  | 'session_ended'
  | 'session_expired'
  | 'target_gone'
  | 'actor_demoted';

/**
 * The audit row of an impersonation that ENDED: actor the real account, target the account acted as,
 * `details.reason` what ended it. Written straight to `logs` (this module cannot import the audit
 * helper, which reads sessions), and a failed write is logged at ERROR - the row is the only trace
 * that the acting stopped. Every end goes through here, so no way out of an impersonation is silent.
 */
function recordImpersonationEnd(
  actor: string,
  target: string,
  reason: ImpersonationEnd,
  ip: string | null = null
): void {
  try {
    getDatabase()
      .prepare(
        'INSERT INTO logs (actor, event_type, target_type, target_id, details, ip) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(actor, 'impersonation_stop', 'user', target, JSON.stringify({ actor, reason }), ip);
  } catch (e) {
    log.error('an impersonation ended and its audit row was not written', {
      actor,
      reason,
      error: (e as Error).message || e,
    });
  }
}

/**
 * Open a session for a user. Returns the token to hand to the cookie. `viaHandoff` marks a session
 * a Canari handoff opened - the ordinary session, same lifetime, same cookie, one column apart.
 */
export function createSession(
  userId: string,
  options: { viaHandoff?: boolean } = {}
): { token: string; expiresAt: number } {
  const token = randomUUID();
  const createdAt = nowEpoch();
  const expiresAt = createdAt + SESSION_TTL_SECONDS;
  const viaHandoff = options.viaHandoff === true;

  getDatabase()
    .prepare(
      'INSERT INTO sessions (token, id_user, impersonated_id_user, created_at, expires_at, via_handoff) VALUES (?, ?, NULL, ?, ?, ?)'
    )
    .run(token, userId, createdAt, expiresAt, viaHandoff ? 1 : 0);

  log.info('session created', { userId, expiresAt, viaHandoff });

  return { token, expiresAt };
}

/**
 * Resolve a session token, or null when it is unknown, expired or points at a
 * user that no longer exists. Called on every request, so it stays quiet unless
 * something is actually wrong.
 */
export function resolveSession(token: string | undefined | null): ResolvedSession | null {
  if (!token) {
    return null;
  }

  const row = getDatabase()
    .prepare(
      'SELECT token, id_user, impersonated_id_user, expires_at, via_handoff FROM sessions WHERE token = ? AND expires_at > ? LIMIT 1'
    )
    .get(token, nowEpoch()) as SessionRow | undefined;

  if (!row) {
    return null;
  }

  const realUser = findUser(row.id_user);
  if (!realUser) {
    // The account was deleted while the session lived. The FK cascade normally
    // removes the row with it, so reaching here means the two disagree.
    log.warn('session references an unknown user, dropping it', { id: row.id_user });
    deleteSession(row.token);

    return null;
  }

  let impersonated = row.impersonated_id_user ? findUser(row.impersonated_id_user) : null;
  if (row.impersonated_id_user && !impersonated) {
    log.warn('session impersonates an unknown user, clearing it', { id: row.impersonated_id_user });
    recordImpersonationEnd(realUser.id_user, row.impersonated_id_user, 'target_gone');
    setSessionImpersonation(row.token, null);
  }
  // An impersonation is an admin's right, held for as long as the REAL account is an admin: once it
  // is demoted, the session falls back to that account on its very next request.
  if (impersonated && !isAdminRole(realUser.role)) {
    log.warn('session impersonates while its real account is no longer an admin, clearing it', {
      id: realUser.id_user,
    });
    recordImpersonationEnd(realUser.id_user, impersonated.id_user, 'actor_demoted');
    setSessionImpersonation(row.token, null);
    impersonated = null;
  }

  return {
    token: row.token,
    user: impersonated ?? realUser,
    realUser,
    impersonating: impersonated !== null,
    expiresAt: row.expires_at,
    viaHandoff: row.via_handoff === 1,
  };
}

/**
 * End one session (logout). A session that was impersonating writes the stop row of that
 * impersonation first: `reason` says whether it was a logout or another replacement of the session.
 */
export function deleteSession(
  token: string,
  reason: ImpersonationEnd = 'session_ended',
  ip: string | null = null
): void {
  const row = getDatabase()
    .prepare('SELECT id_user, impersonated_id_user FROM sessions WHERE token = ?')
    .get(token) as { id_user: string; impersonated_id_user: string | null } | undefined;
  if (row?.impersonated_id_user) {
    recordImpersonationEnd(row.id_user, row.impersonated_id_user, reason, ip);
  }
  getDatabase().prepare('DELETE FROM sessions WHERE token = ?').run(token);
  log.info('session deleted');
}

/**
 * Start or stop impersonating through an existing session. Pass null to stop.
 * The caller is responsible for checking that the session's REAL user may do it.
 */
export function setSessionImpersonation(token: string, impersonatedId: string | null): void {
  getDatabase()
    .prepare('UPDATE sessions SET impersonated_id_user = ? WHERE token = ?')
    .run(impersonatedId, token);
  log.info('session impersonation changed', { impersonating: impersonatedId !== null });
}

/** Drop expired rows. Called opportunistically at login, never on a read path. */
export function deleteExpiredSessions(): void {
  // An impersonation that was still on when its session ran out ends here, and says so.
  const lapsed = getDatabase()
    .prepare(
      'SELECT id_user, impersonated_id_user FROM sessions WHERE expires_at <= ? AND impersonated_id_user IS NOT NULL'
    )
    .all(nowEpoch()) as Array<{ id_user: string; impersonated_id_user: string }>;
  for (const row of lapsed) {
    recordImpersonationEnd(row.id_user, row.impersonated_id_user, 'session_expired');
  }
  const result = getDatabase()
    .prepare('DELETE FROM sessions WHERE expires_at <= ?')
    .run(nowEpoch());
  if (result.changes > 0) {
    log.debug('expired sessions purged', { count: result.changes });
  }
}
