import type { DatabaseInstance } from '#lib/db/database.ts';
import { MEMBER_RIGHTS, type MemberRights } from '#lib/association-rights.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('association-members');

export { MEMBER_RIGHTS, type MemberRight, type MemberRights } from '#lib/association-rights.ts';

/**
 * What a member added by the platform admin gets when the admin states no rights: upload only
 * ("each association grants upload rights to its own members"). Everything else is a deliberate
 * tick. Since S5 these rights ARE what the access predicates read (`#lib/db/memberships.ts`).
 */
export const DEFAULT_NEW_MEMBER_RIGHTS: MemberRights = {
  can_upload: 1,
  can_manage_albums: 0,
  can_publish_outside: 0,
  can_moderate: 0,
  can_manage_members: 0,
  can_see_all: 0,
};

/** Why a member change was refused: carried as a type, never read from a message. */
export type MemberChangeRefusal = 'association-not-found' | 'user-not-found' | 'not-a-member';

export type MemberChangeResult =
  | { ok: true; created?: boolean; labelCleared?: boolean }
  | { ok: false; refusal: MemberChangeRefusal };

/**
 * Read a rights object from a request body: only booleans (or 0/1) for the six known names count,
 * any other key is ignored. `undefined` when the body states no rights at all (the caller then
 * applies the default or keeps the stored rights); `'invalid'` when a known right is not a boolean.
 */
export function parseRights(input: unknown): Partial<MemberRights> | undefined | 'invalid' {
  if (input === undefined || input === null) {
    return undefined;
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    return 'invalid';
  }
  const out: Partial<MemberRights> = {};
  for (const name of MEMBER_RIGHTS) {
    const v = (input as Record<string, unknown>)[name];
    if (v === undefined) {
      continue;
    }
    if (v === true || v === 1) {
      out[name] = 1;
    } else if (v === false || v === 0) {
      out[name] = 0;
    } else {
      return 'invalid';
    }
  }
  return out;
}

/**
 * Add a member to an association, or change the rights of an existing one (an upsert: the admin
 * ticks boxes on the same form). Rights not stated keep the stored value for an existing member and
 * take `DEFAULT_NEW_MEMBER_RIGHTS` for a new one. The platform admin is the only caller today.
 */
export function setAssociationMember(
  db: DatabaseInstance,
  associationId: string,
  userId: string,
  rights: Partial<MemberRights> | undefined
): MemberChangeResult {
  log.debug('set member', { associationId, userId, stated: Object.keys(rights ?? {}) });
  const association = db.prepare('SELECT id FROM associations WHERE id = ?').get(associationId);
  if (!association) {
    log.warn('set member refused: unknown association', { associationId });
    return { ok: false, refusal: 'association-not-found' };
  }
  const user = db.prepare('SELECT id_user FROM users WHERE id_user = ?').get(userId);
  if (!user) {
    log.warn('set member refused: unknown user', { associationId });
    return { ok: false, refusal: 'user-not-found' };
  }
  const existing = db
    .prepare('SELECT * FROM association_members WHERE association_id = ? AND id_user = ?')
    .get(associationId, userId) as Record<string, number> | undefined;
  const merged = {} as MemberRights;
  for (const name of MEMBER_RIGHTS) {
    merged[name] = (rights?.[name] ??
      (existing ? existing[name] : DEFAULT_NEW_MEMBER_RIGHTS[name])) as 0 | 1;
  }
  db.prepare(
    `INSERT INTO association_members
       (association_id, id_user, can_upload, can_manage_albums, can_publish_outside,
        can_moderate, can_manage_members, can_see_all, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(association_id, id_user) DO UPDATE SET
       can_upload = excluded.can_upload,
       can_manage_albums = excluded.can_manage_albums,
       can_publish_outside = excluded.can_publish_outside,
       can_moderate = excluded.can_moderate,
       can_manage_members = excluded.can_manage_members,
       can_see_all = excluded.can_see_all`
  ).run(
    associationId,
    userId,
    merged.can_upload,
    merged.can_manage_albums,
    merged.can_publish_outside,
    merged.can_moderate,
    merged.can_manage_members,
    merged.can_see_all,
    Date.now()
  );
  log.info('member set', { associationId, created: !existing, rights: merged });
  return { ok: true, created: !existing };
}

/**
 * Remove a member from an association; refused when the user is not one. A member who still carries
 * the LEGACY `mitviste` label loses it in the SAME transaction (`labelCleared`, the caller journals
 * it): the label and the membership must not diverge, or a rollback to the version that reads the
 * role would hand staff rights back to someone just removed.
 */
export function removeAssociationMember(
  db: DatabaseInstance,
  associationId: string,
  userId: string
): MemberChangeResult {
  log.debug('remove member', { associationId });
  const outcome = inTransaction(db, () => {
    const removed = db
      .prepare('DELETE FROM association_members WHERE association_id = ? AND id_user = ?')
      .run(associationId, userId).changes;
    if (removed === 0) {
      return null;
    }
    const labelCleared =
      db
        .prepare("UPDATE users SET role = 'user' WHERE id_user = ? AND role = 'mitviste'")
        .run(userId).changes > 0;
    return { labelCleared };
  });
  if (!outcome) {
    log.warn('remove member refused: not a member', { associationId });
    return { ok: false, refusal: 'not-a-member' };
  }
  log.info('member removed', { associationId, labelCleared: outcome.labelCleared });
  return { ok: true, labelCleared: outcome.labelCleared };
}
