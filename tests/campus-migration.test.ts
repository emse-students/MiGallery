/**
 * Campus labelling (`labelAlbumCampuses`, user_version 6 -> 7). The mapping of every case, a backup
 * first, the assertions that roll everything back, idempotence, and THE GATE: no access answer
 * moves (S1's report and every S2 answer deep-equal before and after, no campus grant created) and
 * the read-only counts script gives an identical access digest.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser, ownAllAlbums } from './membership-helpers';

let dbDir: string;
let file: string;
let database: typeof import('#lib/db/database.ts');
let migration: typeof import('#lib/db/campus-migration.ts');
let report: typeof import('#lib/server/admin-visibility.ts');
let albumsLib: typeof import('#lib/albums.ts');
let aggregates: typeof import('../scripts/access-aggregates.ts');

type Db = ReturnType<typeof database.getDatabase>;
const version = (db: Db) =>
  (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const labelsOf = (db: Db, id: string) =>
  (
    db.prepare('SELECT campus FROM album_campuses WHERE album_id = ? ORDER BY campus').all(id) as {
      campus: string;
    }[]
  ).map((r) => r.campus);
const backups = () =>
  readdirSync(join(dbDir, 'backups')).filter((f) => f.startsWith('migallery_pre_campus_labels_'));

const a = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** id, formations granted. Every case of the owner's mapping, plus a pair with promos. */
const CASES: Array<[string, string, string[]]> = [
  [a(1), 'icm', ['ICM']],
  [a(2), 'fisa', ['FISA']],
  [a(3), 'icm and fisa', ['ICM', 'FISA']],
  [a(4), 'ismin', ['ISMIN']],
  [a(5), 'mixed', ['ICM', 'ISMIN']],
  [a(6), 'none', []],
  [a(7), 'master', ['Master']],
  [a(8), 'autre and ismin', ['Autre', 'ISMIN']],
  [a(9), 'lowercase', ['icm ']],
];

/** Put the file back as v2.38 left it: version 6, no label table content, the grants of the cases. */
function reset(db: Db) {
  db.exec(
    'DELETE FROM album_campuses; DELETE FROM album_permissions; DELETE FROM album_owners; DELETE FROM albums; DELETE FROM users;'
  );
  const album = db.prepare(
    'INSERT INTO albums (id, name, visibility, visible) VALUES (?, ?, ?, 1)'
  );
  const grant = db.prepare(
    'INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)'
  );
  for (const [id, name, formations] of CASES) {
    album.run(id, name, 'private');
    for (const f of formations) grant.run(id, 'formation', f);
    if (formations.length > 0) grant.run(id, 'promo', '2026');
  }
  album.run(a(20), 'open', 'authenticated');
  grant.run(a(1), 'user', 'u-named');
  addUser(db, 'u-plain');
  addUser(db, 'u-named');
  addUser(db, 'u-root', 'admin');
  addMember(db, 'u-staff');
  db.prepare("UPDATE users SET formation = 'ICM', promo = 2026 WHERE id_user = 'u-plain'").run();
  ownAllAlbums(db);
  db.exec('PRAGMA user_version = 6');
}

