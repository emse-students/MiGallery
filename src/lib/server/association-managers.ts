import type { DatabaseInstance } from '#lib/db/database.ts';
import { isPlatformAdmin, type RightsSubject } from '#lib/db/memberships.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import {
  DEFAULT_NEW_MEMBER_RIGHTS,
  MEMBER_RIGHTS,
  mergeRights,
  removeAssociationMember,
  setAssociationMember,
  type MemberChangeResult,
  type MemberRights,
} from '#lib/server/association-members.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('association-managers');

/**
 * The association manager: a member holding `manage_members`, who runs THEIR association on the
 * "Mon association" page (the platform admin keeps `/admin/associations`). Every write goes through
 * `setAssociationMember` / `removeAssociationMember`, the implementation the admin page uses; this
 * module only adds who may call it, the grant ceiling and the last-manager guard.
 */

/**
 * Why a manager's change was refused: a type, never read from a message. `invalid-target` covers an
 * unknown account, a non-member and an unknown association alike (same status, same code), so the
 * route cannot be used to ask whether an account id exists.
 */
export type ManagerChangeRefusal = 'not-a-manager' | 'ceiling' | 'last-manager' | 'invalid-target';

export type ManagerChangeResult =
  | { ok: true; created?: boolean }
  | { ok: false; refusal: ManagerChangeRefusal };

const ALL_RIGHTS: MemberRights = {
  can_upload: 1,
  can_manage_albums: 1,
  can_publish_outside: 1,
  can_moderate: 1,
  can_manage_members: 1,
  can_see_all: 1,
};

/**
 * The rights `actor` holds in `associationId`, when that makes them a manager of it (`manage_members`
 * set); null for anyone else. The platform admin holds everything everywhere (the ceiling is then
 * the six rights), though the page only lists associations an account is actually a member of.
 */
export function managerRightsIn(
  db: DatabaseInstance,
  actor: RightsSubject | null | undefined,
  associationId: string
): MemberRights | null {
  if (!actor) {
    return null;
  }
  if (isPlatformAdmin(actor.role)) {
    return { ...ALL_RIGHTS };
  }
  const row = db
    .prepare('SELECT * FROM association_members WHERE association_id = ? AND id_user = ?')
    .get(associationId, actor.id_user) as Record<string, number> | undefined;
  if (!row || row.can_manage_members !== 1) {
    log.debug('manager check: not a manager', { associationId, actor: actor.id_user });
    return null;
  }
  const rights = {} as MemberRights;
  for (const name of MEMBER_RIGHTS) {
    rights[name] = row[name] === 1 ? 1 : 0;
  }
  return rights;
}

/** The associations `user` manages as an actual member, in a stable order (the page's switcher). */
export function managedAssociations(
  db: DatabaseInstance,
  user: RightsSubject | null | undefined
): Array<{ id: string; name: string; city: string | null }> {
  if (!user) {
    return [];
  }
  return db
    .prepare(
      `SELECT a.id, a.name, a.city FROM association_members m
         JOIN associations a ON a.id = m.association_id
        WHERE m.id_user = ? AND m.can_manage_members = 1
        ORDER BY a.name COLLATE NOCASE, a.id`
    )
    .all(user.id_user) as Array<{ id: string; name: string; city: string | null }>;
}

/**
 * Add a member to the association `actor` manages, or change a member's rights.
 *
 * - The GRANT CEILING: every right whose value would change (turned on OR off) must be one the
 *   actor holds themselves in this association. A new member's unstated rights default to upload
 *   only, cut down to what the actor holds, so a default can never exceed the ceiling.
 * - The LAST-MANAGER GUARD: a change that would leave the association without a member holding
 *   `manage_members` is refused (the page could not be reached again, and only the platform admin
 *   could repair it).
 * The check and the write share one transaction, so two managers cannot race past either rule.
 */
