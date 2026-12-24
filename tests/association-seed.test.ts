/**
 * S3: the association tables and the one-time seed of MiTV (`seedAssociations`, user_version 2 -> 3).
 * A pre-S3 file is rebuilt (tables dropped, version put back to 2), then started again. The seed
 * must keep every access answer IDENTICAL (S1's report and S2's per-member listing answers), take a
 * backup first, assert its counts, and run once.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, ownAllAlbums } from './membership-helpers';

const a = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ALBUMS: Array<[string, string, string, number, number]> = [
  [a(1), 'private', 'private', 1, 0],
  [a(2), 'open', 'authenticated', 1, 0],
  [a(3), 'legacy', 'unlisted', 1, 1],
  [a(4), 'hidden', 'authenticated', 0, 0],
  [a(5), 'pair', 'private', 1, 0],
];

let dbDir: string;
let file: string;
let database: typeof import('#lib/db/database.ts');
let report: typeof import('#lib/server/admin-visibility.ts');
let albumsLib: typeof import('#lib/albums.ts');

/** Everything an admin sees about access: S1's report plus, per member and visitor, S2's answers. */
function snapshot() {
  const db = database.getDatabase();
  const viewers = (
    db
      .prepare('SELECT id_user, role, formation, promo FROM users ORDER BY id_user')
      .all() as Array<{
      id_user: string;
      role: string;
      formation: string | null;
      promo: number | null;
    }>
  ).map((u) => ({ id_user: u.id_user, role: u.role, formation: u.formation, promo: u.promo }));
  const albums = db
    .prepare('SELECT id, visibility, visible FROM albums ORDER BY id')
    .all() as Array<{
    id: string;
    visibility: string;
    visible: number;
  }>;
  const answers = [null, ...viewers].map((v) =>
    albums.map((al) => albumsLib.explainAlbumAccess(v as never, al, { listing: true }))
  );
  return { report: report.visibilityReport(1), answers };
}

function reopen(mutate?: (db: ReturnType<typeof database.getDatabase>) => void) {
  database.resetDatabase();
  if (mutate) {
    const raw = database.openSqliteFile(file);
    mutate(raw);
    raw.close?.(true);
  }
  return database.getDatabase();
}

/**
 * Put the file back as it was before S3: no association tables, version 2, and the two staff
 * accounts holding the `mitviste` role again (S5 turns it into a membership when it runs).
 */
