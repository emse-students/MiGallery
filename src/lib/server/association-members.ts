import type { DatabaseInstance } from '#lib/db/database.ts';
import { ASSOCIATION_NAME_MAX, MEMBER_RIGHTS, type MemberRights } from '#lib/association-rights.ts';
import { slug, type Campus } from '#lib/campus.ts';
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
  | { ok: true; created?: boolean }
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
 * The rights a member ends up with: the stated ones, the stored ones for a member who exists, the
 * default (`DEFAULT_NEW_MEMBER_RIGHTS`) for a new one. ONE implementation, so the manager page
 * judges exactly the rights the write will store.
 */
export function mergeRights(
  existing: Record<string, number> | undefined,
  rights: Partial<MemberRights> | undefined
): MemberRights {
  const merged = {} as MemberRights;
  for (const name of MEMBER_RIGHTS) {
    merged[name] = (rights?.[name] ??
      (existing ? existing[name] : DEFAULT_NEW_MEMBER_RIGHTS[name])) as 0 | 1;
  }
  return merged;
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
  const merged = mergeRights(existing, rights);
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

/** Why an association was not created: carried as a type, never read from a message. */
export type AssociationCreateRefusal = 'name-invalid' | 'association-exists';

export type AssociationCreateResult =
  | { ok: true; id: string; name: string }
  | { ok: false; refusal: AssociationCreateRefusal };

/**
 * Create an association (the platform admin is the only caller). Its id is the slug of its name
 * (`MiProd` -> `miprod`), fixed for good: members, album owners and photo owners name it. Its
 * `city` stores the campus id, which is what decides the default campus of the albums it creates
 * (`normaliseCampus(city)` in `#lib/db/memberships.ts`). Refused when the name is empty, longer
 * than {@link ASSOCIATION_NAME_MAX}, makes no slug, or collides with an existing association by id
 * or by name (case, accents, spaces and dashes ignored): two associations a member cannot tell
 * apart are a defect.
 * It starts with no member: the admin adds them on the same page.
 */
export function createAssociation(
  db: DatabaseInstance,
  rawName: string,
  campus: Campus
): AssociationCreateResult {
  const name = rawName.trim().replace(/\s+/g, ' ');
  const id = slug(name);
  log.debug('create association', { name, id, campus });
  if (!name || name.length > ASSOCIATION_NAME_MAX || !id) {
    log.warn('create association refused: invalid name', { length: name.length });
    return { ok: false, refusal: 'name-invalid' };
  }
  // Compared on the slug without its dashes: `MiProd`, `Mi Prod` and `mi-prod` are one name to a
  // member reading a list, so they are one association. A handful of rows: read them all.
  const key = id.replace(/-/g, '');
  const existing = db.prepare('SELECT id, name FROM associations').all() as Array<{
    id: string;
    name: string;
  }>;
  const clash = existing.some(
    (a) => a.id === id || slug(a.name).replace(/-/g, '') === key || a.id.replace(/-/g, '') === key
  );
  if (clash) {
    // An admin typing a name that is taken: an ordinary answer, not a fault.
    log.info('create association refused: exists', { id });
    return { ok: false, refusal: 'association-exists' };
  }
  db.prepare('INSERT INTO associations (id, name, city, created_at) VALUES (?, ?, ?, ?)').run(
    id,
    name,
    campus,
    Date.now()
  );
  log.info('association created', { id, campus });
  return { ok: true, id, name };
}

/**
 * Remove a member from an association; refused when the user is not one. The account itself, and
 * its other memberships, are untouched.
 */
export function removeAssociationMember(
  db: DatabaseInstance,
  associationId: string,
  userId: string
): MemberChangeResult {
  log.debug('remove member', { associationId });
  const removed = db
    .prepare('DELETE FROM association_members WHERE association_id = ? AND id_user = ?')
    .run(associationId, userId).changes;
  if (removed === 0) {
    log.warn('remove member refused: not a member', { associationId });
    return { ok: false, refusal: 'not-a-member' };
  }
  log.info('member removed', { associationId });
  return { ok: true };
}