function snapshot() {
  const db = database.getDatabase();
  const viewers = db
    .prepare('SELECT id_user, role, formation, promo, campus FROM users ORDER BY id_user')
    .all() as Array<{ id_user: string }>;
  const albums = db
    .prepare('SELECT id, visibility, visible FROM albums ORDER BY id')
    .all() as Array<{ id: string; visibility: string; visible: number }>;
  const answers = [null, ...viewers].map((v) =>
    albums.map((al) => albumsLib.explainAlbumAccess(v as never, al, { listing: true }))
  );
  const grants = db
    .prepare('SELECT album_id, kind, value FROM album_permissions ORDER BY album_id, kind, value')
    .all();
  return { report: report.visibilityReport(1), answers, grants };
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-campus-labels-'));
  file = join(dbDir, 'campus.db');
  process.env.DATABASE_PATH = file;
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  migration = await import('#lib/db/campus-migration.ts');
  report = await import('#lib/server/admin-visibility.ts');
  albumsLib = await import('#lib/albums.ts');
  aggregates = await import('../scripts/access-aggregates.ts');
  database.getDatabase();
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('the every-viewer digest of the counts script', () => {
  it('is the app rule, pair by pair, for every account and every album', () => {
    const db = database.getDatabase();
    reset(db);
    // every rule the digest must read: a campus grant and a viewer on that campus, a viewer on the
    // other one, an unlisted album, a stored formation in capitals, a mixed-case admin role
    const grant = db.prepare(
      'INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)'
    );
    grant.run(a(6), 'campus', 'gardanne');
    grant.run(a(6), 'tag', 'u-plain');
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'link', 'unlisted', 0)"
    ).run(a(21));
    grant.run(a(21), 'formation', 'ICM');
    grant.run(a(21), 'promo', '2026');
    addUser(db, 'u-gardanne');
    addUser(db, 'u-saint');
    addUser(db, 'u-Root', 'Admin');
    db.prepare("UPDATE users SET campus = 'gardanne' WHERE id_user = 'u-gardanne'").run();
    db.prepare("UPDATE users SET campus = 'saint-etienne' WHERE id_user = 'u-saint'").run();
    ownAllAlbums(db);

    const viewers = db
      .prepare('SELECT id_user, role, formation, promo, campus FROM users')
      .all() as Array<{ id_user: string }>;
    const albums = db.prepare('SELECT id, visibility FROM albums').all() as Array<{
      id: string;
      visibility: string;
    }>;
    const lines: string[] = [];
    const perRule: Record<string, number> = {};
    for (const v of viewers) {
      for (const al of albums) {
        const answer = albumsLib.explainAlbumAccess(v as never, al);
        if (answer.allowed) {
          lines.push(`${aggregates.opaque(v.id_user)}|${al.id}`);
          perRule[answer.rule] = (perRule[answer.rule] ?? 0) + 1;
        }
      }
    }
    const got = aggregates.computeAggregates(db).everyViewer;
    expect(got).toEqual({ pairs: lines.length, digest: aggregates.digest(lines), perRule });
    // and the fixture reaches every rule a signed-in viewer without a link can be opened by
    expect(Object.keys(perRule).sort()).toEqual([
      'authenticated',
      'campus_grant',
      'formation_and_promo',
      'staff',
      'user_grant',
    ]);
  });

  it('moves when one grant moves', () => {
    const db = database.getDatabase();
    reset(db);
    const before = aggregates.computeAggregates(db).everyViewer;
    db.prepare(
      "INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'user', 'u-plain')"
    ).run(a(7));
    const after = aggregates.computeAggregates(db).everyViewer;
    expect(after.pairs).toBe(before.pairs + 1);
    expect(after.digest).not.toBe(before.digest);
  });
});

describe('the labelling', () => {
  it('maps every case, takes a backup first, and moves the file to 7', () => {
    const db = database.getDatabase();
    reset(db);
    const result = migration.labelAlbumCampuses(db);
    expect(version(db)).toBe(7);
    expect(labelsOf(db, a(1))).toEqual(['saint-etienne']);
    expect(labelsOf(db, a(2))).toEqual(['saint-etienne']);
    expect(labelsOf(db, a(3))).toEqual(['saint-etienne']);
    expect(labelsOf(db, a(4))).toEqual(['gardanne']);
    expect(labelsOf(db, a(5))).toEqual(['gardanne', 'saint-etienne']);
    expect(labelsOf(db, a(6))).toEqual(['saint-etienne']);
    expect(labelsOf(db, a(7))).toEqual(['saint-etienne']);
    expect(labelsOf(db, a(8))).toEqual(['gardanne', 'saint-etienne']);
    expect(labelsOf(db, a(9))).toEqual(['saint-etienne']);
    expect(labelsOf(db, a(20))).toEqual(['saint-etienne']);
    // the report: counts only, and the formation values outside ICM, FISA and ISMIN by name
    expect(result).toMatchObject({
      ran: true,
      albums: 10,
      both: 2,
      withoutFormation: 2,
      perCampus: { 'saint-etienne': 9, gardanne: 3 },
      unknownFormations: { master: 1, autre: 1 },
    });
    // the backup is the file BEFORE: version 6, no label yet
    expect(backups()).toHaveLength(1);
    const copy = database.openSqliteFile(join(dbDir, 'backups', backups()[0]));
    expect(version(copy)).toBe(6);
    expect(
      (copy.prepare('SELECT COUNT(*) AS n FROM album_campuses').get() as { n: number }).n
    ).toBe(0);
    copy.close?.(true);
  });

  it('creates no campus grant, and not one grant row moves', () => {
    const db = database.getDatabase();
    expect(
      (
        db.prepare("SELECT COUNT(*) AS n FROM album_permissions WHERE kind = 'campus'").get() as {
          n: number;
        }
      ).n
    ).toBe(0);
  });

  it('is idempotent: a second run does nothing and takes no second backup', () => {
    const db = database.getDatabase();
    const before = readdirSync(join(dbDir, 'backups')).length;
    expect(migration.labelAlbumCampuses(db)).toMatchObject({ ran: false, albums: 0 });
    expect(readdirSync(join(dbDir, 'backups')).length).toBe(before);
  });

  it('rolls everything back, version included, when the transaction fails after the labels', () => {
    const db = database.getDatabase();
    reset(db);
    const failing = {
      ...db,
      exec: (sql: string) => {
        if (sql.startsWith('PRAGMA user_version = 7')) {
          throw new Error('disk full');
        }
        return db.exec(sql);
      },
    } as typeof db;
    expect(() => migration.labelAlbumCampuses(failing)).toThrow('disk full');
    expect(version(db)).toBe(6);
    expect((db.prepare('SELECT COUNT(*) AS n FROM album_campuses').get() as { n: number }).n).toBe(
      0
    );
  });

  it('rolls back when its assertion fails (a campus grant appears under its hand)', () => {
    const db = database.getDatabase();
    reset(db);
    const meddling = {
      ...db,
      prepare: (sql: string) => {
        const stmt = db.prepare(sql);
        if (sql.startsWith('INSERT OR IGNORE INTO album_campuses')) {
          return {
            run: (...args: unknown[]) => {
              db.prepare(
                "INSERT OR IGNORE INTO album_permissions (album_id, kind, value) VALUES (?, 'campus', 'gardanne')"
              ).run(args[0]);
              return stmt.run(...args);
            },
          } as never;
        }
        return stmt;
      },
    } as typeof db;
    expect(() => migration.labelAlbumCampuses(meddling)).toThrow(/assertions failed/);
    expect(version(db)).toBe(6);
    expect(
      (
        db.prepare("SELECT COUNT(*) AS n FROM album_permissions WHERE kind = 'campus'").get() as {
          n: number;
        }
      ).n
    ).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM album_campuses').get() as { n: number }).n).toBe(
      0
    );
  });

  it('does not run before the label retirement (version below 6)', () => {
    const db = database.getDatabase();
    reset(db);
    db.exec('PRAGMA user_version = 5');
    expect(migration.labelAlbumCampuses(db)).toMatchObject({ ran: false });
    expect(version(db)).toBe(5);
  });

  it('a restart on a version-6 file labels the albums (the real startup path)', () => {
    const db = database.getDatabase();
    reset(db);
    database.resetDatabase();
    const again = database.getDatabase();
    expect(version(again)).toBe(8);
    expect(labelsOf(again, a(4))).toEqual(['gardanne']);
  });
});

