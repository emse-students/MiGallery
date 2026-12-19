/**
 * The campuses of the school and the ONE place that names them (docs/wiki/governance.md, "Campus").
 *
 * The canonical ids are the ones MiConnect emits in its `campus` claim (`profile` scope): exactly
 * `saint-etienne` and `gardanne` (MiConnect's own list, `CAMPUSES` in Canari's core-service
 * `miconnect-profile.ts`, which drops any other value). They are stored as they are, on the person
 * (`users.campus`), on an album's label (`album_campuses`) and in a campus grant
 * (`album_permissions` kind `campus`). Display names go through Paraglide, never from the id.
 *
 * Shared by the client and the server, so it logs nothing itself (the sign-in claim reader,
 * `#lib/server/campus-claim.ts`, does). A campus is never GUESSED: a value that is not one of the two (after the tolerant normaliser
 * below) reads as "no campus", and a person without a campus gets nothing through a campus rule.
 */
import { m } from '#lib/paraglide/messages.js';
/** The campuses MiConnect enrols a person on, in the order the pickers list them. */
export const CAMPUSES = ['saint-etienne', 'gardanne'] as const;
export type Campus = (typeof CAMPUSES)[number];

/** The campus an album carries when nothing says otherwise (owner decision 2026-12-19). */
export const DEFAULT_CAMPUS: Campus = 'saint-etienne';

/** The `album_permissions.kind` of an opening to a whole campus. */
export const CAMPUS_GRANT_KIND = 'campus';

/** True for a canonical campus id. */
export function isCampus(value: unknown): value is Campus {
  return typeof value === 'string' && (CAMPUSES as readonly string[]).includes(value);
}

/**
 * Lower-case, accent-free, words joined by single dashes: `Saint-Étienne` -> `saint-etienne`. Also
 * the id of a new association, made from its name (`#lib/server/association-members.ts`).
 */
export function slug(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Read a campus out of a free value: a MiConnect claim (already canonical today) or an
 * association's `city` (`Saint-Etienne`). Tolerant of case, accents, spaces and the `st` and
 * `saint` spellings, and returns null for anything else: never a guess. The caller logs what it
 * drops, because a dropped value on a claim is the visible end of something upstream.
 */
export function normaliseCampus(raw: unknown): Campus | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const s = slug(raw);
  if (s === 'saint-etienne' || s === 'st-etienne') {
    return 'saint-etienne';
  }
  if (s === 'gardanne') {
    return 'gardanne';
  }
  return null;
}

/**
 * The label an existing album gets from its formation grants (migration `user_version` 7, owner
 * decision 2026-12-19): ICM or FISA -> Saint-Etienne, ISMIN -> Gardanne, both kinds -> both, no
 * formation grant at all -> Saint-Etienne. Any other formation (Master, Autre, anything found)
 * counts as Saint-Etienne and is returned in `unknown` so the migration logs and reports it.
 * Pure: `formations` are the stored values, compared trimmed and case-insensitively like the
 * album rule does.
 */
export function campusesFromFormations(formations: readonly string[]): {
  campuses: Campus[];
  unknown: string[];
} {
  const found = new Set<Campus>();
  const unknown: string[] = [];
  for (const raw of formations) {
    const f = String(raw ?? '')
      .trim()
      .toLowerCase();
    if (f === 'icm' || f === 'fisa') {
      found.add('saint-etienne');
    } else if (f === 'ismin') {
      found.add('gardanne');
    } else {
      found.add('saint-etienne');
      unknown.push(String(raw ?? '').trim());
    }
  }
  if (found.size === 0) {
    found.add(DEFAULT_CAMPUS);
  }
  return { campuses: CAMPUSES.filter((c) => found.has(c)), unknown };
}

/** The display name of a campus, in the locale of the request (Paraglide, never hard-coded). */
export function campusName(campus: Campus, locale?: string): string {
  const o = locale ? ({ locale } as never) : undefined;
  return campus === 'gardanne' ? m.campus_gardanne({}, o) : m.campus_saint_etienne({}, o);
}

/**
 * The sentence for a campus refusal code of the album routes (`campus_invalid`,
 * `campus_label_required`, `campus_needs_publish`), or null for any other body, which the caller
 * words itself. Worded by the CODE, never by a message text.
 */
export function campusErrorMessage(body: unknown): string | null {
  const code =
    typeof body === 'object' && body !== null && 'error' in body
      ? String((body as { error: unknown }).error)
      : '';
  switch (code) {
    case 'campus_needs_publish':
      return m.wz_err_campus_needs_publish();
    case 'campus_invalid':
      return m.wz_err_campus_invalid();
    case 'campus_label_required':
      return m.wz_err_campus_label_required();
    default:
      return null;
  }
}

/** Keep the canonical, de-duplicated campuses of a list, in the pickers' order; null on an unknown one. */
export function parseCampusList(raw: unknown): Campus[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const out = new Set<Campus>();
  for (const v of raw) {
    if (!isCampus(v)) {
      return null;
    }
    out.add(v);
  }
  return CAMPUSES.filter((c) => out.has(c));
}
