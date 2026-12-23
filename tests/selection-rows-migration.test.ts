/**
 * The selection rows migration (`convertToSelectionRows`, user_version 10 -> 11): the old formation
 * x promo CROSS PRODUCT becomes pair rows, and NO access answer moves, for any account or album.
 * Proven three ways: an independent copy of the old rule over every account x album, the counts
 * script's every-viewer digest (the production before/after check), and the migration's own
 * assertion, which rolls everything back when a row is corrupted.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser, ownAllAlbums } from './membership-helpers';

let dbDir: string;
let database: typeof import('#lib/db/database.ts');
let migration: typeof import('#lib/db/selection-rows-migration.ts');
let albumsLib: typeof import('#lib/albums.ts');
let aggregates: typeof import('../scripts/access-aggregates.ts');
type Db = ReturnType<typeof database.getDatabase>;

const a = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const version = (db: Db) =>
  (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const rows = (db: Db) =>
  db
    .prepare('SELECT album_id, kind, value FROM album_permissions ORDER BY album_id, kind, value')
    .all() as Array<{ album_id: string; kind: string; value: string }>;
const backups = () =>
  readdirSync(join(dbDir, 'backups')).filter((f) => f.startsWith('migallery_pre_selection_rows_'));

const ALBUMS: Array<[string, string, string, Array<[string, string]>]> = [
  // the cross product: 2 formations x 2 promos = 4 pairs, plus a named user and a campus grant
  [
    a(1),
    'cross',
    'private',
    [
      ['formation', 'ICM'],
      ['formation', 'ISMIN'],
      ['promo', '2026'],
      ['promo', '2027'],
      ['user', 'u-named'],
      ['campus', 'gardanne'],
    ],
  ],
  // formations and NO promo: opens nobody through that rule, and must STAY closed
  [a(2), 'formations only', 'private', [['formation', 'ICM']]],
  // promos and NO formation: the same, the other way round
  [a(3), 'promos only', 'private', [['promo', '2026']]],
  [
    a(4),
    'authenticated',
    'authenticated',
    [
      ['formation', 'ICM'],
      ['promo', '2026'],
    ],
  ],
  [a(5), 'no rows', 'private', []],
  // a stored formation with a trailing space never matched anybody; the pair must not either
  [
    a(6),
    'spaced',
    'private',
    [
      ['formation', 'icm '],
      ['promo', '2026'],
    ],
  ],
  [
    a(7),
    'unlisted',
    'unlisted',
    [
      ['formation', 'FISA'],
      ['promo', '2020'],
      ['tag', 'Promo 2020'],
    ],
  ],
  [
    a(8),
    'single pair',
    'private',
    [
      ['formation', 'ISMIN'],
      ['promo', '2027'],
    ],
  ],
];

const USERS: Array<[string, string | null, number | null, string | null]> = [
  ['u-icm26', 'ICM', 2026, null],
  ['u-icm27', 'ICM', 2027, null],
  ['u-ismin26', 'ISMIN', 2026, null],
  ['u-ismin27', 'ISMIN', 2027, null],
  ['u-ismin25', 'ISMIN', 2025, null],
  ['u-fisa20', 'FISA', 2020, null],
  ['u-lower', 'icm', 2026, null],
  ['u-gard', 'Master', 2019, 'gardanne'],
  ['u-named', 'Master', 2019, null],
  ['u-nofo', null, 2026, null],
  ['u-nopromo', 'ICM', null, null],
];

/** The OLD rule over the OLD rows, written out here independently of the migration's own copy. */
function oldRuleAllows(db: Db, userId: string, albumId: string): boolean {
  const v = db
    .prepare('SELECT id_user, role, formation, promo, campus FROM users WHERE id_user = ?')
    .get(userId) as {
    id_user: string;
    role: string;
    formation: string | null;
    promo: number | null;
    campus: string | null;
  };
  const al = db.prepare('SELECT visibility FROM albums WHERE id = ?').get(albumId) as {
    visibility: string;
  };
  if (v.role === 'admin') return true;
  const g = (kind: string) =>
    (
      db
        .prepare('SELECT value FROM album_permissions WHERE album_id = ? AND kind = ?')
        .all(albumId, kind) as Array<{ value: string }>
    ).map((r) => r.value);
  if (g('user').includes(v.id_user)) return true;
  const f = (v.formation ?? '').trim().toLowerCase();
  const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  if (
    f &&
    typeof v.promo === 'number' &&
    g('formation').some((x) => lower(x) === f) &&
    g('promo').includes(String(v.promo))
  ) {
    return true;
  }
  if (v.campus && g('campus').includes(v.campus)) return true;
  return al.visibility === 'authenticated';
}

