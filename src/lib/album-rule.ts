/**
 * The PURE half of the album rule: what a signed-in viewer opens once the album's grant rows and
 * the staff answer are known. No database, no logger: `src/lib/albums.ts` feeds it from the live
 * file, and `scripts/access-aggregates.ts` (read only, bundled into the production container)
 * feeds it from a read-only handle, so the production check asks THE rule instead of a copy of it.
 */
import { CAMPUS_GRANT_KIND, isCampus } from '#lib/campus.ts';
import {
  FORMATION_ALL_KIND,
  LEGACY_FORMATION_KIND,
  LEGACY_PROMO_KIND,
  PAIR_GRANT_KIND,
  PROMO_ALL_KIND,
  USER_GRANT_KIND,
  asciiLower,
  parsePairValue,
  type AlbumGrant,
} from '#lib/album-selection.ts';

export type { AlbumGrant } from '#lib/album-selection.ts';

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
  | 'formation_grant'
  | 'promo_grant'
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
 * Steps 4 to 9 of the album rule (see `explainAlbumAccess`) for a signed-in `viewer`: `staff` is
 * the answer of step 4 (platform admin, or `see_all` in an owning association), `grants` every
 * non-tag grant row of the album, `vis` its {@link effectiveVisibility}.
 *
 * The grant rows are a SELECTION: each row opens the album on its own (OR between rows). A `pair`
 * row is the one AND (the viewer's formation AND promo); a `formation_all` row opens the whole
 * formation, a `promo_all` row the whole promo, a `campus` row the whole campus. The LEGACY
 * `formation` and `promo` kinds keep their old meaning (a formation row AND a promo row together,
 * nothing alone), so a file the migration has not converted is served exactly as before.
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

  if (has(USER_GRANT_KIND, (v) => v === viewer.id_user)) {
    return { allowed: true, rule: 'user_grant' };
  }

  // The STORED formation is compared lower-cased ASCII-only, as the SQL `lower()` the rule once
  // used did (an accented capital in a stored formation does not match its lower-case twin, as in
  // v2.40.0). A viewer without a formation, or without a promo, matches no formation or pair row.
  const formation = (viewer.formation || '').trim().toLowerCase();
  const promo = typeof viewer.promo === 'number' ? String(viewer.promo) : null;

  if (
    formation &&
    promo !== null &&
    has(PAIR_GRANT_KIND, (v) => {
      const pair = parsePairValue(v);
      return pair !== null && asciiLower(pair.formation) === formation && pair.promo === promo;
    })
  ) {
    return { allowed: true, rule: 'formation_and_promo' };
  }
  if (
    formation &&
    promo !== null &&
    has(LEGACY_FORMATION_KIND, (v) => asciiLower(v) === formation) &&
    has(LEGACY_PROMO_KIND, (v) => v === promo)
  ) {
    return { allowed: true, rule: 'formation_and_promo' };
  }
  if (formation && has(FORMATION_ALL_KIND, (v) => asciiLower(v) === formation)) {
    return { allowed: true, rule: 'formation_grant' };
  }
  if (promo !== null && has(PROMO_ALL_KIND, (v) => v === promo)) {
    return { allowed: true, rule: 'promo_grant' };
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
