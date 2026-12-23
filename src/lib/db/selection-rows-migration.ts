import { backupBeforeMigration, readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { CAMPUS_LABEL_RETIREMENT_USER_VERSION } from '#lib/db/campus-label-retirement-migration.ts';
import { CAMPUS_GRANT_KIND, CAMPUSES, isCampus } from '#lib/campus.ts';
import { grantRule, type AlbumViewer } from '#lib/album-rule.ts';
import {
  FORMATION_ALL_KIND,
  LEGACY_FORMATION_KIND,
  LEGACY_PROMO_KIND,
  PAIR_GRANT_KIND,
  PROMO_ALL_KIND,
  USER_GRANT_KIND,
  asciiLower,
  isCanonicalPromo,
  pairValue,
  parsePairValue,
  type AlbumGrant,
} from '#lib/album-selection.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-selection-rows');

/** `PRAGMA user_version` this migration moves the file to. */
export const SELECTION_ROWS_USER_VERSION = 11;

/** The name prefix of the pre-migration backup: exactly one such file is kept. */
const BACKUP_PREFIX = 'migallery_pre_selection_rows_';
/**
 * A re-run at version 11 (legacy rows found again) backs up under ITS OWN prefix: the pre-v11
 * snapshot above is the one a restore needs and is never replaced by a later run.
 */
const RERUN_BACKUP_PREFIX = 'migallery_pre_legacy_rows_';

/** The result of the migration, for the log line and the tests. */
export interface SelectionRowsResult {
  ran: boolean;
  /** Albums that held a formation AND a promo row: rewritten as their pair rows. */
  albumsConverted: number;
  /** The `pair` rows written. */
  pairsWritten: number;
  /** Formation or promo rows that matched nobody (no partner, or a promo that is no year): dropped. */
  inertRowsDropped: number;
  /** (viewer, album) answers compared before and after, all equal (else it rolled back). */
  answersCompared: number;
  backup: string | null;
}

/** Test seam: lets a test corrupt the converted rows to prove the assertion rolls everything back. */
export interface SelectionRowsHooks {
  afterConvert?: (db: DatabaseInstance) => void;
}

/**
 * THE OLD album rule over the grant rows, frozen here: the rule it replaced read a formation row
 * AND a promo row independently (a cross product, not pairs). It is kept ONLY so the migration can
 * prove that the new rows answer exactly as the old ones did for every viewer; nothing else reads it.
 * A `pair` row already in the file (a file rewound to version 10, a test) means what it means now,
 * so a second run converts nothing and still compares equal.
 */
function legacyAllows(viewer: AlbumViewer, grants: readonly AlbumGrant[]): boolean {
  const has = (kind: string, test: (value: string) => boolean) =>
    grants.some((g) => g.kind === kind && test(g.value));
  if (has(USER_GRANT_KIND, (v) => v === viewer.id_user)) return true;
  if (
    grantRule(
      viewer,
      'private',
      false,
      grants.filter((g) => g.kind === PAIR_GRANT_KIND)
    ).allowed
  ) {
    return true;
  }
  const formation = (viewer.formation || '').trim().toLowerCase();
  if (
    formation &&
    typeof viewer.promo === 'number' &&
    has(LEGACY_FORMATION_KIND, (v) => asciiLower(v) === formation) &&
    has(LEGACY_PROMO_KIND, (v) => v === String(viewer.promo))
  ) {
    return true;
  }
  return isCampus(viewer.campus) && has(CAMPUS_GRANT_KIND, (v) => v === viewer.campus);
}