/** Put the file back as v2.46 left it: version 10, the legacy rows, every kind of account. */
function reset(db: Db) {
  db.exec(
    'DELETE FROM album_permissions; DELETE FROM album_owners; DELETE FROM albums; DELETE FROM users;'
  );
  const album = db.prepare(
    'INSERT INTO albums (id, name, visibility, visible) VALUES (?, ?, ?, 1)'
  );
  const grant = db.prepare(
    'INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)'
  );
  for (const [id, name, vis, g] of ALBUMS) {
    album.run(id, name, vis);
    for (const [kind, value] of g) grant.run(id, kind, value);
  }
  for (const [id, formation, promo, campus] of USERS) {
    addUser(db, id);
    db.prepare('UPDATE users SET formation = ?, promo = ?, campus = ? WHERE id_user = ?').run(
      formation,
      promo,
      campus,
      id
    );
  }
  addUser(db, 'u-admin', 'admin');
  addMember(db, 'u-staff');
  ownAllAlbums(db);
  db.exec('PRAGMA user_version = 10');
}

/** Every (account, album) pair the OLD rule opens, as the counts script digests them. */
function oldDigest(db: Db) {
  const lines: string[] = [];
  const users = db.prepare('SELECT id_user FROM users').all() as Array<{ id_user: string }>;
  const albums = db.prepare('SELECT id FROM albums').all() as Array<{ id: string }>;
  const seeAll = new Set(
    (
      db
        .prepare(
          `SELECT m.id_user AS u, o.album_id AS al FROM association_members m
             JOIN album_owners o ON o.association_id = m.association_id WHERE m.can_see_all = 1`
        )
        .all() as Array<{ u: string; al: string }>
    ).map((r) => `${r.u}|${r.al}`)
  );
  for (const u of users) {
    for (const al of albums) {
      if (oldRuleAllows(db, u.id_user, al.id) || seeAll.has(`${u.id_user}|${al.id}`)) {
        lines.push(`${aggregates.opaque(u.id_user)}|${al.id}`);
      }
    }
  }
  return { pairs: lines.length, digest: aggregates.digest(lines) };
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-selection-rows-'));
  process.env.DATABASE_PATH = join(dbDir, 'rows.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  migration = await import('#lib/db/selection-rows-migration.ts');
  albumsLib = await import('#lib/albums.ts');
  aggregates = await import('../scripts/access-aggregates.ts');
  database.getDatabase();
});
afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('the conversion', () => {
  it('writes the 4 pairs of a 2 x 2 cross product, keeps the other rows, and moves the file to 11', () => {
    const db = database.getDatabase();
    reset(db);
    const result = migration.convertToSelectionRows(db);
    expect(version(db)).toBe(11);
    expect(result).toMatchObject({ ran: true, albumsConverted: 5, inertRowsDropped: 2 });
    expect(rows(db).filter((r) => r.album_id === a(1))).toEqual([
      { album_id: a(1), kind: 'campus', value: 'gardanne' },
      { album_id: a(1), kind: 'pair', value: 'ICM|2026' },
      { album_id: a(1), kind: 'pair', value: 'ICM|2027' },
      { album_id: a(1), kind: 'pair', value: 'ISMIN|2026' },
      { album_id: a(1), kind: 'pair', value: 'ISMIN|2027' },
      { album_id: a(1), kind: 'user', value: 'u-named' },
    ]);
    // no whole-formation or whole-promo row is left to widen anything
    expect(rows(db).filter((r) => r.kind === 'formation' || r.kind === 'promo')).toEqual([]);
    // tags are labels and stay
    expect(rows(db)).toContainEqual({ album_id: a(7), kind: 'tag', value: 'Promo 2020' });
  });

  it('formation rows with no promo (or the reverse) are dropped, never widened into a whole formation', () => {
    const db = database.getDatabase();
    reset(db);
    migration.convertToSelectionRows(db);
    expect(rows(db).filter((r) => r.album_id === a(2) || r.album_id === a(3))).toEqual([]);
    // an ICM account did not open the formations-only album before, and does not now
    const icm = { id_user: 'u-icm26', formation: 'ICM', promo: 2026 };
    expect(albumsLib.checkAlbumAccess(icm as never, { id: a(2), visibility: 'private' })).toBe(
      false
    );
    expect(albumsLib.checkAlbumAccess(icm as never, { id: a(3), visibility: 'private' })).toBe(
      false
    );
  });

  it('CHANGES NO ACCESS ANSWER: the old rule on the old rows equals the app rule on the new rows, every account x album', () => {
    const db = database.getDatabase();
    reset(db);
    const users = db.prepare('SELECT id_user FROM users').all() as Array<{ id_user: string }>;
    const before = new Map<string, boolean>();
    for (const u of users) {
      for (const [id] of ALBUMS) before.set(`${u.id_user}|${id}`, oldRuleAllows(db, u.id_user, id));
    }
    migration.convertToSelectionRows(db);
    let opened = 0;
    for (const u of users) {
      const viewer = db
        .prepare('SELECT id_user, role, formation, promo, campus FROM users WHERE id_user = ?')
        .get(u.id_user) as never;
      for (const [id, , vis] of ALBUMS) {
        const now = albumsLib.checkAlbumAccess(viewer, { id, visibility: vis });
        // staff are answered by membership, which the old oracle cannot see: compare the rest
        const staff = u.id_user === 'u-admin' || u.id_user === 'u-staff';
        if (!staff) expect(now, `${u.id_user} on ${id}`).toBe(before.get(`${u.id_user}|${id}`));
        if (now) opened += 1;
      }
    }
    // the fixture is not vacuous: the cross product opens for some and not for others
    expect(opened).toBeGreaterThan(20);
    const icm26 = db.prepare("SELECT * FROM users WHERE id_user = 'u-icm26'").get() as never;
    const ismin27 = db.prepare("SELECT * FROM users WHERE id_user = 'u-ismin27'").get() as never;
    const ismin25 = db.prepare("SELECT * FROM users WHERE id_user = 'u-ismin25'").get() as never;
    const open = (v: never, id: string) =>
      albumsLib.checkAlbumAccess(v, { id, visibility: 'private' });
    expect(open(icm26, a(1))).toBe(true);
    expect(open(ismin27, a(1))).toBe(true);
    // ISMIN 2025: its formation is in the cross product, its promo is not
    expect(open(ismin25, a(1))).toBe(false);
  });

  it('the counts script digest is IDENTICAL before and after: the production proof', () => {
    const db = database.getDatabase();
    reset(db);
    const before = oldDigest(db);
    migration.convertToSelectionRows(db);
    const after = aggregates.computeAggregates(db);
    expect(after.userVersion).toBe(11);
    expect(after.everyViewer.pairs).toBe(before.pairs);
    expect(after.everyViewer.digest).toBe(before.digest);
    // and the script counts the new rows, counts only
    expect(after.selection.rows).toMatchObject({ pair: 4 + 1 + 1 + 1 + 1, formation: 0, promo: 0 });
    expect(JSON.stringify(after)).not.toContain('u-icm26');
  });
});

