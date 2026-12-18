/**
 * Who owns a photo that sits in NO album (S6c, owner decision 2026-12-18): the association of the
 * person who uploaded it, captured AT UPLOAD TIME in `asset_owners`. A photo in an album is read and
 * moderated through that album's owners; this table only answers for the photo no known album holds.
 *
 * THE ONE RULE: no row means MiTV. Every photo uploaded before the table existed therefore needs no
 * backfill, and a file with no row for a photo reads exactly as it did. A row is written once per
 * asset (`INSERT OR IGNORE`) and never by a duplicate upload, which names an asset that already
 * existed and may be anyone's.
 */

import { getDatabase } from '#lib/db/database.ts';
import {
  DEFAULT_OWNER,
  isPlatformAdmin,
  holdsRightOverEveryAlbum,
  type RightsSubject,
} from '#lib/db/memberships.ts';
import { RIGHT_COLUMN, type MemberRight } from '#lib/rights.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('asset-owners');

/**
 * The association an upload by `user` is recorded under. Into an album (`albumId`, the one the page
 * uploads to): the association owning that album where the uploader holds `upload`. Otherwise the
 * first association (oldest membership, then id - the order of `owningAssociationForNewAlbum`)
 * where the uploader holds `upload`, else their first membership, else MiTV. The platform admin and
 * a key (no user) are in no association: MiTV.
 */
export function owningAssociationForUpload(
  user: RightsSubject | null | undefined,
  albumId: string | null = null
): string {
  if (!user || isPlatformAdmin(user.role)) {
    log.debug('upload owner: no member, default association', { user: user?.id_user ?? null });
    return DEFAULT_OWNER;
  }
  const db = getDatabase();
  if (albumId) {
    const named = db
      .prepare(
        `SELECT m.association_id AS id FROM association_members m
           JOIN album_owners o ON o.association_id = m.association_id
          WHERE m.id_user = ? AND o.album_id = ? AND m.can_upload = 1
          ORDER BY m.created_at, m.association_id LIMIT 1`
      )
      .get(user.id_user, albumId) as { id: string } | undefined;
    if (named) {
      log.debug('upload owner: the association of the target album', { albumId });
      return named.id;
    }
    log.warn('upload owner: the named album gives the uploader no upload right, falling back', {
      albumId,
    });
  }
  const row = db
    .prepare(
      `SELECT association_id AS id FROM association_members WHERE id_user = ?
        ORDER BY can_upload DESC, created_at, association_id LIMIT 1`
    )
    .get(user.id_user) as { id: string } | undefined;
  if (!row) {
    log.debug('upload owner: the uploader is in no association, default association');
  }
  return row?.id ?? DEFAULT_OWNER;
}

/** Records that `assetId` was uploaded for `associationId`. Once per asset: a second call changes nothing. */
export function recordAssetOwner(assetId: string, associationId: string): boolean {
  const added = getDatabase()
    .prepare(
      'INSERT OR IGNORE INTO asset_owners (asset_id, association_id, created_at) VALUES (?, ?, ?)'
    )
    .run(assetId.toLowerCase(), associationId, Date.now()).changes;
  log.debug('asset owner recorded', { associationId, added: added > 0 });
  return added > 0;
}

/** The association owning `assetId` when no album holds it: its row, else MiTV (the one rule). */
export function unfiledOwnerOf(assetId: string): string {
  const row = getDatabase()
    .prepare('SELECT association_id AS id FROM asset_owners WHERE asset_id = ?')
    .get(assetId.toLowerCase()) as { id: string } | undefined;
  return row?.id ?? DEFAULT_OWNER;
}

/**
 * May `user` use `right` on the UNFILED photo `assetId`: a member of its owning association with the
 * right set. The platform admin holds everything. Only for a photo no known album holds.
 */
export function mayActOnUnfiledAsset(
  user: RightsSubject | null | undefined,
  assetId: string,
  right: MemberRight
): boolean {
  if (!user) {
    return false;
  }
  if (isPlatformAdmin(user.role)) {
    return true;
  }
  const owner = unfiledOwnerOf(assetId);
  const hit = getDatabase()
    .prepare(
      `SELECT 1 FROM association_members WHERE id_user = ? AND association_id = ?
          AND ${RIGHT_COLUMN[right]} = 1 LIMIT 1`
    )
    .get(user.id_user, owner);
  log.debug('unfiled photo right asked', { user: user.id_user, right, owner, held: Boolean(hit) });
  return Boolean(hit);
}