/** The viewers every album is asked: every account, plus a grid over every value any grant names. */
function probeViewers(db: DatabaseInstance, rows: readonly (AlbumGrant & { album_id: string })[]) {
  const hasCampus = (db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).some(
    (c) => c.name === 'campus'
  );
  const accounts = db
    .prepare(
      `SELECT id_user, formation, promo, ${hasCampus ? 'campus' : 'NULL AS campus'} FROM users`
    )
    .all() as AlbumViewer[];
  const formations = new Set<string | null>(['', 'zz-no-such-formation']);
  const promos = new Set<number | null>([null, 1]);
  const addFormation = (f: string) => {
    formations.add(f);
    formations.add(asciiLower(f.trim()));
  };
  const addPromo = (v: string) => {
    const n = Number.parseInt(v, 10);
    if (Number.isFinite(n)) promos.add(n);
  };
  for (const r of rows) {
    if (r.kind === LEGACY_FORMATION_KIND || r.kind === FORMATION_ALL_KIND) {
      addFormation(r.value);
    } else if (r.kind === LEGACY_PROMO_KIND || r.kind === PROMO_ALL_KIND) {
      addPromo(r.value);
    } else if (r.kind === PAIR_GRANT_KIND) {
      const pair = parsePairValue(r.value);
      if (pair) {
        addFormation(pair.formation);
        addPromo(pair.promo);
      }
    }
  }
  const grid: AlbumViewer[] = [];
  for (const formation of formations) {
    for (const promo of promos) {
      for (const campus of [...CAMPUSES, null]) {
        grid.push({ id_user: 'probe', formation, promo, campus });
      }
    }
  }
  // The rule reads a viewer through (formation, promo, campus) and, for the user rows the migration
  // never touches (asserted apart), through the id: one probe per DISTINCT triple is every answer
  // there is, however many accounts share it (measured on 750 albums x 6000 accounts: 28 s asked per
  // account, 2.3 s in all, backup included, asked per distinct triple).
  const distinct = new Map<string, AlbumViewer>();
  for (const v of [...accounts, ...grid]) {
    distinct.set(JSON.stringify([v.formation ?? null, v.promo ?? null, v.campus ?? null]), {
      id_user: 'probe',
      formation: v.formation,
      promo: v.promo,
      campus: v.campus,
    });
  }
  return [...distinct.values()];
}

/** The rows of one album without its user rows (identity is asserted apart, see the migration). */
const withoutUsers = (grants: readonly AlbumGrant[]) =>
  grants.filter((g) => g.kind !== USER_GRANT_KIND);
const userRowsOf = (grants: readonly AlbumGrant[]) =>
  grants
    .filter((g) => g.kind === USER_GRANT_KIND)
    .map((g) => g.value)
    .sort()
    .join('\u0000');

/** Every grant row (tags excluded) by album. */
function grantsByAlbum(db: DatabaseInstance) {
  const rows = db
    .prepare("SELECT album_id, kind, value FROM album_permissions WHERE kind != 'tag'")
    .all() as (AlbumGrant & { album_id: string })[];
  const by = new Map<string, AlbumGrant[]>();
  for (const r of rows) {
    const list = by.get(r.album_id) ?? [];
    list.push({ kind: r.kind, value: r.value });
    by.set(r.album_id, list);
  }
  return { rows, by };
}