describe('the safety of the migration', () => {
  it('takes a backup first: the file BEFORE, at version 10, with the old rows', () => {
    const db = database.getDatabase();
    reset(db);
    const prior = backups().length;
    migration.convertToSelectionRows(db);
    expect(backups()).toHaveLength(1);
    expect(prior).toBeLessThanOrEqual(1);
    const copy = database.openSqliteFile(join(dbDir, 'backups', backups()[0]));
    expect(version(copy)).toBe(10);
    expect(
      (
        copy
          .prepare(
            "SELECT COUNT(*) AS n FROM album_permissions WHERE kind IN ('formation','promo')"
          )
          .get() as { n: number }
      ).n
    ).toBeGreaterThan(0);
    copy.close?.(true);
  });

  it('is idempotent: a second run converts nothing, takes no backup, and moves no row', () => {
    const db = database.getDatabase();
    const files = readdirSync(join(dbDir, 'backups')).length;
    const grants = rows(db);
    expect(migration.convertToSelectionRows(db)).toMatchObject({ ran: false, pairsWritten: 0 });
    expect(readdirSync(join(dbDir, 'backups')).length).toBe(files);
    expect(rows(db)).toEqual(grants);
    // and a restart of the real startup path on a version-10 file converts it too
    reset(db);
    database.resetDatabase();
    const again = database.getDatabase();
    expect(version(again)).toBe(11);
    expect(rows(again).filter((r) => r.kind === 'pair')).toHaveLength(8);
  });

  it('a rewound file that already holds pair rows converts the rest and still compares equal', () => {
    const db = database.getDatabase();
    reset(db);
    db.prepare(
      "INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'pair', 'FISA|2020')"
    ).run(a(5));
    expect(migration.convertToSelectionRows(db).ran).toBe(true);
    expect(rows(db).filter((r) => r.album_id === a(5))).toEqual([
      { album_id: a(5), kind: 'pair', value: 'FISA|2020' },
    ]);
  });

  it('ROLLS BACK everything, version included, when an answer would move', () => {
    const db = database.getDatabase();
    reset(db);
    const before = rows(db);
    expect(() =>
      migration.convertToSelectionRows(db, {
        // corrupt the conversion: a cross-product pair goes missing, the ISMIN 2027 people would lose the album
        afterConvert: (d) =>
          d
            .prepare("DELETE FROM album_permissions WHERE album_id = ? AND value = 'ISMIN|2027'")
            .run(a(1)),
      })
    ).toThrow(/assertion failed/);
    expect(version(db)).toBe(10);
    expect(rows(db)).toEqual(before);
  });

  it('ROLLS BACK when a corruption WIDENS access too (a whole-formation row appears)', () => {
    const db = database.getDatabase();
    reset(db);
    const before = rows(db);
    expect(() =>
      migration.convertToSelectionRows(db, {
        afterConvert: (d) =>
          d
            .prepare(
              "INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'formation_all', 'ICM')"
            )
            .run(a(2)),
      })
    ).toThrow(/assertion failed/);
    expect(version(db)).toBe(10);
    expect(rows(db)).toEqual(before);
  });

  it('does not run below version 10 (the campus label retirement comes first)', () => {
    const db = database.getDatabase();
    reset(db);
    db.exec('PRAGMA user_version = 9');
    expect(migration.convertToSelectionRows(db)).toMatchObject({ ran: false });
    expect(version(db)).toBe(9);
    expect(rows(db).filter((r) => r.kind === 'pair')).toEqual([]);
  });
});

