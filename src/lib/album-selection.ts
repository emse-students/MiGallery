/**
 * The "Une sélection" of an album (docs/wiki/albums-and-permissions.md, "One question"): the rows
 * a person adds to a private album to open it to somebody. EACH ROW OPENS ON ITS OWN (OR between
 * rows); a `pair` row is the one AND (the ISMIN of promo 2027). Pure and shared by the client
 * (wizard, editor) and the server (routes, migration): it logs nothing itself.
 *
 * The rows live in `album_permissions(album_id, kind, value)`:
 * - `user`      value = `id_user`: one named person;
 * - `campus`    value = `saint-etienne` | `gardanne`: everyone of that campus;
 * - `formation_all` value = a formation: the WHOLE formation, every promo;
 * - `promo_all`     value = a promo year: the WHOLE promo, every formation;
 * - `pair`      value = `FORMATION|PROMO`: the people of that formation AND that promo.
 *
 * A kind never changes meaning: the legacy `formation` and `promo` kinds (before `user_version` 11) mean
 * what they always meant, a formation row AND a promo row together (the cross product), and nothing on
 * their own. The rule keeps reading them so a file the migration has not converted (yet, or because it
 * failed) answers exactly as before; the migration rewrites them as pairs.
 */
import { CAMPUSES, CAMPUS_GRANT_KIND, parseCampusList, type Campus } from '#lib/campus.ts';

/** The `album_permissions.kind` of a formation AND promo row. */
export const PAIR_GRANT_KIND = 'pair';
/** The `album_permissions.kind` of a whole-formation row. */
export const FORMATION_ALL_KIND = 'formation_all';
/** The `album_permissions.kind` of a whole-promo row. */
export const PROMO_ALL_KIND = 'promo_all';
/** LEGACY kind (before `user_version` 11): a formation that opens only together with a promo row. */
export const LEGACY_FORMATION_KIND = 'formation';
/** LEGACY kind (before `user_version` 11): a promo that opens only together with a formation row. */
export const LEGACY_PROMO_KIND = 'promo';
/** The `album_permissions.kind` of a named person. */
export const USER_GRANT_KIND = 'user';

/** The kinds that make up a selection: what a save replaces, and what a tag row is not. */
export const SELECTION_KINDS = [
  USER_GRANT_KIND,
  CAMPUS_GRANT_KIND,
  FORMATION_ALL_KIND,
  PROMO_ALL_KIND,
  PAIR_GRANT_KIND,
  // legacy kinds: read as a selection (their cross product) and removed by any save
  LEGACY_FORMATION_KIND,
  LEGACY_PROMO_KIND,
] as const;

/** One `album_permissions` row of the album, `tag` rows excluded (labels, never read). */
export interface AlbumGrant {
  kind: string;
  value: string;
}

/** A formation AND a promo, as one row. */
export interface SelectionPair {
  formation: string;
  promo: number;
}

/** Every row of a selection, by kind. All empty = only the owners (a private album). */
export interface AlbumSelection {
  campuses: Campus[];
  formations: string[];
  promos: number[];
  pairs: SelectionPair[];
  users: string[];
}

/** A selection with no row. */
export function emptySelection(): AlbumSelection {
  return { campuses: [], formations: [], promos: [], pairs: [], users: [] };
}

/** How many rows a selection holds (the album is private to its owners when 0). */
export function selectionRowCount(sel: AlbumSelection): number {
  return (
    sel.campuses.length +
    sel.formations.length +
    sel.promos.length +
    sel.pairs.length +
    sel.users.length
  );
}

/** The stored value of a pair row: `ICM|2027`. The promo is the last segment (a formation may hold a `|`). */
export function pairValue(formation: string, promo: number | string): string {
  return `${formation}|${promo}`;
}

/**
 * A stored promo the rule can ever match: the canonical decimal text of an integer ("2026", never
 * "2026 " or "02026", which the rule's text comparison never matched). The 1800-2200 window is the
 * API's input range (`parseSelection`); a stored value outside it is still read as it always was.
 */
export function isCanonicalPromo(value: string): boolean {
  return /^-?\d+$/.test(value) && String(Number(value)) === value;
}

/** The two halves of a stored pair value, or null for a value that is not one. */
export function parsePairValue(value: string): { formation: string; promo: string } | null {
  const at = value.lastIndexOf('|');
  if (at <= 0 || at === value.length - 1) {
    return null;
  }
  const promo = value.slice(at + 1);
  // a promo is the canonical text of a year: anything else never matched a viewer
  if (!isCanonicalPromo(promo)) {
    return null;
  }
  return { formation: value.slice(0, at), promo };
}

/** Lower-case the ASCII letters only: SQLite's `lower()` semantics, not JavaScript's Unicode ones. */
export function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * Formations x promos as pair rows: the meaning the album API's `formations` and `promos` fields
 * always had (an album opened to a formation AND a promo, the cross product of both lists).
 */