/** True when any album still holds a legacy `formation` or `promo` row. */
function holdsLegacyRows(db: DatabaseInstance): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM album_permissions WHERE kind IN (?, ?) LIMIT 1`)
      .get(LEGACY_FORMATION_KIND, LEGACY_PROMO_KIND) != null
  );
}

/**
 * The selection rows (`user_version` 10 -> 11, owner decision 2026-12-23, "one question"): a
 * private album's grants become ROWS that each open on their own. The old rule read a formation
 * row AND a promo row independently, so formations {ICM, ISMIN} x promos {2026, 2027} meant four
 * (formation, promo) pairs; they are rewritten as four `pair` rows and the legacy rows deleted.
 * An album with formation rows but NO promo row (or the reverse) opened to nobody through that
 * rule: its rows are dropped, never widened into a whole formation or promo. The new whole-group
 * rows live under NEW kinds (`formation_all`, `promo_all`), so a legacy row never changes meaning.
 *
 * NOTHING MAY CHANGE FOR ANYBODY: inside the one transaction the migration asks THE OLD RULE (frozen
 * above) on the old rows, and `grantRule` on the new rows, for every account and a grid of
 * (formation, promo, campus) over every value a grant names, against every album that held a
 * legacy row; any difference throws, names the albums at ERROR and rolls everything back, version
 * included. Nothing here stops the server: `grantRule` still reads the legacy rows as the old AND,
 * so a file left unconverted is served exactly as before and the next start tries again.
 *
 * It runs while the file is below 11 AND whenever a legacy row is found at 11 or above (a v10
 * image redeployed over a v11 file, with an old editor that wrote formation and promo rows):
 * the conversion is idempotent and carries the same assertion. Order: backup (the shared helper,
 * its own prefix) when something is to convert, then ONE `BEGIN IMMEDIATE` transaction that
 * re-reads the state under the lock. Below 10 it does not run.
 */
export function convertToSelectionRows(
  db: DatabaseInstance,
  hooks: SelectionRowsHooks = {}
): SelectionRowsResult {
  const none: SelectionRowsResult = {
    ran: false,
    albumsConverted: 0,
    pairsWritten: 0,
    inertRowsDropped: 0,
    answersCompared: 0,
    backup: null,
  };
  const uv = readUserVersion(db);
  log.debug('selection rows: start', { userVersion: uv });
  if (uv < CAMPUS_LABEL_RETIREMENT_USER_VERSION) {
    log.error('selection rows refused: the campus label retirement has not completed', {
      userVersion: uv,
    });
    return none;
  }
  const needsVersion = uv < SELECTION_ROWS_USER_VERSION;
  if (!needsVersion && !holdsLegacyRows(db)) {
    return none;
  }
  if (!needsVersion) {
    log.warn('selection rows: legacy formation or promo rows found at a migrated version', {
      userVersion: uv,
    });
  }
  const backup = backupBeforeMigration(
    db,
    needsVersion ? BACKUP_PREFIX : RERUN_BACKUP_PREFIX,
    'selection rows'
  );
  const result = inTransaction(db, () => {
    const stillBelow = readUserVersion(db) < SELECTION_ROWS_USER_VERSION;
    if (!stillBelow && !holdsLegacyRows(db)) {
      log.info('selection rows: another process completed it first');
      return { ...none };
    }
    const before = grantsByAlbum(db);
    const viewers = probeViewers(db, before.rows);
    let albumsConverted = 0;
    let pairsWritten = 0;
    let inertRowsDropped = 0;
    const touched = new Set<string>();
    const insert = db.prepare(
      `INSERT OR IGNORE INTO album_permissions (album_id, kind, value) VALUES (?, '${PAIR_GRANT_KIND}', ?)`
    );
    const drop = db.prepare(
      `DELETE FROM album_permissions WHERE album_id = ? AND kind IN ('${LEGACY_FORMATION_KIND}', '${LEGACY_PROMO_KIND}')`
    );
    for (const [albumId, grants] of before.by) {
      const formations = grants.filter((g) => g.kind === LEGACY_FORMATION_KIND).map((g) => g.value);
      const promos = grants.filter((g) => g.kind === LEGACY_PROMO_KIND).map((g) => g.value);
      if (formations.length === 0 && promos.length === 0) continue;
      touched.add(albumId);
      // a promo that is not the canonical text of a year matched nobody under the old rule
      const usablePromos = promos.filter(isCanonicalPromo);
      inertRowsDropped += promos.length - usablePromos.length;
      if (formations.length > 0 && usablePromos.length > 0) {
        for (const f of formations) {
          for (const p of usablePromos) {
            pairsWritten += insert.run(albumId, pairValue(f, p)).changes;
          }
        }
        albumsConverted += 1;
      } else {
        inertRowsDropped += formations.length + usablePromos.length;
        log.warn(
          'selection rows: an album held formation rows OR promo rows only; they opened nobody and are dropped',
          { albumId, formations: formations.length, promos: promos.length }
        );
      }
      drop.run(albumId);
    }
    hooks.afterConvert?.(db);
    const after = grantsByAlbum(db);
    let answersCompared = 0;
    const moved: string[] = [];
    for (const albumId of touched) {
      const oldGrants = before.by.get(albumId) ?? [];
      const newGrants = after.by.get(albumId) ?? [];
      if (userRowsOf(oldGrants) !== userRowsOf(newGrants)) {
        moved.push(albumId);
        continue;
      }
      const oldRows = withoutUsers(oldGrants);
      const newRows = withoutUsers(newGrants);
      for (const viewer of viewers) {
        answersCompared += 1;
        // Below 11 the "before" is the frozen old rule. At 11 and above it is what THIS image serves now
        // (it also reads formation_all / promo_all rows, which the frozen copy does not know).
        const was = stillBelow
          ? legacyAllows(viewer, oldRows)
          : grantRule(viewer, 'private', false, oldRows).allowed;
        if (was !== grantRule(viewer, 'private', false, newRows).allowed) {
          moved.push(albumId);
          break;
        }
      }
    }
    for (const [albumId] of after.by) {
      if (!before.by.has(albumId)) moved.push(albumId);
    }
    if (moved.length > 0) {
      log.error('selection rows: an access answer moved, rolled back; the next start tries again', {
        albumIds: moved,
      });
      throw new Error(`selection rows assertion failed for albums ${moved.join(', ')}`);
    }
    if (stillBelow) {
      db.exec(`PRAGMA user_version = ${SELECTION_ROWS_USER_VERSION}`);
    }
    return { ran: true, albumsConverted, pairsWritten, inertRowsDropped, answersCompared, backup };
  });
  if (result.ran) {
    log.info('selection rows done', result);
  }
  return result;
}
