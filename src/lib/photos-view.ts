/**
 * What a photo list shows, decided in ONE place for the album page and the grid.
 *
 * The rule that matters: "empty" only once a load has SETTLED. Before that, `loading` is false
 * and the list empty although nothing is known yet - the server render runs no load, and an
 * effect starts it only after the first frame - so a page that read "not loading and no photo"
 * as empty painted "0 photos, this album is empty" first on every album opened from a link (R5 of
 * docs/wiki/responsive-readings.md).
 */
export type PhotosView = 'grid' | 'loading' | 'error' | 'empty';

export interface PhotosViewInput {
  /** A load is running. */
  loading: boolean;
  /** A load has settled at least once, successfully or not (`PhotosState.hasLoaded`). */
  hasLoaded: boolean;
  /** The last load's failure, if it failed. */
  error: string | null;
  /** How many photos the list would draw. */
  count: number;
}

/** The view for a list's state: photos win, then an unsettled load, then a failure, then empty. */
export function photosView({ loading, hasLoaded, error, count }: PhotosViewInput): PhotosView {
  if (count > 0) return 'grid';
  if (loading || !hasLoaded) return 'loading';
  if (error) return 'error';
  return 'empty';
}
