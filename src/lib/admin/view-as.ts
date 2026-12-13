/**
 * "VIEW AS A MEMBER": WHICH ALBUMS A SEARCH AND AN OPEN/CLOSED FILTER KEEP, AND THE COUNTS PER
 * VISIBILITY. Pure; the server asks the album rule per album, this only slices the answers.
 */
import { normalizeText } from '#lib/fuzzy.ts';
import type { AlbumAccessAnswer } from '#lib/albums.ts';

/** One album as a member sees it. */
export interface ViewAsRow extends AlbumAccessAnswer {
  /** Shows in the member's album list (the real listing's rule: `visible` and access; staff see all). */
  listed: boolean;
  id: string;
  name: string;
  /** The effective visibility of the album. */
  visibility: 'private' | 'authenticated' | 'unlisted';
}

export type ViewAsShow = 'all' | 'open' | 'closed';

/** The `show` parameter as a known filter; anything else shows every album. */
export function parseViewAsShow(raw: string | null | undefined): ViewAsShow {
  return raw === 'open' || raw === 'closed' ? raw : 'all';
}

/** Open and total albums, per visibility and overall. */
export interface ViewAsSummary {
  open: number;
  total: number;
  byVisibility: Record<ViewAsRow['visibility'], { open: number; total: number }>;
}

export function summarizeViewAs(rows: readonly ViewAsRow[]): ViewAsSummary {
  const byVisibility = {
    private: { open: 0, total: 0 },
    authenticated: { open: 0, total: 0 },
    unlisted: { open: 0, total: 0 },
  };
  let open = 0;
  for (const row of rows) {
    byVisibility[row.visibility].total += 1;
    if (row.allowed) {
      byVisibility[row.visibility].open += 1;
      open += 1;
    }
  }
  return { open, total: rows.length, byVisibility };
}

/** The albums a search (name contains it, accents and case ignored) and an open/closed filter keep. */
export function filterViewAs(
  rows: readonly ViewAsRow[],
  query: { q?: string | null; show?: ViewAsShow }
): ViewAsRow[] {
  const needle = normalizeText(query.q);
  const show = query.show ?? 'all';
  return rows.filter(
    (row) =>
      (show === 'all' || (show === 'open') === row.allowed) &&
      (!needle || normalizeText(row.name).includes(needle))
  );
}
