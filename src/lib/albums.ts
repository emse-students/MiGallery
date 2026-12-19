import { getDatabase } from '#lib/db/database.ts';
import { isLegacyLinkOpen, isShareTokenValid } from '#lib/db/share-tokens.ts';
import { mayActOnAlbum } from '#lib/db/memberships.ts';
import { createLogger } from '#lib/server/logger.ts';
import { CAMPUS_GRANT_KIND, isCampus } from '#lib/campus.ts';
import type { AlbumRow } from '#lib/types/api.ts';

const log = createLogger('albums');

/**
 * The part of a viewer the album rule reads. A session user and a database row both carry it, so
 * the pages and the API routes ask the one rule with what they hold.
 */
export interface AlbumViewer {
  id_user: string;
  role?: string | null;
  formation?: string | null;
  promo?: number | null;
  /** MiConnect's campus; NULL or absent opens nothing through a campus grant. */
  campus?: string | null;
}

/**
 * The visibility of an album that states none. ONE default for every reader (the pages, the
 * listing, the photo routes, the API): before 2026-12 the pages read a missing value as
 * `authenticated` and the photo routes as `private`. Rows made before are rewritten to the value
 * they were answering by `upgradeAlbumAccess`, so nothing changes for an existing album.
 */
export const DEFAULT_VISIBILITY = 'private';

/** The visibility the rule reads: lower-cased, and {@link DEFAULT_VISIBILITY} when none is stated. */
export function effectiveVisibility(visibility: string | null | undefined): string {
  const v = (visibility ?? '').trim().toLowerCase();
  return v || DEFAULT_VISIBILITY;
}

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
 * Why an answer is what it is. Every `true` names the rule that granted it, every `false` the
 * last rule that refused, so an audit screen (and a log line) can say it in words.
 */
export type AlbumAccessRule =
  | 'share_token'
  | 'legacy_link'
  | 'legacy_listed'
  | 'staff'
  | 'user_grant'
  | 'formation_and_promo'
  | 'campus_grant'
  | 'authenticated'
  | 'denied_anonymous'
  | 'denied_link_required'
  | 'denied_no_grant';

export interface AlbumAccessAnswer {
  allowed: boolean;
  rule: AlbumAccessRule;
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
 *    rules above; a viewer with no campus never matches, and the campus LABEL of an album
 *    (`album_campuses`) is metadata the rule never reads);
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
  if (mayActOnAlbum(viewer, albumId, 'see_all')) {
    return { allowed: true, rule: 'staff' };
  }

  // ONE query for every grant row of the album (user, formation, promo, campus), evaluated here:
  // the listing asks this rule for every album, so a rule that queries per kind costs a query per
  // kind per album (577 albums in production). Same answers as the per-kind queries it replaced.
  const grants = getDatabase()
    .prepare("SELECT kind, value FROM album_permissions WHERE album_id = ? AND kind != 'tag'")
    .all(albumId) as Array<{ kind: string; value: string }>;
  const has = (kind: string, test: (value: string) => boolean) =>
    grants.some((g) => g.kind === kind && test(g.value));

  if (has('user', (v) => v === viewer.id_user)) {
    return { allowed: true, rule: 'user_grant' };
  }

  const formation = (viewer.formation || '').trim().toLowerCase();
  if (
    formation &&
    typeof viewer.promo === 'number' &&
    // The STORED value is lower-cased ASCII-only, as the SQL `lower()` this replaced did (an
    // accented capital in a stored formation does not match its lower-case twin, as in v2.40.0).
    has('formation', (v) => asciiLower(v) === formation) &&
    has('promo', (v) => v === String(viewer.promo))
  ) {
    return { allowed: true, rule: 'formation_and_promo' };
  }

  // A campus is never guessed: a viewer whose MiConnect profile names none gets nothing here.
  if (isCampus(viewer.campus) && has(CAMPUS_GRANT_KIND, (v) => v === viewer.campus)) {
    return { allowed: true, rule: 'campus_grant' };
  }

  if (vis === 'authenticated') {
    return { allowed: true, rule: 'authenticated' };
  }
  return { allowed: false, rule: vis === 'unlisted' ? 'denied_link_required' : 'denied_no_grant' };
}

/** Lower-case the ASCII letters only: SQLite's `lower()` semantics, not JavaScript's Unicode ones. */
function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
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
    .prepare('SELECT * FROM albums WHERE visible = 1 ORDER BY date DESC, name ASC')
    .all() as AlbumRow[];
  return rows;
}

export function getAllAlbums(): AlbumRow[] {
  const db = getDatabase();
  const rows = db.prepare('SELECT * FROM albums ORDER BY date DESC, name ASC').all() as AlbumRow[];
  return rows;
}
