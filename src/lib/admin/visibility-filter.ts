/**
 * THE ALBUM VISIBILITY LIST: WHICH ROWS A FILTER AND A SEARCH KEEP. Pure, so the five tiles of the
 * page, the counts above them and the rows below them are one predicate, never two that drift.
 */
import { normalizeText } from '#lib/fuzzy.ts';

/** The facts the filters read (a subset of the server's `VisibilityRow`). */
export interface FilterableAlbum {
  name: string;
  visibility: 'private' | 'authenticated' | 'unlisted';
  liveLinks: number;
  legacyLink: boolean;
}

/** `all` plus one per tile of the page. */
export type VisibilityFilter =
  | 'all'
  | 'private'
  | 'authenticated'
  | 'unlisted'
  | 'legacy'
  | 'nolink';

export const VISIBILITY_FILTERS: readonly VisibilityFilter[] = [
  'all',
  'private',
  'authenticated',
  'unlisted',
  'legacy',
  'nolink',
];

/** The `f` parameter as a known filter; anything else shows every album. */
export function parseVisibilityFilter(raw: string | null | undefined): VisibilityFilter {
  return (VISIBILITY_FILTERS as readonly string[]).includes(raw ?? '')
    ? (raw as VisibilityFilter)
    : 'all';
}

/** Whether an album belongs to a tile. `legacy` and `nolink` are the two kinds of unlisted album to act on. */
export function matchesVisibilityFilter(row: FilterableAlbum, filter: VisibilityFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'legacy':
      return row.visibility === 'unlisted' && row.legacyLink;
    case 'nolink':
      return row.visibility === 'unlisted' && row.liveLinks === 0 && !row.legacyLink;
    default:
      return row.visibility === filter;
  }
}

/** The albums a filter and a search keep: the name contains the search, accents and case ignored. */
export function filterAlbums<T extends FilterableAlbum>(
  rows: readonly T[],
  query: { q?: string | null; filter?: VisibilityFilter }
): T[] {
  const needle = normalizeText(query.q);
  const filter = query.filter ?? 'all';
  return rows.filter(
    (row) =>
      matchesVisibilityFilter(row, filter) && (!needle || normalizeText(row.name).includes(needle))
  );
}