/**
 * The SQL of {@link firstUncoveredOwner} for `right`, exported so a test can EXPLAIN the very
 * statement that runs. `?` 1 is the default owner (MiTV), `?` 2 the member.
 */
export function uncoveredOwnerSql(right: MemberRight): string {
  return `WITH RECURSIVE owners(id) AS (
         SELECT ?
         UNION
         SELECT MIN(association_id) FROM asset_owners
         UNION ALL
         SELECT (SELECT MIN(association_id) FROM asset_owners WHERE association_id > owners.id)
           FROM owners WHERE id IS NOT NULL AND id > ''
       )
       SELECT o.id AS id FROM owners o
        WHERE o.id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM association_members m
           WHERE m.association_id = o.id AND m.id_user = ? AND m.${RIGHT_COLUMN[right]} = 1)
        LIMIT 1`;
}

/**
 * The first association that can own an unfiled photo and where `user` lacks `right`, or null when
 * the member holds it in all of them: MiTV (the default) and each DISTINCT association named in
 * `asset_owners`, including one that no longer exists (a row naming it is owned by nobody). The
 * distinct associations are found by a skip scan over `idx_asset_owners_association` (one index
 * seek per association, never a scan of the table), so the cost does not grow with the photos.
 */
function firstUncoveredOwner(user: RightsSubject, right: MemberRight): string | null {
  const row = getDatabase().prepare(uncoveredOwnerSql(right)).get(DEFAULT_OWNER, user.id_user) as
    | { id: string }
    | undefined;
  return row?.id ?? null;
}

/** Causes of a lost fast path already reported in this process: each is said once, never per read. */
const reportedCauses = new Set<string>();

/** Warns ONCE per `cause` per process (a set, not a timer), so the lost fast path is visible. */
function reportOnce(cause: string, detail: Record<string, unknown>): void {
  if (reportedCauses.has(cause)) {
    return;
  }
  reportedCauses.add(cause);
  log.warn('photo fast path lost: Immich will be asked where photos sit', { cause, ...detail });
}

/** Test hook: forget which causes were reported. */
export function clearFastPathReports(): void {
  reportedCauses.clear();
}

/**
 * The deterministic short-circuit of the photo read and the bulk deletion: `right` is held over
 * every album AND over every possible owner of an unfiled photo, so no photo can refuse the member
 * and Immich is not asked where a photo sits (today's production: MiTV owns all, one association).
 *
 * When a member who covers every album loses it only because of an owner row, the cause is warned
 * once per process with the association id and whether it still exists; an album without any owner
 * is reported once per process too (counts only), the first time one is seen.
 */
export function holdsRightOverEveryPhoto(
  user: RightsSubject | null | undefined,
  right: MemberRight
): boolean {
  if (!user) {
    return false;
  }
  if (isPlatformAdmin(user.role)) {
    return true;
  }
  if (!holdsRightOverEveryAlbum(user, right)) {
    // Only reached when the fast path is already lost. The check is one indexed existence probe;
    // the cause is marked reported ONLY once it has warned, so an album that loses its owner later
    // in this process is still said once.
    if (!reportedCauses.has('albums-without-owner')) {
      const db = getDatabase();
      const ownerless = db
        .prepare(
          'SELECT 1 FROM albums a WHERE NOT EXISTS (SELECT 1 FROM album_owners o WHERE o.album_id = a.id) LIMIT 1'
        )
        .get();
      if (ownerless) {
        const n = (
          db
            .prepare(
              'SELECT COUNT(*) AS n FROM albums a WHERE NOT EXISTS (SELECT 1 FROM album_owners o WHERE o.album_id = a.id)'
            )
            .get() as { n: number }
        ).n;
        reportedCauses.add('albums-without-owner');
        log.warn('photo fast path lost: albums without an owning association', { albums: n });
      }
    }
    return false;
  }
  const gap = firstUncoveredOwner(user, right);
  if (gap !== null) {
    const exists = Boolean(
      getDatabase().prepare('SELECT 1 FROM associations WHERE id = ?').get(gap)
    );
    reportOnce(`owner:${right}:${gap}`, { right, association: gap, associationExists: exists });
    return false;
  }
  return true;
}