export function managerSetMember(
  db: DatabaseInstance,
  actor: RightsSubject | null | undefined,
  associationId: string,
  userId: string,
  rights: Partial<MemberRights> | undefined
): ManagerChangeResult {
  log.debug('manager set member', { associationId, actor: actor?.id_user, userId });
  return inTransaction(db, () => {
    const ceiling = managerRightsIn(db, actor, associationId);
    if (!ceiling) {
      log.warn('manager change refused: not a manager of this association', { associationId });
      return { ok: false, refusal: 'not-a-manager' } as const;
    }
    const existing = db
      .prepare('SELECT * FROM association_members WHERE association_id = ? AND id_user = ?')
      .get(associationId, userId) as Record<string, number> | undefined;
    let stated = rights;
    if (!existing) {
      // A new member starts from the default cut down to the ceiling, then the stated rights.
      const base = {} as Partial<MemberRights>;
      for (const name of MEMBER_RIGHTS) {
        base[name] = (DEFAULT_NEW_MEMBER_RIGHTS[name] === 1 && ceiling[name] === 1 ? 1 : 0) as
          | 0
          | 1;
      }
      stated = { ...base, ...rights };
    }
    const proposed = mergeRights(existing, stated);
    for (const name of MEMBER_RIGHTS) {
      const before = existing ? existing[name] : 0;
      if (proposed[name] !== before && ceiling[name] !== 1) {
        log.warn('manager change refused: above the ceiling', { associationId, right: name });
        return { ok: false, refusal: 'ceiling' } as const;
      }
    }
    if (existing?.can_manage_members === 1 && proposed.can_manage_members === 0) {
      if (otherManagers(db, associationId, userId) === 0) {
        log.warn('manager change refused: last manager', { associationId });
        return { ok: false, refusal: 'last-manager' } as const;
      }
    }
    return coarsen(setAssociationMember(db, associationId, userId, proposed));
  });
}

/**
 * Remove a member from the association `actor` manages. Refused when the actor is not its manager,
 * and when the member is the association's last manager (`last-manager`).
 */
export function managerRemoveMember(
  db: DatabaseInstance,
  actor: RightsSubject | null | undefined,
  associationId: string,
  userId: string
): ManagerChangeResult {
  log.debug('manager remove member', { associationId, actor: actor?.id_user, userId });
  return inTransaction(db, () => {
    const ceilingOfActor = managerRightsIn(db, actor, associationId);
    if (!ceilingOfActor) {
      log.warn('manager removal refused: not a manager of this association', { associationId });
      return { ok: false, refusal: 'not-a-manager' } as const;
    }
    const target = db
      .prepare('SELECT * FROM association_members WHERE association_id = ? AND id_user = ?')
      .get(associationId, userId) as Record<string, number> | undefined;
    // The ceiling holds for a removal too: you cannot take away what you could not have turned off.
    for (const name of MEMBER_RIGHTS) {
      if (target?.[name] === 1 && ceilingOfActor[name] !== 1) {
        log.warn('manager removal refused: the member holds a right above the ceiling', {
          associationId,
          right: name,
        });
        return { ok: false, refusal: 'ceiling' } as const;
      }
    }
    if (target?.can_manage_members === 1 && otherManagers(db, associationId, userId) === 0) {
      log.warn('manager removal refused: last manager', { associationId });
      return { ok: false, refusal: 'last-manager' } as const;
    }
    return coarsen(removeAssociationMember(db, associationId, userId));
  });
}

/** Fold the shared writer's refusals (unknown account, association, non-member) into one code. */
function coarsen(result: MemberChangeResult): ManagerChangeResult {
  if (result.ok) {
    return result;
  }
  log.debug('manager change refused by the writer', { refusal: result.refusal });
  return { ok: false, refusal: 'invalid-target' };
}

/** How many members OTHER than `userId` hold `manage_members` in the association. */
function otherManagers(db: DatabaseInstance, associationId: string, userId: string): number {
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM association_members
          WHERE association_id = ? AND can_manage_members = 1 AND id_user != ?`
      )
      .get(associationId, userId) as { n: number }
  ).n;
}

/** The HTTP status of a manager refusal. */
export function managerRefusalStatus(refusal: ManagerChangeRefusal): number {
  switch (refusal) {
    case 'not-a-manager':
    case 'ceiling':
      return 403;
    case 'last-manager':
      return 409;
    default:
      return 404;
  }
}
