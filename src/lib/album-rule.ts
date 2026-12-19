/**
 * The PURE half of the album rule: what a signed-in viewer opens once the album's grant rows and
 * the staff answer are known. No database, no logger: `src/lib/albums.ts` feeds it from the live
 * file, and `scripts/access-aggregates.ts` (read only, bundled into the production container)
 * feeds it from a read-only handle, so the production check asks THE rule instead of a copy of it.
 */
import { CAMPUS_GRANT_KIND, isCampus } from '#lib/campus.ts';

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

/** One `album_permissions` row of the album, `tag` rows excluded (labels, never read). */
export interface AlbumGrant {
  kind: string;
  value: string;
}

/**
 * Steps 4 to 9 of the album rule (see `explainAlbumAccess`) for a signed-in `viewer`: `staff` is
 * the answer of step 4 (platform admin, or `see_all` in an owning association), `grants` every
 * non-tag grant row of the album, `vis` its {@link effectiveVisibility}.
 */
export function grantRule(
  viewer: AlbumViewer,
  vis: string,
  staff: boolean,
  grants: readonly AlbumGrant[]
): AlbumAccessAnswer {
  if (staff) {
    return { allowed: true, rule: 'staff' };
  }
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
