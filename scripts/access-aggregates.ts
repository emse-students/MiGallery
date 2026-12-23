#!/usr/bin/env bun
/**
 * READ-ONLY check of the S5 switch (access predicates read memberships, not the `mitviste` role).
 * Prints counts and SHA-256 digests, NEVER an id, a name or a number that points at a person: run it
 * against the production database before the deploy and after it, and compare.
 *
 *   DATABASE_PATH=/path/to/migallery.db bun scripts/access-aggregates.ts
 *
 * What it computes, from the tables alone (it does not import the app):
 * - `byRole`: the (account, album) pairs the OLD rule opens as "staff": every album for an `admin`
 *   or a `mitviste`;
 * - `byMembership`: the pairs the NEW rule opens: every album for an `admin`, and for a member of
 *   an association that owns the album with `can_see_all`;
 * - `staffAlbumPairsEqual`: the two sets are the same. Before the deploy this is the proof that the
 *   memberships say what the role said; after S5 (the role untouched) it stays true. Once S5b has
 *   retired the label (`userVersion` 6, `legacyLabelRetired`) the old rule has nothing left to read,
 *   so it is `null` and the proof is the unchanged `byMembership` digest across the migration;
 * - `rights`: how many accounts hold each right anywhere (platform admins excluded), and
 *   `mitvistesWithoutMembership`, which must be 0 once S5 has run;
 * - `assetOwners` (S6c): how many photos have a recorded owning association, and how many of those
 *   name an association other than MiTV. Counts only. A file that has not started on S6c has no
 *   table (`present: false`); the rule "no row = MiTV" makes that the same answer as zero rows;
 * - `campus` (campus chantier): counts only. `usersWithCampus` per campus and `usersWithoutCampus`, `campusGrants`
 *   (`album_permissions` rows of kind `campus`: 0 until a person opens an album to a campus) and
 *   `formationGrantValues` (how many albums hold each formation value). The album campus LABEL is
 *   retired (`user_version` 10, the table is gone): across that migration `byMembership`, `rights`,
 *   `members` and `campusGrants` must be IDENTICAL, and so must `everyViewer`;
 * - `selection` (one visibility question, `user_version` 11): counts only. `albumsWithRows` and the rows
 *   per kind (`user`, `campus`, `formation_all` = WHOLE formations, `promo_all` = WHOLE promos, `pair` = formation
 *   AND promo; legacy `formation` + `promo` rows are the old cross product and are rewritten as pairs). Across the migration that turned the old formation x promo cross product into pair
 *   rows `everyViewer` (pairs, digest, `perRule`) and `byMembership` must be IDENTICAL: the proof that
 *   no album opened or closed for anybody. Run the OLD bundle on the old file and this one on the new;
 * - `ownership` (S7 co-ownership): `albumsWithOneOwner`, `albumsWithSeveralOwners` and
 *   `albumsWithoutOwner`. Counts only;
 * - `everyViewer`: EVERY account against EVERY album, through the app's own rule (`grantRule`,
 *   `src/lib/album-rule.ts`, the pure half of `explainAlbumAccess`), as a signed-in viewer holding
 *   no link: `pairs` and `digest` of the (account, album) pairs it opens, and `perRule` (how many
 *   pairs each rule opens). `byMembership` covers the staff only; this one covers the promo, the
 *   formation, the campus and the user grants, so a migration that must not change who sees what
 *   is proved for everybody. An account's promo, formation or campus that changes between the two
 *   runs moves it (a sign-in refreshes them), which is why it is taken right before and right after.
 *
 * In the production container the app's sources are not there: bundle it first, the rule inlined,
 *
 *   bun build scripts/access-aggregates.ts --target=bun --outfile=access-aggregates.js
 *
 * and copy the one file in (docs/wiki/governance.md, "The production check").
 */
import { createHash } from 'node:crypto';
import { effectiveVisibility, grantRule, type AlbumGrant } from '#lib/album-rule.ts';
import { RIGHT_COLUMN, isPlatformAdmin } from '#lib/rights.ts';

/** SHA-256 of a sorted list of strings: a digest that says "same set" and nothing else. */
export function digest(lines: string[]): string {
  const h = createHash('sha256');
  for (const line of [...lines].sort()) {
    h.update(line);
    h.update('\n');
  }
  return h.digest('hex');
}

/** The opaque form of an account id inside a digest: the id itself never leaves the process. */
export const opaque = (id: string): string =>
  createHash('sha256').update(`user:${id}`).digest('hex').slice(0, 16);

/**
 * The aggregates of one open SQLite connection (anything with `prepare(sql).all()`), pure: the
 * tests call it on a throwaway file.
 */
