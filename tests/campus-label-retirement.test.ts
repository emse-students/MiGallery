/**
 * The campus LABEL retirement (`retireCampusLabels`, user_version 9 -> 10): `album_campuses` is
 * dropped after a backup, the campus GRANT (`album_permissions` kind `campus`) is untouched, the
 * assertions roll everything back, it is idempotent, and THE GATE holds: no access answer moves
 * (S1's report and every S2 answer deep-equal before and after, not one grant row changes) and the
 * read-only counts script gives an identical access digest. Also the bare version-7 step.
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
let migration: typeof import('#lib/db/campus-label-retirement-migration.ts');
let step7: typeof import('#lib/db/campus-migration.ts');
let report: typeof import('#lib/server/admin-visibility.ts');
let albumsLib: typeof import('#lib/albums.ts');
let aggregates: typeof import('../scripts/access-aggregates.ts');

type Db = ReturnType<typeof database.getDatabase>;
const version = (db: Db) =>
  (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const hasLabelTable = (db: Db) =>
  !!db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE name IN ('album_campuses', 'idx_album_campuses_campus')"
    )
    .get();
const grantRows = (db: Db) =>
  db
    .prepare('SELECT album_id, kind, value FROM album_permissions ORDER BY album_id, kind, value')
    .all();
const backups = () =>
  readdirSync(join(dbDir, 'backups')).filter((f) =>
    f.startsWith('migallery_pre_campus_label_retirement_')
  );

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

/** The label table a version-9 file still has (schema.sql no longer creates it). */
const LABEL_TABLE = `CREATE TABLE IF NOT EXISTS album_campuses (
  album_id TEXT NOT NULL, campus TEXT NOT NULL, PRIMARY KEY (album_id, campus),
  FOREIGN KEY(album_id) REFERENCES albums(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS idx_album_campuses_campus ON album_campuses(campus);`;