const preS3 = (raw: ReturnType<typeof database.getDatabase>) => {
  raw.exec(
    "DROP TABLE album_owners; DROP TABLE association_members; DROP TABLE associations; PRAGMA user_version = 2; UPDATE users SET role = 'mitviste' WHERE id_user LIKE 'u-staff-%';"
  );
};

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-assoc-seed-'));
  file = join(dbDir, 'seed.db');
  process.env.DATABASE_PATH = file;
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  report = await import('#lib/server/admin-visibility.ts');
  albumsLib = await import('#lib/albums.ts');
  const db = database.getDatabase();
  const album = db.prepare(
    'INSERT INTO albums (id, name, visibility, visible, legacy_link_open) VALUES (?, ?, ?, ?, ?)'
  );
  for (const row of ALBUMS) {
    album.run(...row);
  }
  db.prepare('INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)').run(
    a(5),
    'pair',
    'InfoCom|2027'
  );
  const user = db.prepare(
    'INSERT INTO users (id_user, name, role, formation, promo) VALUES (?, ?, ?, ?, ?)'
  );
  user.run('u-plain', 'Plain', 'user', null, null);
  user.run('u-pair', 'Pair', 'user', 'InfoCom', 2027);
  // Today's staff: ordinary accounts holding the MiTV membership (the role is retired at S5).
  user.run('u-staff-1', 'Staff one', 'user', null, null);
  user.run('u-staff-2', 'Staff two', 'user', 'InfoCom', 2026);
  user.run('u-admin', 'Admin', 'admin', null, null);
  addMember(db, 'u-staff-1');
  addMember(db, 'u-staff-2');
  ownAllAlbums(db);
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('S3 the association seed', () => {
  it('a fresh start has the tables, MiTV, and is already at user_version 12 (S4, S5, S5b, the campus steps, the photos_id retirement, the notice tables, the selection rows and the audience defaults follow the seed)', () => {
    const db = database.getDatabase();
    expect(db.prepare('SELECT id, name FROM associations').all()).toEqual([
      { id: 'mitv', name: 'MiTV' },
    ]);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(
      12
    );
  });

  it('changes NO access answer: the S1 report and every S2 listing answer are identical', () => {
    const before = snapshot();
    const db = reopen(preS3);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(
      12
    );
    expect(snapshot()).toEqual(before);
    // the proof is not vacuous: the report and the answers are non-trivial
    expect(before.report.length).toBe(ALBUMS.length);
    expect(before.answers.flat().some((x) => x.allowed)).toBe(true);
    expect(before.answers.flat().some((x) => !x.allowed)).toBe(true);
  });

  it("seeds exactly today's mitvistes with today's effective rights, and nobody else", () => {
    const db = reopen(preS3);
    const rows = db.prepare('SELECT * FROM association_members ORDER BY id_user').all() as Array<
      Record<string, number | string>
    >;
    expect(rows.map((r) => r.id_user)).toEqual(['u-staff-1', 'u-staff-2']);
    for (const r of rows) {
      expect(r).toMatchObject({
        association_id: 'mitv',
        can_upload: 1,
        can_manage_albums: 1,
        can_publish_outside: 1,
        can_moderate: 1,
        can_manage_members: 0,
        can_see_all: 1,
      });
    }
  });

  it('takes a backup BEFORE seeding: it holds the users and no member row', () => {
    reopen(preS3);
    const backups = readdirSync(join(dbDir, 'backups')).filter((f) =>
      f.startsWith('migallery_pre_associations_')
    );
    expect(backups.length).toBeGreaterThan(0);
    const copy = database.openSqliteFile(join(dbDir, 'backups', backups[backups.length - 1]));
    expect((copy.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n).toBe(5);
    expect(
      (copy.prepare('SELECT COUNT(*) AS n FROM association_members').get() as { n: number }).n
    ).toBe(0);
    copy.close?.(true);
  });

  it('runs once: a later start does not re-seed or take another backup', () => {
    const db = reopen(preS3);
    db.prepare("DELETE FROM association_members WHERE id_user = 'u-staff-1'").run();
    const count = () => readdirSync(join(dbDir, 'backups')).length;
    const backups = count();
    const again = reopen();
    expect(
      (again.prepare('SELECT COUNT(*) AS n FROM association_members').get() as { n: number }).n
    ).toBe(1);
    expect(count()).toBe(backups);
  });

  it('rolls back, version included, when the counts disagree', () => {
    reopen(preS3); // a complete seed first: two members
    // now a stray member in MiTV who is not a mitviste: the assertion must refuse
    const broken = reopen((raw) => {
      raw.exec(
        "INSERT OR IGNORE INTO association_members (association_id, id_user, created_at) VALUES ('mitv', 'u-plain', 1); PRAGMA user_version = 2; UPDATE users SET role = 'mitviste' WHERE id_user LIKE 'u-staff-%';"
      );
    });
    expect(
      (broken.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    ).toBe(2);
    expect(
      (broken.prepare('SELECT COUNT(*) AS n FROM association_members').get() as { n: number }).n
    ).toBe(3);
  });

  it('refuses to seed when the backup cannot be written: version stays 2, no member', () => {
    const blocker = join(dbDir, 'not-a-folder');
    writeFileSync(blocker, 'x');
    const saved = process.env.BACKUP_DIR;
    for (const f of readdirSync(join(dbDir, 'backups'))) {
      rmSync(join(dbDir, 'backups', f));
    }
    process.env.BACKUP_DIR = join(blocker, 'backups'); // a folder cannot be made under a file
    try {
      const db = reopen(preS3);
      expect(
        (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
      ).toBe(2);
      expect(
        (db.prepare('SELECT COUNT(*) AS n FROM association_members').get() as { n: number }).n
      ).toBe(0);
    } finally {
      process.env.BACKUP_DIR = saved;
    }
  });

  it('a start at user_version 1 reaches 6 in one start', () => {
    const db = reopen((raw) => {
      preS3(raw);
      raw.exec('PRAGMA user_version = 1');
    });
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(
      12
    );
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM association_members').get() as { n: number }).n
    ).toBe(2);
  });

  const backupFiles = () =>
    readdirSync(join(dbDir, 'backups')).filter((f) => f.startsWith('migallery_pre_associations_'));

  it('keeps ONE pre-seed backup, always the latest snapshot', () => {
    reopen(preS3);
    // a write at version 2 between two attempts: the next backup must contain it
    reopen((raw) => {
      preS3(raw);
      raw.exec("INSERT INTO users (id_user, name, role) VALUES ('u-between', 'Between', 'user')");
    });
    const files = backupFiles();
    expect(files.length).toBe(1);
    const copy = database.openSqliteFile(join(dbDir, 'backups', files[0]));
    expect(
      (
        copy.prepare("SELECT COUNT(*) AS n FROM users WHERE id_user = 'u-between'").get() as {
          n: number;
        }
      ).n
    ).toBe(1);
    copy.close?.(true);
  });

  it('never treats a leftover partial file as the backup, and removes it', () => {
    const stray = join(
      dbDir,
      'backups',
      'migallery_pre_associations_2000-01-01T00-00-00-000Z.db.tmp'
    );
    writeFileSync(stray, 'truncated');
    reopen(preS3);
    const files = readdirSync(join(dbDir, 'backups')).filter((f) =>
      f.startsWith('migallery_pre_associations_')
    );
    expect(files.length).toBe(1);
    expect(files[0].endsWith('.tmp')).toBe(false);
    const copy = database.openSqliteFile(join(dbDir, 'backups', files[0]));
    expect(
      (copy.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n
    ).toBeGreaterThan(1);
    copy.close?.(true);
  });

  it('takes no backup for a database with no account and no album, but does for albums alone', () => {
    const empty = database.openSqliteFile(join(dbDir, 'empty.db'));
    database.ensureSchema(empty); // fresh: reaches 3, nothing to back up
    empty.exec(
      'DROP TABLE album_owners; DROP TABLE association_members; DROP TABLE associations; PRAGMA user_version = 2;'
    );
    for (const f of backupFiles()) {
      rmSync(join(dbDir, 'backups', f));
    }
    database.ensureSchema(empty);
    expect(backupFiles().length).toBe(0);
    empty.exec(
      'DROP TABLE album_owners; DROP TABLE association_members; DROP TABLE associations; PRAGMA user_version = 2;'
    );
    empty.exec("INSERT INTO albums (id, name, visibility) VALUES ('only-album', 'x', 'private')");
    database.ensureSchema(empty);
    expect(backupFiles().length).toBe(1);
    empty.close?.(true);
  });

  it('does nothing when another process finished the seed between the check and the lock', async () => {
    const db = reopen();
    db.prepare('DELETE FROM association_members').run();
    let first = true;
    const racing = {
      ...db,
      prepare: (sql: string) => {
        if (first && sql === 'PRAGMA user_version') {
          first = false;
          return { get: () => ({ user_version: 2 }) } as never;
        }
        return db.prepare(sql);
      },
    } as typeof db;
    const { seedAssociations } = await import('#lib/db/association-migration.ts');
    expect(seedAssociations(racing).ran).toBe(false);
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM association_members').get() as { n: number }).n
    ).toBe(0);
  });
});
