import { backupBeforeMigration, readUserVersion } from '#lib/db/migration-backup.ts';
import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { CAMPUS_LABEL_RETIREMENT_USER_VERSION } from '#lib/db/campus-label-retirement-migration.ts';
import { CAMPUS_GRANT_KIND, CAMPUSES, isCampus } from '#lib/campus.ts';
import { grantRule, type AlbumViewer } from '#lib/album-rule.ts';
import {
  FORMATION_GRANT_KIND,
  PAIR_GRANT_KIND,
  PROMO_GRANT_KIND,
  USER_GRANT_KIND,
  asciiLower,
  pairValue,
  type AlbumGrant,
} from '#lib/album-selection.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('db-selection-rows');

/** `PRAGMA user_version` this migration moves the file to. */
export const SELECTION_ROWS_USER_VERSION = 11;

/** The name prefix of the pre-migration backup: exactly one such file is kept. */
const BACKUP_PREFIX = 'migallery_pre_selection_rows_';

/** The result of the migration, for the log line and the tests. */
export interface SelectionRowsResult {
  ran: boolean;
  /** Albums that held a formation AND a promo row: rewritten as their pair rows. */
  albumsConverted: number;
  /** The `pair` rows written. */
  pairsWritten: number;
  /** Formation or promo rows with no partner: they opened nobody and are dropped, not widened. */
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
    has(FORMATION_GRANT_KIND, (v) => asciiLower(v) === formation) &&
    has(PROMO_GRANT_KIND, (v) => v === String(viewer.promo))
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
  for (const r of rows) {
    if (r.kind === FORMATION_GRANT_KIND) {
      formations.add(r.value);
      formations.add(asciiLower(r.value.trim()));
    } else if (r.kind === PROMO_GRANT_KIND) {
      const n = Number.parseInt(r.value, 10);
      if (Number.isFinite(n)) promos.add(n);
    }
  }
  const grid: AlbumViewer[] = [];
  let n = 0;
  for (const formation of formations) {
    for (const promo of promos) {
      for (const campus of [...CAMPUSES, null]) {
        grid.push({ id_user: `probe-${n++}`, formation, promo, campus });
      }
    }
  }
  return [...accounts, ...grid];
}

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

/**
 * The selection rows, ONCE (`user_version` 10 -> 11, owner decision 2026-12-23, "one question"):
 * a private album's grants become ROWS that each open on their own. The old rule read a formation
 * row AND a promo row independently, so formations {ICM, ISMIN} x promos {2026, 2027} meant four
 * (formation, promo) pairs; they are rewritten as four `pair` rows and the formation and promo
 * rows are deleted (a `formation` row now opens the WHOLE formation, a `promo` row the whole
 * promo). An album with formation rows but NO promo row (or the reverse) opened to nobody through
 * that rule: its rows are dropped, never widened into a whole formation or promo.
 *
 * NOTHING MAY CHANGE FOR ANYBODY: inside the one transaction the migration asks THE OLD RULE (frozen
 * above) on the old rows, and `grantRule` on the new rows, for every account and a grid of
 * (formation, promo, campus) over every value a grant names, against every album that holds a
 * grant; any difference throws and rolls everything back, version included. Order: backup (the
 * shared helper, its own prefix), then ONE `BEGIN IMMEDIATE` transaction that re-reads the version
 * under the lock. Idempotent: a file at 11 does nothing. Below 10 it does not run.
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
  if (uv >= SELECTION_ROWS_USER_VERSION) {
    return none;
  }
  const backup = backupBeforeMigration(db, BACKUP_PREFIX, 'selection rows');
  const result = inTransaction(db, () => {
    if (readUserVersion(db) >= SELECTION_ROWS_USER_VERSION) {
      log.info('selection rows: another process completed it first');
      return { ...none };
    }
    const before = grantsByAlbum(db);
    const viewers = probeViewers(db, before.rows);
    let albumsConverted = 0;
    let pairsWritten = 0;
    let inertRowsDropped = 0;
    const insert = db.prepare(
      `INSERT OR IGNORE INTO album_permissions (album_id, kind, value) VALUES (?, '${PAIR_GRANT_KIND}', ?)`
    );
    const drop = db.prepare(
      `DELETE FROM album_permissions WHERE album_id = ? AND kind IN ('${FORMATION_GRANT_KIND}', '${PROMO_GRANT_KIND}')`
    );
    for (const [albumId, grants] of before.by) {
      const formations = grants.filter((g) => g.kind === FORMATION_GRANT_KIND).map((g) => g.value);
      const promos = grants.filter((g) => g.kind === PROMO_GRANT_KIND).map((g) => g.value);
      if (formations.length === 0 && promos.length === 0) continue;
      if (formations.length > 0 && promos.length > 0) {
        for (const f of formations) {
          for (const p of promos) {
            pairsWritten += insert.run(albumId, pairValue(f, p)).changes;
          }
        }
        albumsConverted += 1;
      } else {
        inertRowsDropped += formations.length + promos.length;
        log.warn(
          'selection rows: an album held formation rows OR promo rows only; they opened nobody and are dropped',
          {
            albumId,
            formations: formations.length,
            promos: promos.length,
          }
        );
      }
      drop.run(albumId);
    }
    hooks.afterConvert?.(db);
    const after = grantsByAlbum(db);
    let answersCompared = 0;
    for (const [albumId, oldGrants] of before.by) {
      const newGrants = after.by.get(albumId) ?? [];
      for (const viewer of viewers) {
        const was = legacyAllows(viewer, oldGrants);
        const now = grantRule(viewer, 'private', false, newGrants).allowed;
        answersCompared += 1;
        if (was !== now) {
          log.error('selection rows: an access answer moved, rolled back', {
            albumId,
            viewer: viewer.id_user.startsWith('probe-') ? viewer.id_user : 'account',
            was,
            now,
          });
          throw new Error(
            `selection rows assertion failed: album ${albumId} answers ${was} -> ${now}`
          );
        }
      }
    }
    for (const [albumId, newGrants] of after.by) {
      if (!before.by.has(albumId) && newGrants.length > 0) {
        throw new Error(`selection rows assertion failed: album ${albumId} gained rows`);
      }
    }
    db.exec(`PRAGMA user_version = ${SELECTION_ROWS_USER_VERSION}`);
    return { ran: true, albumsConverted, pairsWritten, inertRowsDropped, answersCompared, backup };
  });
  if (result.ran) {
    log.info('selection rows done', result);
  }
  return result;
}