/** Every (account, album) answer of THE app rule on the rows as they are now. */
function ruleAnswers(db: Db): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const users = db
    .prepare('SELECT id_user, role, formation, promo, campus FROM users')
    .all() as Array<Record<string, unknown>>;
  for (const u of users) {
    for (const [id, , vis] of ALBUMS) {
      out[`${u.id_user}|${id}`] = albumsLib.checkAlbumAccess(u as never, {
        id,
        visibility: vis,
      });
    }
  }
  return out;
}

describe('a migration that does not commit never widens or closes anything (the legacy kinds keep their meaning)', () => {
  it('forced assertion failure: the rule answers exactly as before, and the next start tries again', () => {
    const db = database.getDatabase();
    reset(db);
    const before = ruleAnswers(db);
    expect(Object.values(before).some(Boolean)).toBe(true);
    expect(() =>
      migration.convertToSelectionRows(db, {
        afterConvert: (d) => d.prepare("DELETE FROM album_permissions WHERE kind = 'pair'").run(),
      })
    ).toThrow(/assertion failed for albums/);
    expect(version(db)).toBe(10);
    expect(ruleAnswers(db)).toEqual(before);
    // the retry, without the fault, converts
    expect(migration.convertToSelectionRows(db).ran).toBe(true);
    expect(ruleAnswers(db)).toEqual(before);
  });

  it('a file below 10 (migration refused) is served as before', () => {
    const db = database.getDatabase();
    reset(db);
    const before = ruleAnswers(db);
    db.exec('PRAGMA user_version = 9');
    expect(migration.convertToSelectionRows(db).ran).toBe(false);
    expect(ruleAnswers(db)).toEqual(before);
  });

  it('a backup that throws leaves the rows and the answers untouched', () => {
    const db = database.getDatabase();
    reset(db);
    const before = ruleAnswers(db);
    const rowsBefore = rows(db);
    const saved = process.env.BACKUP_DIR;
    process.env.BACKUP_DIR = join(dbDir, 'not-a-directory.txt');
    writeFileSync(join(dbDir, 'not-a-directory.txt'), 'x');
    try {
      let threw = false;
      try {
        migration.convertToSelectionRows(db);
      } catch {
        threw = true;
      }
      expect(version(db)).toBe(10);
      expect(rows(db)).toEqual(rowsBefore);
      expect(ruleAnswers(db)).toEqual(before);
      // whether the helper threw or skipped, nothing was converted without a backup
      expect(threw || rows(db).every((r) => r.kind !== 'pair')).toBe(true);
    } finally {
      process.env.BACKUP_DIR = saved;
    }
  });

  it('legacy formation and promo rows found at version 11 (a v10 image and an old editor) are converted at the start, AND meaning kept', () => {
    const db = database.getDatabase();
    reset(db);
    migration.convertToSelectionRows(db);
    expect(version(db)).toBe(11);
    // what an old editor writes after a rollback: formation ICM + promo 2027 (an AND under v10)
    const insert = db.prepare(
      'INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)'
    );
    insert.run(a(5), 'formation', 'ICM');
    insert.run(a(5), 'promo', '2027');
    const icm27 = { id_user: 'x', formation: 'ICM', promo: 2027 };
    const icm26 = { id_user: 'y', formation: 'ICM', promo: 2026 };
    const ismin27 = { id_user: 'z', formation: 'ISMIN', promo: 2027 };
    const ask = (v: object) =>
      albumsLib.checkAlbumAccess(v as never, { id: a(5), visibility: 'private' });
    // served as the old AND BEFORE any conversion: nobody gains the whole formation or the whole promo
    expect([ask(icm27), ask(icm26), ask(ismin27)]).toEqual([true, false, false]);
    const result = migration.convertToSelectionRows(db);
    expect(result).toMatchObject({ ran: true, albumsConverted: 1, pairsWritten: 1 });
    expect(rows(db).filter((r) => r.album_id === a(5))).toEqual([
      { album_id: a(5), kind: 'pair', value: 'ICM|2027' },
    ]);
    expect([ask(icm27), ask(icm26), ask(ismin27)]).toEqual([true, false, false]);
    // and a restart does nothing more
    expect(migration.convertToSelectionRows(db).ran).toBe(false);
  });

  it('a legacy promo that is no year matched nobody and is dropped, not turned into a pair', () => {
    const db = database.getDatabase();
    reset(db);
    migration.convertToSelectionRows(db);
    const insert = db.prepare(
      'INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)'
    );
    insert.run(a(5), 'formation', 'ICM');
    insert.run(a(5), 'promo', '20|26');
    const result = migration.convertToSelectionRows(db);
    expect(result).toMatchObject({ pairsWritten: 0, inertRowsDropped: 2 });
    expect(rows(db).filter((r) => r.album_id === a(5))).toEqual([]);
  });

  it('a MIXED album at 11 (formation_all + legacy formation/promo) converts, and the pre-v11 backup is kept', () => {
    const db = database.getDatabase();
    reset(db);
    migration.convertToSelectionRows(db);
    const first = backups();
    expect(first).toHaveLength(1);
    const insert = db.prepare(
      'INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)'
    );
    insert.run(a(5), 'formation_all', 'ISMIN');
    insert.run(a(5), 'formation', 'ICM');
    insert.run(a(5), 'promo', '2026');
    const result = migration.convertToSelectionRows(db);
    expect(result).toMatchObject({ ran: true, pairsWritten: 1 });
    expect(rows(db).filter((r) => r.album_id === a(5))).toEqual([
      { album_id: a(5), kind: 'formation_all', value: 'ISMIN' },
      { album_id: a(5), kind: 'pair', value: 'ICM|2026' },
    ]);
    // the snapshot a restore needs is the same file, untouched by the re-run
    expect(backups()).toEqual(first);
    expect(
      readdirSync(join(dbDir, 'backups')).filter((f) => f.startsWith('migallery_pre_legacy_rows_'))
    ).toHaveLength(1);
    const ismin = { id_user: 'q', formation: 'ISMIN', promo: 2020 };
    expect(albumsLib.checkAlbumAccess(ismin as never, { id: a(5), visibility: 'private' })).toBe(
      true
    );
  });

  it('grantRule on LEGACY rows answers exactly as the rule of before this slice (independent oracle), every account x album', () => {
    const db = database.getDatabase();
    reset(db);
    const users = db.prepare('SELECT id_user FROM users').all() as Array<{ id_user: string }>;
    let opened = 0;
    for (const u of users) {
      if (u.id_user === 'u-staff') continue; // staff is the see_all member, not a grant
      const viewer = db
        .prepare('SELECT id_user, role, formation, promo, campus FROM users WHERE id_user = ?')
        .get(u.id_user) as never;
      for (const [id, , vis] of ALBUMS) {
        const now = albumsLib.checkAlbumAccess(viewer, { id, visibility: vis });
        expect(now, `${u.id_user} ${id}`).toBe(oldRuleAllows(db, u.id_user, id));
        if (now) opened += 1;
      }
    }
    expect(opened).toBeGreaterThan(10);
  });

  it('a backup taken after another process migrated never replaces the pre-v11 snapshot', () => {
    const db = database.getDatabase();
    reset(db);
    migration.convertToSelectionRows(db);
    const first = backups();
    expect(first).toHaveLength(1);
    // rewind to v10 with legacy rows, and let "another process" commit version 11 between the
    // first read and the backup
    db.prepare('INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)').run(
      a(5),
      'formation',
      'ICM'
    );
    db.prepare('INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)').run(
      a(5),
      'promo',
      '2027'
    );
    db.exec('PRAGMA user_version = 10');
    migration.convertToSelectionRows(db, {
      beforeBackup: (d) => d.exec('PRAGMA user_version = 11'),
    });
    expect(backups()).toEqual(first);
    expect(
      readdirSync(join(dbDir, 'backups')).filter((f) => f.startsWith('migallery_pre_legacy_rows_'))
    ).toHaveLength(1);
  });
});
