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
  asciiLower,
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

/** A promo year of a request: an integer (a number or its text) in the API's 1800-2200 window, else null. */
function promoYear(value: unknown): number | null {
  const n =
    typeof value === 'number'
      ? value
      : /^\d{4}$/.test(String(value).trim())
        ? Number(String(value).trim())
        : NaN;
  return Number.isInteger(n) && n >= 1800 && n <= 2200 ? n : null;
}

/** The key the album rule compares a formation by (trimmed, ASCII letters lower-cased). */
const formationKey = (f: string) => asciiLower(f.trim());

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
 * (it used to open nobody), except promo TAGS without formations, which create the album with no
 * grant from that half. On an EDIT (`stored` = what the album holds, read under the write lock) the
 * request is compared with the legacy view of the stored pairs ({@link legacyPairView}): equal (an
 * old editor sending back what it was shown) is a no-op; different over a cross product stores the
 * old meaning (formations x promos, so a half pair stores NO pair: it opened nobody); over pairs the
 * fields cannot describe, a non-empty request is refused as `selection_inexpressible` (409, send
 * `selection`, which also clears) and an all-empty one is a no-op. Tag years count on creation
 * only. `undefined` selection = nothing to change. Logs every refusal and every change.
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
    const rawPromos = body.promos !== undefined ? (body.promos as unknown[]).map(promoYear) : [];
    if (rawPromos.some((n) => n === null)) {
      log.warn('selection refused: a promo that is no year of 1800-2200', {
        promos: rawPromos.length,
      });
      return { ok: false, code: 'selection_invalid' };
    }
    const explicitPromos = rawPromos as number[];
    const promos = [
      ...new Set([
        ...(body.promos !== undefined ? explicitPromos : (view?.promos ?? [])),
        ...tagYears,
      ]),
    ].sort((a, b) => a - b);
    if (!stored) {
      let created = promos;
      // Old API tools created albums with only "Promo YYYY" tags (an inert label row): keep that
      // working, with no grant from that half.
      if (formations.length === 0 && explicitPromos.length === 0 && tagYears.length > 0) {
        log.warn('creation: promo tags without formations grant nothing', {
          tags: tagYears.length,
        });
        created = [];
      }
      if (formations.length > 0 !== created.length > 0) {
        log.warn('selection refused: a formation without a promo, or the reverse', {
          formations: formations.length,
          promos: created.length,
        });
        return { ok: false, code: 'grants_half_pair' };
      }
      sel.pairs = crossProductPairs(formations, created);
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
        promos.length === view.promos.length &&
        // compared as the rule matches (trimmed, ASCII-lowered): a value that differs only by that
        // normalization is the SAME row, so an echo never rewrites a stored value into one that matches more
        formations.every((f) => view.formations.some((v) => formationKey(v) === formationKey(f))) &&
        view.formations.every((v) => formations.some((f) => formationKey(v) === formationKey(f))) &&
        promos.every((p) => view.promos.includes(p));
      if (same) {
        log.debug('legacy pair fields equal the stored view: nothing to change');
      } else {
        // The old meaning, whatever the shape: formations x promos, and a formation without a promo
        // (or the reverse) opened nobody, so it stores no pair (it narrows, it never keeps the old ones).
        sel.pairs = crossProductPairs(formations, promos);
        log.info('legacy pair fields replace the stored pairs', {
          pairs: sel.pairs.length,
          formations: formations.length,
          promos: promos.length,
        });
      }
    }
  }
  return { ok: true, selection: grantsToSelection(selectionToGrants(sel)) };
}