/** Put the file back as v2.41 left it: version 9, the label table filled, the grants of the cases. */
function reset(db: Db) {
  db.exec('DROP TABLE IF EXISTS album_campuses');
  db.exec(
    'DELETE FROM album_permissions; DELETE FROM album_owners; DELETE FROM albums; DELETE FROM users;'
  );
  db.exec(LABEL_TABLE);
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
  // a real campus grant, which the retirement must leave exactly as it is
  grant.run(a(4), 'campus', 'gardanne');
  const label = db.prepare('INSERT INTO album_campuses (album_id, campus) VALUES (?, ?)');
  for (const [id] of CASES) label.run(id, 'saint-etienne');
  label.run(a(4), 'gardanne');
  addUser(db, 'u-plain');
  addUser(db, 'u-named');
  addUser(db, 'u-root', 'admin');
  addMember(db, 'u-staff');
  db.prepare("UPDATE users SET formation = 'ICM', promo = 2026 WHERE id_user = 'u-plain'").run();
  ownAllAlbums(db);
  db.exec('PRAGMA user_version = 9');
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
  migration = await import('#lib/db/campus-label-retirement-migration.ts');
  step7 = await import('#lib/db/campus-migration.ts');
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

describe('the retirement', () => {
  it('takes a backup first, drops the table and its index, and moves the file to 10', () => {
    const db = database.getDatabase();
    reset(db);
    const result = migration.retireCampusLabels(db);
    expect(version(db)).toBe(10);
    expect(hasLabelTable(db)).toBe(false);
    expect(result).toMatchObject({ ran: true, droppedLabels: CASES.length + 1 });
    // the backup is the file BEFORE: version 9, the labels still there
    expect(backups()).toHaveLength(1);
    const copy = database.openSqliteFile(join(dbDir, 'backups', backups()[0]));
    expect(version(copy)).toBe(9);
    expect(
      (copy.prepare('SELECT COUNT(*) AS n FROM album_campuses').get() as { n: number }).n
    ).toBe(CASES.length + 1);
    copy.close?.(true);
  });

  it('leaves album_permissions as it was, the campus grant included, and owners and albums', () => {
    const db = database.getDatabase();
    reset(db);
    const grants = grantRows(db);
    const owners = db.prepare('SELECT * FROM album_owners ORDER BY album_id').all();
    const albums = db.prepare('SELECT * FROM albums ORDER BY id').all();
    migration.retireCampusLabels(db);
    expect(grantRows(db)).toEqual(grants);
    expect(grantRows(db)).toContainEqual({ album_id: a(4), kind: 'campus', value: 'gardanne' });
    expect(db.prepare('SELECT * FROM album_owners ORDER BY album_id').all()).toEqual(owners);
    expect(db.prepare('SELECT * FROM albums ORDER BY id').all()).toEqual(albums);
  });

  it('is idempotent: a second run does nothing and takes no second backup', () => {
    const db = database.getDatabase();
    const before = readdirSync(join(dbDir, 'backups')).length;
    expect(migration.retireCampusLabels(db)).toMatchObject({ ran: false, droppedLabels: 0 });
    expect(readdirSync(join(dbDir, 'backups')).length).toBe(before);
  });

  it('drops the table again when an older image brought it back at version 10, keeping the ORIGINAL snapshot', () => {
    const db = database.getDatabase();
    const original = backups();
    expect(original).toHaveLength(1);
    db.exec(LABEL_TABLE);
    db.prepare("INSERT INTO album_campuses (album_id, campus) VALUES (?, 'gardanne')").run(a(1));
    expect(version(db)).toBe(10);
    expect(migration.retireCampusLabels(db)).toMatchObject({ ran: true, droppedLabels: 1 });
    expect(hasLabelTable(db)).toBe(false);
    // the original full-label snapshot is still there, and the return got its own file
    expect(backups()).toEqual(original);
    const returns = readdirSync(join(dbDir, 'backups')).filter((f) =>
      f.startsWith('migallery_pre_campus_label_return_')
    );
    expect(returns).toHaveLength(1);
    expect(/^migallery_pre_[a-z0-9_]+_\d{4}-/.test(returns[0])).toBe(true);
  });

  it('rolls everything back, version included, when the version write fails', () => {
    const db = database.getDatabase();
    reset(db);
    const failing = {
      ...db,
      exec: (sql: string) => {
        if (sql.startsWith('PRAGMA user_version = 10')) {
          throw new Error('disk full');
        }
        return db.exec(sql);
      },
    } as typeof db;
    expect(() => migration.retireCampusLabels(failing)).toThrow('disk full');
    expect(version(db)).toBe(9);
    expect(hasLabelTable(db)).toBe(true);
    expect((db.prepare('SELECT COUNT(*) AS n FROM album_campuses').get() as { n: number }).n).toBe(
      CASES.length + 1
    );
  });

  it('rolls back when its assertion fails (a grant row disappears under its hand)', () => {
    const db = database.getDatabase();
    reset(db);
    const grants = grantRows(db);
    const meddling = {
      ...db,
      exec: (sql: string) => {
        db.exec(sql);
        if (sql.startsWith('DROP TABLE IF EXISTS album_campuses')) {
          db.exec("DELETE FROM album_permissions WHERE kind = 'campus'");
        }
      },
    } as typeof db;
    expect(() => migration.retireCampusLabels(meddling)).toThrow(/assertions failed/);
    expect(version(db)).toBe(9);
    expect(hasLabelTable(db)).toBe(true);
    expect(grantRows(db)).toEqual(grants);
  });

  it('does not run before the notice tables step (version below 9)', () => {
    const db = database.getDatabase();
    reset(db);
    db.exec('PRAGMA user_version = 8');
    expect(migration.retireCampusLabels(db)).toMatchObject({ ran: false });
    expect(version(db)).toBe(8);
    expect(hasLabelTable(db)).toBe(true);
  });

  it('a restart on a version-9 file retires the label (the real startup path)', () => {
    const db = database.getDatabase();
    reset(db);
    database.resetDatabase();
    const again = database.getDatabase();
    expect(version(again)).toBe(10);
    expect(hasLabelTable(again)).toBe(false);
    expect(grantRows(again)).toContainEqual({ album_id: a(4), kind: 'campus', value: 'gardanne' });
  });
});

describe('the version-7 step is a bare bump', () => {
  it('moves a file at 6 to 7 writing nothing else, and leaves 7 and above alone', () => {
    const db = database.getDatabase();
    reset(db);
    const grants = grantRows(db);
    db.exec('PRAGMA user_version = 6');
    expect(step7.labelAlbumCampuses(db)).toBe(true);
    expect(version(db)).toBe(7);
    expect(grantRows(db)).toEqual(grants);
    expect(step7.labelAlbumCampuses(db)).toBe(false);
    db.exec('PRAGMA user_version = 5');
    expect(step7.labelAlbumCampuses(db)).toBe(false);
    expect(version(db)).toBe(5);
  });
});

describe('THE GATE: no access answer changes', () => {
  it('S1 report, every S2 answer and every grant are IDENTICAL before and after', () => {
    const db = database.getDatabase();
    reset(db);
    const before = snapshot();
    migration.retireCampusLabels(db);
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

  it('the counts script: access digest identical across the migration, campus grants unchanged', () => {
    const db = database.getDatabase();
    reset(db);
    const before = aggregates.computeAggregates(db);
    expect(before).toMatchObject({ userVersion: 9, campus: { campusGrants: 1 } });
    migration.retireCampusLabels(db);
    const after = aggregates.computeAggregates(db);
    expect(after.userVersion).toBe(10);
    expect(after.byMembership).toEqual(before.byMembership);
    expect(after.everyViewer).toEqual(before.everyViewer);
    expect(after.rights).toEqual(before.rights);
    expect(after.members).toBe(before.members);
    expect(after.campus).toEqual(before.campus);
    expect(after.ownership).toEqual({ albumsWithOneOwner: 10, albumsWithSeveralOwners: 0 });
    // counts only: nothing that points at a person or an album
    expect(JSON.stringify(after)).not.toMatch(/u-staff|u-plain|u-root|0000000/);
  });
});
