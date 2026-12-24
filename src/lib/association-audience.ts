/**
 * The DEFAULT AUDIENCE of an association (docs/wiki/governance.md, "Default audience"): the
 * formations it usually shows its albums to, and a ROLLING window of promos. Pure and shared by
 * the admin screen, the server (validation, storage) and the album wizard and editor: it logs
 * nothing itself.
 *
 * The window is relative, never a list of years: "promo N to N-3" where N is the NEWEST PROMO ON
 * CAMPUS, i.e. `getSchoolYear(today)` from `promo-utils.ts` (the ONE definition: a promo is named
 * after the year its class arrived, and the school year flips on August 15). So 2026-08-15 to
 * 2027-08-14 N is 2026 and the default is promos 2023 to 2026; on 2027-08-15 it rolls to 2024..2027
 * without anyone editing anything. The caller passes the school year in, so a test fixes it and
 * never reads the wall clock.
 *
 * A default is only a SHORTCUT: applying it adds ordinary `pair` rows (formation AND promo) to the
 * selection, which the person can then remove one by one. It never changes an existing album by
 * itself, and nothing reads it at access time.
 */
import {
  grantsToSelection,
  selectionToGrants,
  type AlbumSelection,
  type SelectionPair,
} from '#lib/album-selection.ts';

/** How many promos before N the window reaches by default (N, N-1, N-2, N-3: the four at school). */
export const PROMO_BACK_DEFAULT = 3;
/** The widest window an admin may set (N to N-8). */
export const PROMO_BACK_MAX = 8;
/** Most formations one association's default may name. */
export const AUDIENCE_FORMATIONS_MAX = 20;
/** Longest formation name accepted (the album API accepts the same shapes). */
export const AUDIENCE_FORMATION_LENGTH_MAX = 60;

/** One association's default audience, as stored and as the admin screen edits it. */
export interface AudienceDefault {
  /** The formations, each paired with every promo of the window. Empty = no default. */
  formations: string[];
  /** The window reaches from N back to N - promoBack (0..PROMO_BACK_MAX). */
  promoBack: number;
}

/** An association with no default. */
export function emptyAudienceDefault(): AudienceDefault {
  return { formations: [], promoBack: PROMO_BACK_DEFAULT };
}

/**
 * The promos of the window, oldest first: `[N - promoBack .. N]`.
 * @param schoolYear - N, the newest promo on campus (`getSchoolYear(today)`)
 * @param promoBack - how many promos before N the window reaches
 */
export function promoWindow(schoolYear: number, promoBack: number): number[] {
  return Array.from({ length: promoBack + 1 }, (_, i) => schoolYear - promoBack + i);
}

/** True when an audience names at least one formation (so applying it adds something). */
export function hasAudience(profile: AudienceDefault | null | undefined): boolean {
  return !!profile && profile.formations.length > 0;
}

/**
 * The pair rows a default stands for: each formation x each promo of the window, formations in the
 * stored order, promos oldest first.
 */
export function audiencePairs(profile: AudienceDefault, schoolYear: number): SelectionPair[] {
  const promos = promoWindow(schoolYear, profile.promoBack);
  return profile.formations.flatMap((formation) => promos.map((promo) => ({ formation, promo })));
}

/**
 * The selection with the defaults of `profiles` ADDED: merged into its pair rows, no duplicate,
 * every other row (people, campuses, whole formations, whole promos) and every row the person
 * already removed or added left exactly as it was. A profile without formation adds nothing.
 */
export function withAudienceDefaults(
  sel: AlbumSelection,
  profiles: readonly (AudienceDefault | null | undefined)[],
  schoolYear: number
): AlbumSelection {
  const added = profiles
    .filter((p): p is AudienceDefault => hasAudience(p))
    .flatMap((p) => audiencePairs(p, schoolYear));
  if (added.length === 0) {
    return sel;
  }
  // Round-trip through the stored rows: the ONE place that removes duplicates and orders the lists.
  return grantsToSelection(selectionToGrants({ ...sel, pairs: [...sel.pairs, ...added] }));
}

/**
 * Read an audience out of a request body: `null` when its shape is wrong, never a silent repair.
 * Formations are trimmed, de-duplicated without regard to case (the album rule compares them
 * lower-cased) and keep their first spelling; `promoBack` is a whole number in 0..PROMO_BACK_MAX.
 */
export function parseAudienceDefault(raw: unknown): AudienceDefault | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const { formations, promoBack } = raw as { formations?: unknown; promoBack?: unknown };
  if (!Array.isArray(formations) || formations.length > AUDIENCE_FORMATIONS_MAX) {
    return null;
  }
  if (
    typeof promoBack !== 'number' ||
    !Number.isInteger(promoBack) ||
    promoBack < 0 ||
    promoBack > PROMO_BACK_MAX
  ) {
    return null;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of formations) {
    if (typeof value !== 'string') {
      return null;
    }
    const f = value.trim();
    if (!f || f.length > AUDIENCE_FORMATION_LENGTH_MAX || /[\r\n|]/.test(f)) {
      return null;
    }
    const key = f.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(f);
    }
  }
  return { formations: out, promoBack };
}

/**
 * The selection after the owning associations went from `before` to `after`: the default of every
 * association that is NEWLY there is added (merged, no duplicate); one that stays, or one that was
 * unticked, changes nothing (an unticked association never takes its rows back: the person may have
 * kept or edited them). The wizard starts from `before = []`, so the first owner counts as ticked.
 */
export function selectionAfterOwnerChange(
  sel: AlbumSelection,
  before: readonly string[],
  after: readonly string[],
  defaults: Readonly<Record<string, AudienceDefault>>,
  schoolYear: number
): AlbumSelection {
  const added = after.filter((id) => !before.includes(id));
  return withAudienceDefaults(
    sel,
    added.map((id) => defaults[id]),
    schoolYear
  );
}