export function crossProductPairs(
  formations: readonly string[],
  promos: readonly number[]
): SelectionPair[] {
  const out: SelectionPair[] = [];
  for (const formation of formations) {
    for (const promo of promos) {
      out.push({ formation, promo });
    }
  }
  return out;
}

/** A selection as the `album_permissions` rows that store it (no duplicate, a stable order). */
export function selectionToGrants(sel: AlbumSelection): AlbumGrant[] {
  const rows: AlbumGrant[] = [];
  for (const id of sel.users) rows.push({ kind: USER_GRANT_KIND, value: id });
  for (const c of sel.campuses) rows.push({ kind: CAMPUS_GRANT_KIND, value: c });
  for (const f of sel.formations) rows.push({ kind: FORMATION_ALL_KIND, value: f });
  for (const p of sel.promos) rows.push({ kind: PROMO_ALL_KIND, value: String(p) });
  for (const p of sel.pairs) {
    rows.push({ kind: PAIR_GRANT_KIND, value: pairValue(p.formation, p.promo) });
  }
  const seen = new Set<string>();
  return rows.filter((r) => {
    const key = `${r.kind}\u0000${r.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The rows of an album as a selection (unknown kinds, tags and malformed pairs are skipped). */
export function grantsToSelection(grants: readonly AlbumGrant[]): AlbumSelection {
  const sel = emptySelection();
  // legacy rows: a formation row AND a promo row is their cross product, one alone opens nobody
  const legacyFormations = grants
    .filter((g) => g.kind === LEGACY_FORMATION_KIND)
    .map((g) => g.value);
  const legacyPromos = grants
    .filter((g) => g.kind === LEGACY_PROMO_KIND)
    .filter((g) => isCanonicalPromo(g.value))
    .map((g) => Number(g.value));
  sel.pairs.push(...crossProductPairs(legacyFormations, legacyPromos));
  for (const g of grants) {
    switch (g.kind) {
      case USER_GRANT_KIND:
        sel.users.push(g.value);
        break;
      case CAMPUS_GRANT_KIND:
        if ((CAMPUSES as readonly string[]).includes(g.value)) sel.campuses.push(g.value as Campus);
        break;
      case FORMATION_ALL_KIND:
        sel.formations.push(g.value);
        break;
      case PROMO_ALL_KIND:
        if (isCanonicalPromo(g.value)) sel.promos.push(Number(g.value));
        break;
      case PAIR_GRANT_KIND: {
        const parts = parsePairValue(g.value);
        if (parts) sel.pairs.push({ formation: parts.formation, promo: Number(parts.promo) });
        break;
      }
      default:
        break;
    }
  }
  sel.campuses = CAMPUSES.filter((c) => sel.campuses.includes(c));
  sel.formations.sort((a, b) => a.localeCompare(b));
  sel.promos.sort((a, b) => a - b);
  sel.pairs = sel.pairs.filter(
    (p, i) => sel.pairs.findIndex((q) => q.formation === p.formation && q.promo === p.promo) === i
  );
  sel.pairs.sort((a, b) => a.formation.localeCompare(b.formation) || a.promo - b.promo);
  return sel;
}

/**
 * Read a selection out of a request body (`selection`): `null` when its shape is wrong, never a
 * silent repair. Missing lists are empty. Campuses are checked by `parseCampusList`; a formation
 * is a non-empty string without a line break, a promo a whole year, a pair holds both.
 */
export function parseSelection(raw: unknown): AlbumSelection | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const body = raw as Record<string, unknown>;
  const list = (key: string): unknown[] | null => {
    const v = body[key];
    if (v === undefined) return [];
    return Array.isArray(v) ? v : null;
  };
  const campuses = list('campuses');
  const formations = list('formations');
  const promos = list('promos');
  const pairs = list('pairs');
  const users = list('users');
  if (!campuses || !formations || !promos || !pairs || !users) {
    return null;
  }
  const parsedCampuses = parseCampusList(campuses);
  if (parsedCampuses === null) {
    return null;
  }
  const formationOf = (v: unknown): string | null => {
    const s = typeof v === 'string' ? v.trim() : '';
    return s && !/[\r\n]/.test(s) ? s : null;
  };
  const promoOf = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : Number.parseInt(String(v), 10);
    return Number.isInteger(n) && n >= 1800 && n <= 2200 ? n : null;
  };
  const sel = emptySelection();
  sel.campuses = parsedCampuses;
  for (const f of formations) {
    const s = formationOf(f);
    if (s === null) return null;
    sel.formations.push(s);
  }
  for (const p of promos) {
    const n = promoOf(p);
    if (n === null) return null;
    sel.promos.push(n);
  }
  for (const p of pairs) {
    const o = typeof p === 'object' && p !== null ? (p as Record<string, unknown>) : null;
    const formation = o ? formationOf(o.formation) : null;
    const promo = o ? promoOf(o.promo) : null;
    if (formation === null || promo === null) return null;
    sel.pairs.push({ formation, promo });
  }
  for (const u of users) {
    const s = typeof u === 'string' ? u.trim() : '';
    if (!s) return null;
    sel.users.push(s);
  }
  // Round-trip through the stored rows: one place removes duplicates and orders the lists.
  return grantsToSelection(selectionToGrants(sel));
}

/** One row of a selection, as a chip the editor shows and removes. */
export type SelectionRowRef =
  | { kind: 'campus'; campus: Campus }
  | { kind: 'formation'; formation: string }
  | { kind: 'promo'; promo: number }
  | { kind: 'pair'; formation: string; promo: number }
  | { kind: 'user'; id: string };

/** A stable key of a row (list keys, removal). */
export function rowKey(row: SelectionRowRef): string {
  switch (row.kind) {
    case 'campus':
      return `campus:${row.campus}`;
    case 'formation':
      return `formation:${row.formation}`;
    case 'promo':
      return `promo:${row.promo}`;
    case 'pair':
      return `pair:${pairValue(row.formation, row.promo)}`;
    case 'user':
      return `user:${row.id}`;
  }
}

/** Every row of a selection, campuses first, then the population rows, then the named people. */
export function selectionRows(sel: AlbumSelection): SelectionRowRef[] {
  return [
    ...sel.campuses.map((campus): SelectionRowRef => ({ kind: 'campus', campus })),
    ...sel.formations.map((formation): SelectionRowRef => ({ kind: 'formation', formation })),
    ...sel.promos.map((promo): SelectionRowRef => ({ kind: 'promo', promo })),
    ...sel.pairs.map((p): SelectionRowRef => ({ kind: 'pair', ...p })),
    ...sel.users.map((id): SelectionRowRef => ({ kind: 'user', id })),
  ];
}

/** The selection without `row`. */
export function withoutRow(sel: AlbumSelection, row: SelectionRowRef): AlbumSelection {
  return {
    campuses: sel.campuses.filter((c) => !(row.kind === 'campus' && row.campus === c)),
    formations: sel.formations.filter((f) => !(row.kind === 'formation' && row.formation === f)),
    promos: sel.promos.filter((p) => !(row.kind === 'promo' && row.promo === p)),
    pairs: sel.pairs.filter(
      (p) => !(row.kind === 'pair' && row.formation === p.formation && row.promo === p.promo)
    ),
    users: sel.users.filter((u) => !(row.kind === 'user' && row.id === u)),
  };
}

/**
 * Add the row a formation and/or a promo choice makes: both = a pair (formation AND promo), a
 * formation alone = the whole formation, a promo alone = the whole promo, none = no change.
 */
export function withPopulationRow(
  sel: AlbumSelection,
  formation: string | null,
  promo: number | null
): AlbumSelection {
  const f = formation?.trim() || null;
  if (f && promo !== null) {
    return grantsToSelection(
      selectionToGrants({ ...sel, pairs: [...sel.pairs, { formation: f, promo }] })
    );
  }
  if (f) {
    return grantsToSelection(selectionToGrants({ ...sel, formations: [...sel.formations, f] }));
  }
  if (promo !== null) {
    return grantsToSelection(selectionToGrants({ ...sel, promos: [...sel.promos, promo] }));
  }
  return sel;
}

/** Tick or untick a campus. */
export function withCampusToggled(sel: AlbumSelection, campus: Campus): AlbumSelection {
  const next = sel.campuses.includes(campus)
    ? sel.campuses.filter((c) => c !== campus)
    : [...sel.campuses, campus];
  return { ...sel, campuses: CAMPUSES.filter((c) => next.includes(c)) };
}

/**
 * What the LEGACY fields (`formations` + `promos`) can say about the pair rows of a selection:
 * the formations and promos whose cross product is EXACTLY the stored pairs, or `null` when the
 * pairs are not a cross product (a custom pair set the old editor could not draw). No pairs is
 * `{ [], [] }`. Whole-formation and whole-promo rows are not part of it (the legacy fields never
 * carried them).
 */
export function legacyPairView(
  sel: Pick<AlbumSelection, 'pairs'>
): { formations: string[]; promos: number[] } | null {
  const formations = [...new Set(sel.pairs.map((p) => p.formation))];
  const promos = [...new Set(sel.pairs.map((p) => p.promo))].sort((a, b) => a - b);
  const product = crossProductPairs(formations, promos);
  const key = (p: { formation: string; promo: number }) => `${p.formation}|${p.promo}`;
  const stored = new Set(sel.pairs.map(key));
  if (product.length !== stored.size || !product.every((p) => stored.has(key(p)))) {
    return null;
  }
  return { formations, promos };
}
