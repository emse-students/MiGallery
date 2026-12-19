import { DEFAULT_CAMPUS, normaliseCampus, type Campus } from '#lib/campus.ts';
import { getDatabase } from '#lib/db/database.ts';
import { MEMBER_RIGHTS, RIGHT_COLUMN, type MemberRight } from '#lib/rights.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('memberships');

/**
 * The platform admin test of this module, ONE place and lower-cased as the old album rule read the
 * role (`(role || 'user').toLowerCase()`), so a stored `Admin` is not a regression.
 */
export function isPlatformAdmin(role: string | null | undefined): boolean {
  return (role || 'user').toLowerCase() === 'admin';
}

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
  if (isPlatformAdmin(user.role)) {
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
 * Does `user` hold `right` in associations that TOGETHER own every album? The deterministic
 * short-circuit of the photo read and the bulk deletion: when it is true, no album can refuse the
 * member, so asking Immich which albums hold a photo cannot change the answer (today's production:
 * MiTV owns every album). One cheap query, no clock. The platform admin holds everything; a member
 * holding the right nowhere is false (an empty catalogue is not "covered").
 */
export function holdsRightOverEveryAlbum(
  user: RightsSubject | null | undefined,
  right: MemberRight
): boolean {
  if (!user) {
    return false;
  }
  if (isPlatformAdmin(user.role)) {
    return true;
  }
  if (!memberHasRight(user, right)) {
    return false;
  }
  const uncovered = getDatabase()
    .prepare(
      `SELECT 1 FROM albums a
        WHERE NOT EXISTS (
          SELECT 1 FROM album_owners o JOIN association_members m ON m.association_id = o.association_id
           WHERE o.album_id = a.id AND m.id_user = ? AND m.${RIGHT_COLUMN[right]} = 1)
        LIMIT 1`
    )
    .get(user.id_user);
  log.debug('right over every album asked', {
    user: user.id_user,
    right,
    coversAll: !uncovered,
  });
  return !uncovered;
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
  if (isPlatformAdmin(user.role)) {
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
  if (isPlatformAdmin(user.role)) {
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
export const DEFAULT_OWNER = 'mitv';

/**
 * The association a NEW album is given to, or null when the creator may create none.
 *
 * The rule, in one sentence: the first association (oldest membership, then id) in which the creator
 * holds `manage_albums` AND, when the album is born beyond private (`authenticated` or `unlisted`),
 * `publish_outside` too - so creation can never do what editing the same album would refuse. The
 * platform admin and a key (no user) are not members: MiTV. A member holding the right in no
 * association gets null, and the route answers 403.
 */
export function owningAssociationForNewAlbum(
  user: RightsSubject | null | undefined,
  visibility: string = 'private'
): string | null {
  if (!user || isPlatformAdmin(user.role)) {
    return DEFAULT_OWNER;
  }
  const beyondPrivate = visibility !== 'private';
  const row = getDatabase()
    .prepare(
      `SELECT association_id FROM association_members
        WHERE id_user = ? AND can_manage_albums = 1 AND (? = 0 OR can_publish_outside = 1)
        ORDER BY created_at, association_id LIMIT 1`
    )
    .get(user.id_user, beyondPrivate ? 1 : 0) as { association_id: string } | undefined;
  log.debug('owner of a new album chosen', {
    user: user.id_user,
    visibility,
    association: row?.association_id ?? null,
  });
  return row?.association_id ?? null;
}

/** An association a creator may give a new album to, as the creation wizard offers it. */
export interface CreatorAssociation {
  id: string;
  name: string;
  /** The creator holds `publish_outside` there: the album may be born `authenticated` or `unlisted`. */
  canPublishOutside: boolean;
  /** The creator holds `see_all` there, so they open every album it owns. */
  canSeeAll: boolean;
  /** The campus its `city` names (Saint-Etienne when it names none): the new album's default label. */
  defaultCampus: Campus;
}

/**
 * The associations `user` may give a NEW album to: those where they hold `manage_albums` (with
 * whether they also hold `publish_outside`). The platform admin may pick any association; a key
 * (no user) only MiTV, as it always did. Ordered by name, so the wizard lists them stably.
 */
export function associationsForNewAlbum(
  user: RightsSubject | null | undefined
): CreatorAssociation[] {
  const db = getDatabase();
  let out: CreatorAssociation[];
  if (!user || isPlatformAdmin(user.role)) {
    const rows = (
      user
        ? db
            .prepare('SELECT id, name, city FROM associations ORDER BY name COLLATE NOCASE, id')
            .all()
        : db.prepare('SELECT id, name, city FROM associations WHERE id = ?').all(DEFAULT_OWNER)
    ) as Array<{ id: string; name: string; city: string | null }>;
    out = rows.map((r) => ({
      id: r.id,
      name: r.name,
      canPublishOutside: true,
      canSeeAll: true,
      defaultCampus: normaliseCampus(r.city) ?? DEFAULT_CAMPUS,
    }));
  } else {
    const rows = db
      .prepare(
        `SELECT a.id AS id, a.name AS name, a.city AS city, m.can_publish_outside AS pub, m.can_see_all AS see
           FROM association_members m JOIN associations a ON a.id = m.association_id
          WHERE m.id_user = ? AND m.can_manage_albums = 1
          ORDER BY a.name COLLATE NOCASE, a.id`
      )
      .all(user.id_user) as Array<{
      id: string;
      name: string;
      city: string | null;
      pub: number;
      see: number;
    }>;
    out = rows.map((r) => ({
      id: r.id,
      name: r.name,
      canPublishOutside: r.pub === 1,
      canSeeAll: r.see === 1,
      defaultCampus: normaliseCampus(r.city) ?? DEFAULT_CAMPUS,
    }));
  }
  log.debug('associations offered for a new album', {
    user: user?.id_user ?? null,
    count: out.length,
  });
  return out;
}

/** Why a creation names no usable owner. `unknown` is told only to who may name any association. */
export type OwnerRefusal = 'no_right' | 'not_offered' | 'cannot_publish' | 'unknown';

/**
 * The owner of a NEW album: the association the creator named (the wizard's step 2), or the first
 * one {@link owningAssociationForNewAlbum} picks when none is named (an old client, a key).
 * A named association must be one {@link associationsForNewAlbum} offers, and beyond private it
 * must also grant `publish_outside`: creation never does what editing the same album would refuse.
 */
export function resolveNewAlbumOwner(
  user: RightsSubject | null | undefined,
  visibility: string,
  requested: string | null | undefined
): { ok: true; associationId: string } | { ok: false; reason: OwnerRefusal } {
  if (requested === null || requested === undefined || requested === '') {
    const first = owningAssociationForNewAlbum(user, visibility);
    return first === null ? { ok: false, reason: 'no_right' } : { ok: true, associationId: first };
  }
  const offered = associationsForNewAlbum(user).find((a) => a.id === requested);
  if (!offered) {
    const exists = Boolean(
      getDatabase().prepare('SELECT 1 FROM associations WHERE id = ?').get(requested)
    );
    const mayNameAny = !user || isPlatformAdmin(user.role);
    log.warn('named owner refused', { user: user?.id_user ?? null, requested, exists });
    return { ok: false, reason: mayNameAny && !exists ? 'unknown' : 'not_offered' };
  }
  if (visibility !== 'private' && !offered.canPublishOutside) {
    log.warn('named owner refused: no publish_outside there', {
      user: user?.id_user ?? null,
      requested,
      visibility,
    });
    return { ok: false, reason: 'cannot_publish' };
  }
  log.debug('named owner accepted', { user: user?.id_user ?? null, requested, visibility });
  return { ok: true, associationId: offered.id };
}

/** The names of the associations `userId` belongs to, in a stable order (the admin pages show them). */
export function associationNamesOf(userId: string): string[] {
  return (
    getDatabase()
      .prepare(
        `SELECT a.name AS name FROM association_members m JOIN associations a ON a.id = m.association_id
          WHERE m.id_user = ? ORDER BY a.name`
      )
      .all(userId) as Array<{ name: string }>
  ).map((r) => r.name);
}

/** Every member's association names at once, for a list page: one query, keyed by account. */
export function associationNamesByUser(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of getDatabase()
    .prepare(
      `SELECT m.id_user AS id_user, a.name AS name FROM association_members m
         JOIN associations a ON a.id = m.association_id ORDER BY a.name`
    )
    .all() as Array<{ id_user: string; name: string }>) {
    out.set(r.id_user, [...(out.get(r.id_user) ?? []), r.name]);
  }
  return out;
}

/**
 * The rights `user` holds on ONE album, for the page that draws its controls (it sends them with
 * the album, so the controls match what the album's routes will accept). The platform admin holds
 * all six.
 */
export function albumRightsOf(
  user: RightsSubject | null | undefined,
  albumId: string
): MemberRight[] {
  return MEMBER_RIGHTS.filter((r) => mayActOnAlbum(user, albumId, r));
}

/** True when an album row exists locally. */
export function albumExists(albumId: string): boolean {
  return Boolean(getDatabase().prepare('SELECT 1 FROM albums WHERE id = ?').get(albumId));
}
