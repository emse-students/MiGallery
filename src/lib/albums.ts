import { getDatabase } from '#lib/db/database.ts';
import { isLegacyLinkOpen, isShareTokenValid } from '#lib/db/share-tokens.ts';
import { mayActOnAlbum } from '#lib/db/memberships.ts';
import { createLogger } from '#lib/server/logger.ts';
import { isSystemAlbumId, ordinaryAlbumSql } from '#lib/server/system-album-guard.ts';
import {
  effectiveVisibility,
  grantRule,
  type AlbumAccessAnswer,
  type AlbumGrant,
  type AlbumViewer,
} from '#lib/album-rule.ts';
import type { AlbumRow } from '#lib/types/api.ts';

const log = createLogger('albums');

export {
  DEFAULT_VISIBILITY,
  effectiveVisibility,
  type AlbumAccessAnswer,
  type AlbumAccessRule,
  type AlbumViewer,
} from '#lib/album-rule.ts';

/** What a request presents of an album's link, besides who is asking. */
export interface AlbumAccessCredential {
  /** The `k` of the share link, when the request carries one. */
  shareToken?: string | null;
  /** The request names THIS album in its path or its page: the bare album id of an old link. */
  namedInUrl?: boolean;
  /** The question is "may this album be LISTED to the viewer", not "may it be opened". */
  listing?: boolean;
}

/**
 * THE album rule: may `viewer` (null = nobody signed in) open `album`, and which rule says so?
 * Every reader asks this one function - the album pages, the listing, the album routes, the photo
 * routes and the Immich proxy - so they cannot disagree.
 *
 * In order:
 * 1. an `unlisted` album opens to whoever holds its LINK: a live share token, or - for the albums
 *    made before tokens, until their staff rotate the link - the bare album id the request names;
 * 2. `listing` only: such an old album is also LISTED to any signed-in viewer (as it always was);
 * 3. nobody signed in -> denied;
 * 4. the platform `admin`, or a member of an association that owns the album with the `see_all`
 *    right -> allowed (the `staff` rule: it was the `mitviste` role until S5);
 * 5. an explicit user grant -> allowed;
 * 6. a formation grant AND a promo grant, both matching the viewer -> allowed (one alone opens
 *    nothing);
 * 7. a campus grant matching the viewer's campus -> allowed (an ADDITIONAL opening, OR'ed with the
 *    rules above; a viewer with no campus never matches; the album campus label that
 *    existed before `user_version` 10 never fed this rule);
 * 8. `authenticated` visibility -> allowed to any signed-in viewer;
 * 9. otherwise denied. `kind = 'tag'` grants are labels and are never read.
 *
 * An unlisted album without its link is therefore a private album: a bare photo id, a member who
 * was handed no link, and a viewer who only saw the album id do not open it.
 */
export function explainAlbumAccess(
  viewer: AlbumViewer | null | undefined,
  album: Pick<AlbumRow, 'id'> & { visibility?: string | null },
  credential: AlbumAccessCredential = {}
): AlbumAccessAnswer {
  const vis = effectiveVisibility(album.visibility);
  const answer = decide(viewer, album.id, vis, credential);
  log.debug('album access explained', {
    albumId: album.id,
    viewer: viewer?.id_user ?? null,
    visibility: vis,
    ...answer,
  });
  return answer;
}

/** How long one album's legacy-link line is not repeated: a grid asks for hundreds of tiles. */
const LEGACY_WARN_WINDOW_MS = 10 * 60_000;
const legacyWarnedAt = new Map<string, number>();

/** Test hook: forget which legacy links were reported. */
export function clearLegacyLinkWarnings(): void {
  legacyWarnedAt.clear();
}

/**
 * A SIGNAL, not a path: an album whose owner has not rotated its link yet is still opened by its
 * bare id. One line per album and window names it, which is the list the owners are asked to
 * rotate (docs/wiki/legacy-compatibility.md).
 */
function warnLegacyLink(albumId: string): void {
  const now = Date.now();
  const last = legacyWarnedAt.get(albumId);
  if (last !== undefined && now - last < LEGACY_WARN_WINDOW_MS) {
    return;
  }
  legacyWarnedAt.set(albumId, now);
  log.warn('album opened through its legacy id link; its owner should rotate the link', {
    albumId,
  });
}

function decide(
  viewer: AlbumViewer | null | undefined,
  albumId: string,
  vis: string,
  credential: AlbumAccessCredential
): AlbumAccessAnswer {
  if (vis === 'unlisted') {
    if (isShareTokenValid(albumId, credential.shareToken)) {
      return { allowed: true, rule: 'share_token' };
    }
    const legacyOpen = isLegacyLinkOpen(albumId);
    if (legacyOpen && credential.namedInUrl) {
      warnLegacyLink(albumId);
      return { allowed: true, rule: 'legacy_link' };
    }
    if (legacyOpen && credential.listing && viewer) {
      return { allowed: true, rule: 'legacy_listed' };
    }
  }

  if (!viewer) {
    return {
      allowed: false,
      rule: vis === 'unlisted' ? 'denied_link_required' : 'denied_anonymous',
    };
  }
  // ONE query for every grant row of the album (user, formation, promo, campus), evaluated by the
  // pure rule: the listing asks this rule for every album, so a rule that queries per kind costs a
  // query per kind per album (577 albums in production). Staff is answered first: it needs no row.
  const staff = mayActOnAlbum(viewer, albumId, 'see_all');
  const grants = staff
    ? []
    : (getDatabase()
        .prepare("SELECT kind, value FROM album_permissions WHERE album_id = ? AND kind != 'tag'")
        .all(albumId) as AlbumGrant[]);
  return grantRule(viewer, vis, staff, grants);
}

/** {@link explainAlbumAccess} reduced to its verdict. */
export function checkAlbumAccess(
  viewer: AlbumViewer | null | undefined,
  album: Pick<AlbumRow, 'id'> & { visibility?: string | null },
  credential: AlbumAccessCredential = {}
): boolean {
  return explainAlbumAccess(viewer, album, credential).allowed;
}

/**
 * Is `album` LISTED to `viewer`: the rule lets them open it, and it is `visible` unless they see
 * every album of its owning association. The ONE listing question of the albums page, `GET
 * /api/albums` and the admin view-as report.
 */
export function isAlbumListed(
  viewer: AlbumViewer | null | undefined,
  album: Pick<AlbumRow, 'id'> & { visibility?: string | null; visible?: number | boolean | null }
): boolean {
  // A system album (PhotoCV) is never listed, whoever asks: the last word for every consumer.
  if (isSystemAlbumId(album.id)) {
    return false;
  }
  if (!checkAlbumAccess(viewer, album, { listing: true })) {
    return false;
  }
  return Boolean(album.visible) || mayActOnAlbum(viewer, album.id, 'see_all');
}

export function getAlbumById(id: string): AlbumRow | null {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM albums WHERE id = ?').get(id) as AlbumRow | undefined;
  if (!row) {
    return null;
  }
  return row;
}

export function listAllAlbums(): AlbumRow[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT * FROM albums WHERE visible = 1 AND ${ordinaryAlbumSql('id')} ORDER BY date DESC, name ASC`
    )
    .all() as AlbumRow[];
  return rows;
}

export function getAllAlbums(): AlbumRow[] {
  const db = getDatabase();
  const rows = db
    .prepare(`SELECT * FROM albums WHERE ${ordinaryAlbumSql('id')} ORDER BY date DESC, name ASC`)
    .all() as AlbumRow[];
  return rows;
}
