/**
 * Where an album's SELECTION is read and written (docs/wiki/albums-and-permissions.md, "One
 * question"): the `album_permissions` rows of kind user, campus, formation, promo and pair. Tag
 * rows are labels and are never touched here. The access rule that reads them is `grantRule`
 * (`#lib/album-rule.ts`), through `explainAlbumAccess`.
 */
import type { DatabaseInstance } from '#lib/db/database.ts';
import { parseCampusList } from '#lib/campus.ts';
import {
  SELECTION_KINDS,
  crossProductPairs,
  emptySelection,
  grantsToSelection,
  legacyPairView,
  parseSelection,
  selectionToGrants,
  type AlbumGrant,
  type AlbumSelection,
} from '#lib/album-selection.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('album-selection');

/** The selection an album holds now. */
export function readSelection(db: DatabaseInstance, albumId: string): AlbumSelection {
  const rows = db
    .prepare(
      `SELECT kind, value FROM album_permissions WHERE album_id = ? AND kind IN (${SELECTION_KINDS.map(() => '?').join(', ')})`
    )
    .all(albumId, ...SELECTION_KINDS) as AlbumGrant[];
  return grantsToSelection(rows);
}

/**
 * Make `selection` THE selection of the album: every row of the five kinds is replaced, tags are
 * left alone. The caller owns the transaction and the rights (`mayPublishOnAlbum` for a campus).
 */
export function replaceSelection(
  db: DatabaseInstance,
  albumId: string,
  selection: AlbumSelection
): void {
  const rows = selectionToGrants(selection);
  log.debug('album selection replaced', { albumId, rows: rows.length });
  db.prepare(
    `DELETE FROM album_permissions WHERE album_id = ? AND kind IN (${SELECTION_KINDS.map(() => '?').join(', ')})`
  ).run(albumId, ...SELECTION_KINDS);
  const insert = db.prepare(
    'INSERT OR IGNORE INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)'
  );
  for (const row of rows) {
    insert.run(albumId, row.kind, row.value);
  }
}

/** The fields of a create or edit body that carry who may open the album. */
export interface SelectionBody {
  /** The one-question model: `{ campuses, formations, promos, pairs, users }`. Wins over the legacy fields. */
  selection?: unknown;
  /** Legacy: with `promos`, the cross product is stored as pair rows (the meaning these fields always had). */
  formations?: unknown;
  promos?: unknown;
  /** Legacy: `Promo 2027` tags counted as promo years. */
  tags?: unknown;
  allowedUsers?: unknown;
  campusAccess?: unknown;
}

/** What {@link selectionFromBody} read: the selection to store, or the code of the refusal. */
export type SelectionRead =
  | { ok: true; selection: AlbumSelection | undefined }
  | {
      ok: false;
      code: 'campus_invalid' | 'selection_invalid' | 'grants_half_pair' | 'selection_inexpressible';
    };

function promoYear(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value), 10);
  return Number.isFinite(n) ? n : null;
}

function legacyTagYears(tags: unknown[]): number[] {
  const out: number[] = [];
  for (const raw of tags) {
    const match = String(raw)
      .trim()
      .match(/^promo\s+(\d{4})$/i);
    if (match) out.push(Number.parseInt(match[1], 10));
  }
  return out;
}

/**
 * Read who may open the album out of a request body. `selection` is the model; the legacy fields
 * (`formations` + `promos`, `allowedUsers`, `campusAccess`) keep their old meaning and are
 * translated: formations x promos become PAIR rows (the album API always meant a formation AND a
 * promo). On CREATION (`stored` null) a list without the other is refused as `grants_half_pair`
 * (it used to open nobody). On an EDIT (`stored` = what the album holds, read under the write
 * lock) a legacy write never fails an unrelated edit and never erases what its fields cannot
 * describe: the request is compared with the legacy view of the stored pairs ({@link legacyPairView});
 * equal (an old editor sending back what it was shown) is a no-op, a half pair is skipped, a
 * request that differs on pairs the fields cannot describe is refused as `selection_inexpressible`
 * (409, send `selection`), and an empty pair over such pairs is a no-op. `undefined` selection =
 * nothing to change. Logs every refusal and every skip.
 */