/** The part of a SQLite connection this script uses (bun:sqlite and the app's wrapper both fit). */
export interface Queryable {
  prepare(sql: string): { all(...args: unknown[]): unknown[] };
}

export function computeAggregates(db: Queryable) {
  const all = <T = Record<string, number>>(sql: string): T[] => db.prepare(sql).all() as T[];
  const userVersion = all<{ user_version: number }>('PRAGMA user_version')[0].user_version;
  const albums = all<{ id: string }>('SELECT id FROM albums').map((r) => r.id);
  const users = all<{ id_user: string; role: string }>('SELECT id_user, role FROM users');
  const pairs = (predicate: (u: { id_user: string; role: string }) => boolean | Set<string>) => {
    const lines: string[] = [];
    for (const u of users) {
      const owned = predicate(u);
      if (owned === true) {
        for (const a of albums) lines.push(`${opaque(u.id_user)}|${a}`);
      } else if (owned) {
        for (const a of owned) lines.push(`${opaque(u.id_user)}|${a}`);
      }
    }
    return { pairs: lines.length, digest: digest(lines) };
  };
  const seeAll = new Map<string, Set<string>>();
  for (const r of all<{ id_user: string; album_id: string }>(
    `SELECT m.id_user AS id_user, o.album_id AS album_id
       FROM association_members m JOIN album_owners o ON o.association_id = m.association_id
      WHERE m.can_see_all = 1`
  )) {
    const set = seeAll.get(r.id_user) ?? new Set<string>();
    set.add(r.album_id);
    seeAll.set(r.id_user, set);
  }
  const byRole = pairs((u) => u.role === 'admin' || u.role === 'mitviste');
  const byMembership = pairs((u) => (u.role === 'admin' ? true : (seeAll.get(u.id_user) ?? false)));
  const everyViewer = everyViewerPairs(db, seeAll);
  const rights: Record<string, number> = {};
  for (const [right, column] of Object.entries(RIGHT_COLUMN)) {
    rights[right] = all(
      `SELECT COUNT(DISTINCT m.id_user) AS n FROM association_members m
         JOIN users u ON u.id_user = m.id_user
        WHERE m.${column} = 1 AND u.role != 'admin'`
    )[0].n;
  }
  const assetOwnersPresent =
    all(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'asset_owners'`)[0]
      .n > 0;
  const assetOwners = assetOwnersPresent
    ? {
        present: true,
        rows: all('SELECT COUNT(*) AS n FROM asset_owners')[0].n,
        outsideMitv: all("SELECT COUNT(*) AS n FROM asset_owners WHERE association_id != 'mitv'")[0]
          .n,
      }
    : { present: false, rows: 0, outsideMitv: 0 };
  const hasTable = (name: string) =>
    all(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = '${name}'`)[0].n >
    0;
  const hasCampusColumn = all<{ name: string }>('PRAGMA table_info(users)').some(
    (c) => c.name === 'campus'
  );
  const perUserCampus = (campus: string) =>
    all(`SELECT COUNT(*) AS n FROM users WHERE campus = '${campus}'`)[0].n;
  const formationValues: Record<string, number> = {};
  const hasPermissions = hasTable('album_permissions');
  for (const r of all<{ value: string; n: number }>(
    hasPermissions
      ? "SELECT lower(trim(value)) AS value, COUNT(DISTINCT album_id) AS n FROM album_permissions WHERE kind = 'formation' GROUP BY lower(trim(value))"
      : 'SELECT 1 AS value, 0 AS n WHERE 0'
  )) {
    formationValues[r.value] = r.n;
  }
  const campus = {
    usersWithCampus: hasCampusColumn
      ? { 'saint-etienne': perUserCampus('saint-etienne'), gardanne: perUserCampus('gardanne') }
      : null,
    usersWithoutCampus: hasCampusColumn
      ? all('SELECT COUNT(*) AS n FROM users WHERE campus IS NULL')[0].n
      : null,
    campusGrants: hasPermissions
      ? all("SELECT COUNT(*) AS n FROM album_permissions WHERE kind = 'campus'")[0].n
      : 0,
    formationGrantValues: formationValues,
  };
  return {
    userVersion,
    users: users.length,
    albums: albums.length,
    albumsWithoutOwner: all(
      'SELECT COUNT(*) AS n FROM albums a WHERE NOT EXISTS (SELECT 1 FROM album_owners o WHERE o.album_id = a.id)'
    )[0].n,
    admins: users.filter((u) => u.role === 'admin').length,
    mitvistes: users.filter((u) => u.role === 'mitviste').length,
    mitvistesWithoutMembership: all(
      `SELECT COUNT(*) AS n FROM users u WHERE u.role = 'mitviste'
         AND NOT EXISTS (SELECT 1 FROM association_members m WHERE m.id_user = u.id_user)`
    )[0].n,
    members: all('SELECT COUNT(*) AS n FROM association_members')[0].n,
    byRole,
    byMembership,
    legacyLabelRetired: userVersion >= 6,
    staffAlbumPairsEqual: userVersion >= 6 ? null : byRole.digest === byMembership.digest,
    rights,
    assetOwners,
    campus,
    selection: selectionCounts(all, hasPermissions),
    ownership: {
      albumsWithOneOwner: all(
        'SELECT COUNT(*) AS n FROM (SELECT album_id FROM album_owners GROUP BY album_id HAVING COUNT(*) = 1)'
      )[0].n,
      albumsWithSeveralOwners: all(
        'SELECT COUNT(*) AS n FROM (SELECT album_id FROM album_owners GROUP BY album_id HAVING COUNT(*) > 1)'
      )[0].n,
    },
    everyViewer,
  };
}

