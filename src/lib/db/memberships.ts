import { getDatabase } from '#lib/db/database.ts';
import { isAdminRole } from '#lib/roles.ts';
import { MEMBER_RIGHTS, RIGHT_COLUMN, type MemberRight } from '#lib/rights.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('memberships');

/** Who is asking: the part of a session user or a database row the membership questions read. */
export interface RightsSubject {
  id_user: string;
  role?: string | null;
}

/**
 * Does `user` hold `right` in ANY association? The question for a gate with no album in it (the
 * album list, Photos CV, the proxy's deletions). The platform admin holds everything.
 */
export function memberHasRight(
  user: RightsSubject | null | undefined,
  right: MemberRight
): boolean {
  if (!user) {
    return false;
  }
  if (isAdminRole(user.role)) {
    return true;
  }
  const hit = getDatabase()
    .prepare(
      `SELECT 1 FROM association_members WHERE id_user = ? AND ${RIGHT_COLUMN[right]} = 1 LIMIT 1`
    )
    .get(user.id_user);
  log.debug('membership right asked', { user: user.id_user, right, held: Boolean(hit) });
  return Boolean(hit);
}

/**
 * May `user` use `right` on ONE album: a member of an association that OWNS the album (`album_owners`)
 * with the right set. An album with no owner row is acted on by the platform admin only. The
 * platform admin holds everything.
 */
export function mayActOnAlbum(
  user: RightsSubject | null | undefined,
  albumId: string,
  right: MemberRight
): boolean {
  if (!user) {
    return false;
  }
  if (isAdminRole(user.role)) {
    return true;
  }
  const hit = getDatabase()
    .prepare(
      `SELECT 1 FROM association_members m
         JOIN album_owners o ON o.association_id = m.association_id
        WHERE m.id_user = ? AND o.album_id = ? AND m.${RIGHT_COLUMN[right]} = 1 LIMIT 1`
    )
    .get(user.id_user, albumId);
  log.debug('album right asked', { user: user.id_user, albumId, right, held: Boolean(hit) });
  return Boolean(hit);
}

/**
 * The rights `user` holds anywhere, as the page needs them to draw its controls (the layout sends
 * this list). The platform admin holds all six. Stays in step with {@link memberHasRight}: the
 * server routes ask the database, the page only hides what the route would refuse.
 */
export function rightsOf(user: RightsSubject | null | undefined): MemberRight[] {
  if (!user) {
    return [];
  }
  if (isAdminRole(user.role)) {
    return [...MEMBER_RIGHTS];
  }
  const row = getDatabase()
    .prepare(
      `SELECT ${MEMBER_RIGHTS.map((r) => `MAX(${RIGHT_COLUMN[r]}) AS ${r}`).join(', ')}
         FROM association_members WHERE id_user = ?`
    )
    .get(user.id_user) as Record<MemberRight, number | null> | undefined;
  return MEMBER_RIGHTS.filter((r) => row?.[r] === 1);
}

/** The association that owns an album when nothing names one: MiTV, the first one (S4). */
const DEFAULT_OWNER = 'mitv';

/**
 * The association a NEW album is given to: the first association (oldest membership, then id) in
 * which the creator holds `manage_albums`, so the creator can manage what they just made. A
 * creator with no such membership (the platform admin, an API key) gives it to MiTV.
 */
export function owningAssociationForNewAlbum(user: RightsSubject | null | undefined): string {
  if (!user) {
    return DEFAULT_OWNER;
  }
  const row = getDatabase()
    .prepare(
      `SELECT association_id FROM association_members
        WHERE id_user = ? AND can_manage_albums = 1
        ORDER BY created_at, association_id LIMIT 1`
    )
    .get(user.id_user) as { association_id: string } | undefined;
  const chosen = row?.association_id ?? DEFAULT_OWNER;
  log.debug('owner of a new album chosen', { user: user.id_user, association: chosen });
  return chosen;
}
