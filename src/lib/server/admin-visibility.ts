import { ordinaryAlbumSql } from '#lib/server/system-album-guard.ts';
import { getDatabase } from '#lib/db/database.ts';
import { effectiveVisibility } from '#lib/albums.ts';
import { createLogger } from '#lib/server/logger.ts';
import { matchesVisibilityFilter } from '#lib/admin/visibility-filter.ts';

const log = createLogger('admin-visibility');

/** One album as the visibility page shows it: who may open it, and by which door. */
export interface VisibilityRow {
  id: string;
  name: string;
  /** The visibility the album rule reads (a missing value is `private`). */
  visibility: 'private' | 'authenticated' | 'unlisted';
  /** The album appears in the listings (`albums.visible`). */
  listed: boolean;
  /** Share links that open it now: not revoked, not expired. */
  liveLinks: number;
  /** The bare album id of an old link still opens it (an unlisted album not yet rotated). */
  legacyLink: boolean;
  /** Members named one by one. */
  namedUsers: number;
  /** Whole-formation and whole-promo rows named, and `namedPairs` formation AND promo rows. */
  namedFormations: number;
  namedPromos: number;
  namedPairs: number;
  /** Campuses it is opened to (a `campus` grant): everyone of that campus, besides the pair rule. */
  namedCampuses: number;
}

export interface VisibilitySummary {
  total: number;
  private: number;
  authenticated: number;
  unlisted: number;
  /** Unlisted albums an old id link still opens: to rotate. */
  legacyLinks: number;
  /** Unlisted albums with no link at all: nobody but staff opens them. */
  unlistedWithoutLink: number;
}

const KNOWN = ['private', 'authenticated', 'unlisted'] as const;

/**
 * Every album with the facts the album rule reads, READ ONLY. The visibility is the effective one
 * (the rule's own function), so a blank row shows as what the pages treat it as, and an unknown
 * stored value is shown as `private` (the rule refuses what it does not know) with a warning.
 */
export function visibilityReport(now: number = Date.now()): VisibilityRow[] {
  log.debug('visibility report: start');
  const db = getDatabase();
  const albums = db
    .prepare(
      `SELECT id, name, visibility, visible, legacy_link_open FROM albums WHERE ${ordinaryAlbumSql('id')} ORDER BY name COLLATE NOCASE`
    )
    .all() as Array<{
    id: string;
    name: string;
    visibility: string | null;
    visible: number | null;
    legacy_link_open: number | null;
  }>;
  const links = new Map(
    (
      db
        .prepare(
          `SELECT album_id, COUNT(*) AS n FROM album_share_tokens
            WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) GROUP BY album_id`
        )
        .all(now) as Array<{ album_id: string; n: number }>
    ).map((r) => [r.album_id, r.n])
  );
  type Counts = {
    user: number;
    formation_all: number;
    promo_all: number;
    formation: number;
    promo: number;
    pair: number;
    campus: number;
  };
  const noCounts = (): Counts => ({
    user: 0,
    formation_all: 0,
    promo_all: 0,
    formation: 0,
    promo: 0,
    pair: 0,
    campus: 0,
  });
  const grants = new Map<string, Counts>();
  for (const r of db
    .prepare(
      "SELECT album_id, kind, COUNT(*) AS n FROM album_permissions WHERE kind IN ('user','formation_all','promo_all','formation','promo','pair','campus') GROUP BY album_id, kind"
    )
    .all() as Array<{
    album_id: string;
    kind: keyof Counts;
    n: number;
  }>) {
    const g = grants.get(r.album_id) ?? noCounts();
    g[r.kind] = r.n;
    grants.set(r.album_id, g);
  }
  return albums.map((a) => {
    const stated = effectiveVisibility(a.visibility);
    const known = (KNOWN as readonly string[]).includes(stated);
    if (!known) {
      log.warn('album with a visibility the rule does not know: shown as private', {
        albumId: a.id,
        visibility: stated,
      });
    }
    const g = grants.get(a.id) ?? noCounts();
    // Legacy formation + promo rows (a file the migration has not converted) are the cross product
    // of pairs the rule still reads; one kind alone opens nobody and counts for nothing.
    const legacyPairs = g.formation > 0 && g.promo > 0 ? g.formation * g.promo : 0;
    return {
      id: a.id,
      name: a.name,
      visibility: known ? (stated as VisibilityRow['visibility']) : 'private',
      listed: a.visible !== 0,
      liveLinks: links.get(a.id) ?? 0,
      legacyLink: stated === 'unlisted' && a.legacy_link_open === 1,
      namedUsers: g.user,
      namedFormations: g.formation_all,
      namedPromos: g.promo_all,
      namedPairs: g.pair + legacyPairs,
      namedCampuses: g.campus,
    };
  });
}

/** The counts the page opens with: each tile counts exactly the rows its filter keeps. */
export function summarize(rows: readonly VisibilityRow[]): VisibilitySummary {
  const count = (filter: Parameters<typeof matchesVisibilityFilter>[1]) =>
    rows.filter((r) => matchesVisibilityFilter(r, filter)).length;
  return {
    total: rows.length,
    private: count('private'),
    authenticated: count('authenticated'),
    unlisted: count('unlisted'),
    legacyLinks: count('legacy'),
    unlistedWithoutLink: count('nolink'),
  };
}
