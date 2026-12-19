/**
 * THE PERSON PICKER'S SHARED RULES: how many characters start a search, how many results show, what
 * a result says about the person, and the in-memory search used when the page already holds the
 * roster (the album editors). The server endpoint (`/api/admin/users/search`) applies the same two
 * numbers, so a picker behaves the same whichever source feeds it.
 */
import { campusName, normaliseCampus } from '#lib/campus.ts';
import { fuzzySearch } from '#lib/fuzzy.ts';

/** The shortest query that is run: one letter would list a fifth of the school. */
export const PERSON_SEARCH_MIN = 2;
/** Results shown under the field: a short list to pick from, never a directory. */
export const PERSON_SEARCH_LIMIT = 8;

/** What a picker knows about a person: enough for the avatar and the grey line, nothing more. */
export interface PersonOption {
  id_user: string;
  name: string;
  first_name?: string | null;
  last_name?: string | null;
  promo?: number | null;
  formation?: string | null;
  campus?: string | null;
}

/** The text to show for a person: the display name, else first and last name, else the id. */
export function personLabel(person: PersonOption): string {
  const full = person.name?.trim();
  if (full) return full;
  return [person.first_name, person.last_name].filter(Boolean).join(' ').trim() || person.id_user;
}

/** The grey line under a name: promo, formation and campus, joined with a middle dot. */
export function personMeta(person: PersonOption): string {
  const campus = normaliseCampus(person.campus);
  return [
    person.promo ? String(person.promo) : null,
    person.formation,
    campus && campusName(campus),
  ]
    .filter((part): part is string => Boolean(part))
    .join(' \u00b7 ');
}

/** True when `query` is long enough to run a search (after trimming). */
export function isSearchable(query: string): boolean {
  return query.trim().length >= PERSON_SEARCH_MIN;
}

/**
 * Search a roster already in memory: best match first, then cut. `exclude` hides people the caller
 * already holds (the chosen ones). Fewer than `PERSON_SEARCH_MIN` characters returns nothing.
 */
export function searchPeopleLocal<T extends PersonOption>(
  roster: readonly T[],
  query: string,
  exclude: readonly string[] = [],
  limit: number = PERSON_SEARCH_LIMIT
): T[] {
  if (!isSearchable(query)) return [];
  const hidden = new Set(exclude);
  const candidates = roster.filter((p) => !hidden.has(p.id_user));
  // Scored and sorted, then truncated: truncating an unordered filter throws the best match away.
  return fuzzySearch(candidates, query, (p) =>
    [
      p.id_user,
      p.name,
      p.first_name,
      p.last_name,
      p.formation,
      p.promo != null ? String(p.promo) : '',
    ]
      .filter(Boolean)
      .join(' ')
  ).slice(0, limit);
}