describe('THE GATE: no access answer changes', () => {
  it('S1 report, every S2 answer and every grant are IDENTICAL before and after', () => {
    const db = database.getDatabase();
    reset(db);
    const before = snapshot();
    migration.labelAlbumCampuses(db);
    const after = snapshot();
    expect(after.report).toEqual(before.report);
    expect(after.answers).toEqual(before.answers);
    expect(after.grants).toEqual(before.grants);
    // non-vacuous: someone is let in by a rule and someone is not
    expect(before.answers.flat().some((x) => x.allowed)).toBe(true);
    expect(before.answers.flat().some((x) => !x.allowed)).toBe(true);
  });

  it('the proof can fail: a campus grant added after DOES move an answer', () => {
    const db = database.getDatabase();
    const before = snapshot();
    db.prepare("UPDATE users SET campus = 'saint-etienne' WHERE id_user = 'u-named'").run();
    db.prepare(
      "INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'campus', 'saint-etienne')"
    ).run(a(5));
    expect(snapshot().answers).not.toEqual(before.answers);
  });

  it('the counts script: access digest identical across the migration, campus counts only', () => {
    const db = database.getDatabase();
    reset(db);
    const before = aggregates.computeAggregates(db);
    expect(before).toMatchObject({
      userVersion: 6,
      campus: { albumsWithoutLabel: 10, campusGrants: 0 },
    });
    migration.labelAlbumCampuses(db);
    const after = aggregates.computeAggregates(db);
    expect(after.userVersion).toBe(7);
    expect(after.byMembership).toEqual(before.byMembership);
    expect(after.everyViewer).toEqual(before.everyViewer);
    expect(after.rights).toEqual(before.rights);
    expect(after.members).toBe(before.members);
    expect(after.campus).toEqual({
      present: true,
      albumsPerLabel: { 'saint-etienne': 9, gardanne: 3 },
      albumsWithBothLabels: 2,
      albumsWithoutLabel: 0,
      usersWithCampus: { 'saint-etienne': 0, gardanne: 0 },
      usersWithoutCampus: 4,
      campusGrants: 0,
      formationGrantValues: { icm: 4, fisa: 2, ismin: 3, master: 1, autre: 1 },
    });
    // counts only: nothing that points at a person or an album
    expect(JSON.stringify(after)).not.toMatch(/u-staff|u-plain|u-root|0000000/);
  });
});
