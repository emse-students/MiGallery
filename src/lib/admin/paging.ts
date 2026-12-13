/**
 * PAGES OF A LONG ADMIN LIST, DRIVEN BY THE ADDRESS.
 *
 * The admin lists (members, albums, what a member can open) used to put every row in the page: 569
 * members rendered 18.5k DOM nodes and a 1.5 MB document. The server now filters, counts and cuts the
 * list; the page receives one page of rows and links to the others. State lives in the query string
 * (`q`, a filter, `page`), so a page is reloadable, shareable, and works before any script runs.
 */

/** Rows per page: dense enough to scan, light enough to render at once on a phone. */
export const PAGE_SIZE = 50;

/** One page of a list, with what the pager needs. */
export interface Paged<T> {
  items: T[];
  /** The page shown, 1-based, clamped into range. */
  page: number;
  pages: number;
  /** Rows across every page (after filtering). */
  total: number;
  size: number;
}

/** The `page` parameter as a positive integer; anything else is the first page. */
export function parsePage(raw: string | null | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/** Cuts `all` into pages; a page past the end shows the last one, an empty list is one empty page. */
export function paginate<T>(all: readonly T[], page: number, size: number = PAGE_SIZE): Paged<T> {
  const pages = Math.max(1, Math.ceil(all.length / size));
  const shown = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return {
    items: all.slice((shown - 1) * size, shown * size),
    page: shown,
    pages,
    total: all.length,
    size,
  };
}

/**
 * The address of the same list with some parameters changed: a `null` or empty value removes the
 * parameter, and any change but `page` itself goes back to page 1 (a new search or filter makes the
 * old page number meaningless).
 */
export function listHref(
  path: string,
  current: { toString(): string },
  changes: Record<string, string | number | null>
): string {
  const next = new URLSearchParams(current.toString());
  if (!('page' in changes)) {
    next.delete('page');
  }
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === '' || (key === 'page' && value === 1)) {
      next.delete(key);
    } else {
      next.set(key, String(value));
    }
  }
  const query = next.toString();
  return query ? `${path}?${query}` : path;
}