/** Rows of the selection by kind, counts only (zeros on a file that has no table yet). */
function selectionCounts(
  all: <T = Record<string, number>>(sql: string) => T[],
  hasPermissions: boolean
) {
  const perKind: Record<string, number> = {
    user: 0,
    campus: 0,
    formation: 0,
    promo: 0,
    formation_all: 0,
    promo_all: 0,
    pair: 0,
  };
  if (!hasPermissions) {
    return { albumsWithRows: 0, rows: perKind };
  }
  for (const r of all<{ kind: string; n: number }>(
    "SELECT kind, COUNT(*) AS n FROM album_permissions WHERE kind IN ('user','campus','formation','promo','formation_all','promo_all','pair') GROUP BY kind"
  )) {
    perKind[r.kind] = r.n;
  }
  return {
    albumsWithRows: all(
      "SELECT COUNT(DISTINCT album_id) AS n FROM album_permissions WHERE kind IN ('user','campus','formation','promo','formation_all','promo_all','pair')"
    )[0].n,
    rows: perKind,
  };
}

/**
 * Every (account, album) pair the rule opens to a signed-in viewer without a link, digested. Staff
 * is the rule's step 4 read from the tables (platform admin, or `see_all` in an owning
 * association, `seeAll` above): the same answer `mayActOnAlbum` gives, without its live handle.
 */
function everyViewerPairs(db: Queryable, seeAll: Map<string, Set<string>>) {
  const all = <T>(sql: string): T[] => db.prepare(sql).all() as T[];
  const hasCampus = all<{ name: string }>('PRAGMA table_info(users)').some(
    (c) => c.name === 'campus'
  );
  const viewers = all<{
    id_user: string;
    role: string | null;
    formation: string | null;
    promo: number | null;
    campus: string | null;
  }>(
    `SELECT id_user, role, formation, promo, ${hasCampus ? 'campus' : 'NULL AS campus'} FROM users`
  );
  const grantsByAlbum = new Map<string, AlbumGrant[]>();
  for (const g of all<AlbumGrant & { album_id: string }>(
    "SELECT album_id, kind, value FROM album_permissions WHERE kind != 'tag'"
  )) {
    const list = grantsByAlbum.get(g.album_id) ?? [];
    list.push({ kind: g.kind, value: g.value });
    grantsByAlbum.set(g.album_id, list);
  }
  const albums = all<{ id: string; visibility: string | null }>(
    'SELECT id, visibility FROM albums'
  );
  const lines: string[] = [];
  const perRule: Record<string, number> = {};
  for (const v of viewers) {
    const who = opaque(v.id_user);
    for (const a of albums) {
      const staff = isPlatformAdmin(v.role) || (seeAll.get(v.id_user)?.has(a.id) ?? false);
      const answer = grantRule(
        v,
        effectiveVisibility(a.visibility),
        staff,
        grantsByAlbum.get(a.id) ?? []
      );
      if (answer.allowed) {
        lines.push(`${who}|${a.id}`);
        perRule[answer.rule] = (perRule[answer.rule] ?? 0) + 1;
      }
    }
  }
  return { pairs: lines.length, digest: digest(lines), perRule };
}

if (import.meta.main) {
  const { Database } = await import('bun:sqlite');
  const path = process.env.DATABASE_PATH;
  if (!path) {
    console.error('DATABASE_PATH is required (the file is opened read-only).');
    process.exit(2);
  }
  const db = new Database(path, { readonly: true });
  try {
    console.log(JSON.stringify(computeAggregates(db), null, 2));
  } finally {
    db.close();
  }
}