export function selectionFromBody(
  body: SelectionBody,
  stored: AlbumSelection | null
): SelectionRead {
  if (body.selection !== undefined) {
    const parsed = parseSelection(body.selection);
    if (parsed === null) {
      const raw = body.selection as { campuses?: unknown } | null;
      const badCampus =
        typeof raw === 'object' &&
        raw !== null &&
        raw.campuses !== undefined &&
        parseCampusList(raw.campuses) === null;
      log.warn('selection refused: malformed', { badCampus });
      return { ok: false, code: badCampus ? 'campus_invalid' : 'selection_invalid' };
    }
    return { ok: true, selection: parsed };
  }
  const touched =
    body.formations !== undefined ||
    body.promos !== undefined ||
    body.tags !== undefined ||
    body.allowedUsers !== undefined ||
    body.campusAccess !== undefined;
  if (!touched) {
    return { ok: true, selection: stored ? undefined : emptySelection() };
  }
  const sel = stored ? { ...stored } : emptySelection();
  if (body.campusAccess !== undefined) {
    const campuses = parseCampusList(body.campusAccess);
    if (campuses === null) {
      log.warn('selection refused: unknown campus in campusAccess');
      return { ok: false, code: 'campus_invalid' };
    }
    sel.campuses = campuses;
  }
  if (body.allowedUsers !== undefined) {
    if (!Array.isArray(body.allowedUsers)) {
      return { ok: false, code: 'selection_invalid' };
    }
    sel.users = body.allowedUsers.map((u) => String(u).trim()).filter(Boolean);
  }
  // Tag years ("Promo 2027") are LABELS: they count as promo years on creation only. On an edit an
  // old editor re-sends its tags, and a label must never widen who opens the album.
  const tagYears = Array.isArray(body.tags) && !stored ? legacyTagYears(body.tags) : [];
  const hasPair = body.formations !== undefined || body.promos !== undefined || tagYears.length > 0;
  if (hasPair) {
    if (
      (body.formations !== undefined && !Array.isArray(body.formations)) ||
      (body.promos !== undefined && !Array.isArray(body.promos)) ||
      (body.tags !== undefined && !Array.isArray(body.tags))
    ) {
      return { ok: false, code: 'selection_invalid' };
    }
    const view = stored ? legacyPairView(stored) : { formations: [], promos: [] };
    const formations = [
      ...new Set(
        body.formations !== undefined
          ? (body.formations as unknown[]).map((f) => String(f).trim()).filter(Boolean)
          : (view?.formations ?? [])
      ),
    ];
    const promos = [
      ...new Set([
        ...(body.promos !== undefined
          ? ((body.promos as unknown[]).map(promoYear).filter((n) => n !== null) as number[])
          : (view?.promos ?? [])),
        ...tagYears,
      ]),
    ].sort((a, b) => a - b);
    const half = formations.length > 0 !== promos.length > 0;
    if (!stored) {
      if (half) {
        log.warn('selection refused: a formation without a promo, or the reverse', {
          formations: formations.length,
          promos: promos.length,
        });
        return { ok: false, code: 'grants_half_pair' };
      }
      sel.pairs = crossProductPairs(formations, promos);
    } else if (half) {
      // An edit never fails because of a half pair (a tag "Promo 2027" on an album with no
      // formation, an old editor on a whole-formation album): the pair part is left alone.
      log.warn(
        'legacy pair fields skipped on an edit: a formation without a promo, or the reverse',
        {
          formations: formations.length,
          promos: promos.length,
        }
      );
    } else if (view === null) {
      if (formations.length > 0 || promos.length > 0) {
        log.warn('legacy pair write refused: the stored pairs are not a cross product', {
          pairs: stored.pairs.length,
        });
        return { ok: false, code: 'selection_inexpressible' };
      }
      log.info('legacy empty pair ignored: the stored pairs are not a cross product', {
        pairs: stored.pairs.length,
      });
    } else {
      const same =
        formations.length === view.formations.length &&
        promos.length === view.promos.length &&
        formations.every((f) => view.formations.includes(f)) &&
        promos.every((p) => view.promos.includes(p));
      if (same) {
        log.debug('legacy pair fields equal the stored view: nothing to change');
      } else {
        sel.pairs = crossProductPairs(formations, promos);
      }
    }
  }
  return { ok: true, selection: grantsToSelection(selectionToGrants(sel)) };
}
