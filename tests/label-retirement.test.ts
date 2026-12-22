/**
 * S5b: the legacy `mitviste` label is retired (`user_version` 5 -> 6). Backup first, REFUSES when a
 * labelled account belongs to no association (nothing written), rolls back as a whole on a failure
 * after the rewrite, idempotent, and the access digest of S5's read-only script is IDENTICAL before
 * and after (the label decided nothing: memberships already did).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser, ownAllAlbums } from './membership-helpers';

let dbDir: string;
let database: typeof import('#lib/db/database.ts');
let migration: typeof import('#lib/db/label-retirement-migration.ts');
let aggregates: typeof import('../scripts/access-aggregates.ts');

type Db = ReturnType<typeof database.getDatabase>;
const version = (db: Db) =>
  (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const roleOf = (db: Db, id: string) =>
  (db.prepare('SELECT role FROM users WHERE id_user = ?').get(id) as { role: string }).role;
const backups = () =>
  readdirSync(join(dbDir, 'backups')).filter((f) =>
    f.startsWith('migallery_pre_label_retirement_')
  );

/** Put the file back as v2.37.0 left it: version 5, the staff labelled, one stray label with no membership. */
function reset(db: Db, { stray }: { stray: boolean }) {
  db.exec('DELETE FROM association_members; DELETE FROM users; DELETE FROM albums;');
  db.prepare(
    "INSERT OR IGNORE INTO associations (id, name, created_at) VALUES ('mitv', 'MiTV', 1)"
  ).run();
  for (const id of ['staff-1', 'staff-2']) {
    addUser(db, id, 'mitviste');
    addMember(db, id);
  }
  addUser(db, 'plain', 'user');
  addUser(db, 'root', 'admin');
  if (stray) {
    addUser(db, 'stray', 'mitviste');
  }
  db.prepare(
    "INSERT INTO albums (id, name, visibility, visible) VALUES ('a1', 'one', 'private', 1), ('a2', 'two', 'authenticated', 1)"
  ).run();
  ownAllAlbums(db);
  db.exec('PRAGMA user_version = 5');
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-label-retirement-'));
  process.env.DATABASE_PATH = join(dbDir, 'retire.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  migration = await import('#lib/db/label-retirement-migration.ts');
  aggregates = await import('../scripts/access-aggregates.ts');
  database.getDatabase();
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('S5b the label retirement', () => {
  it('backs up first, rewrites every label to user, and moves the file to 6', () => {
    const db = database.getDatabase();
    reset(db, { stray: false });
    const result = migration.retireMitvisteLabel(db);
    expect(result).toMatchObject({ ran: true, retired: 2 });
    expect(version(db)).toBe(6);
    expect(roleOf(db, 'staff-1')).toBe('user');
    expect(roleOf(db, 'staff-2')).toBe('user');
    expect(roleOf(db, 'root')).toBe('admin');
    // the backup is the file BEFORE the rewrite: version 5, the labels still there
    expect(backups()).toHaveLength(1);
    const copy = database.openSqliteFile(join(dbDir, 'backups', backups()[0]));
    expect(version(copy)).toBe(5);
    expect(roleOf(copy, 'staff-1')).toBe('mitviste');
    copy.close?.(true);
  });

  it('is idempotent: a second run does nothing, and takes no second backup', () => {
    const db = database.getDatabase();
    const before = readdirSync(join(dbDir, 'backups')).length;
    expect(migration.retireMitvisteLabel(db)).toMatchObject({ ran: false, retired: 0 });
    expect(readdirSync(join(dbDir, 'backups')).length).toBe(before);
  });

  it('REFUSES while a labelled account belongs to no association: nothing written, version stays 5', () => {
    const db = database.getDatabase();
    reset(db, { stray: true });
    expect(() => migration.retireMitvisteLabel(db)).toThrow(/belong to no association/);
    expect(version(db)).toBe(5);
    expect(roleOf(db, 'staff-1')).toBe('mitviste');
    expect(roleOf(db, 'stray')).toBe('mitviste');
    // the next start retries, and succeeds once the account is a member
    addMember(db, 'stray');
    expect(migration.retireMitvisteLabel(db)).toMatchObject({ ran: true, retired: 3 });
    expect(roleOf(db, 'stray')).toBe('user');
  });

  it('rolls the rewrite back with the version when the transaction fails after it', () => {
    const db = database.getDatabase();
    reset(db, { stray: false });
    const failing = {
      ...db,
      exec: (sql: string) => {
        if (sql.startsWith('PRAGMA user_version = 6')) {
          throw new Error('disk full');
        }
        return db.exec(sql);
      },
    } as typeof db;
    expect(() => migration.retireMitvisteLabel(failing)).toThrow('disk full');
    expect(version(db)).toBe(5);
    expect(roleOf(db, 'staff-1')).toBe('mitviste');
    expect(roleOf(db, 'staff-2')).toBe('mitviste');
  });

  it('does not run before the membership catch-up (version below 5) and says so', () => {
    const db = database.getDatabase();
    reset(db, { stray: false });
    db.exec('PRAGMA user_version = 4');
    expect(migration.retireMitvisteLabel(db)).toMatchObject({ ran: false });
    expect(roleOf(db, 'staff-1')).toBe('mitviste');
    expect(version(db)).toBe(4);
  });

  it('does nothing when another process finished between the check and the lock', () => {
    const db = database.getDatabase();
    reset(db, { stray: false });
    let first = true;
    const racing = {
      ...db,
      prepare: (sql: string) => {
        if (first && sql === 'PRAGMA user_version') {
          first = false;
          return { get: () => ({ user_version: 5 }) } as never;
        }
        return db.prepare(sql);
      },
    } as typeof db;
    db.exec('PRAGMA user_version = 6');
    expect(migration.retireMitvisteLabel(racing)).toMatchObject({ ran: false });
    expect(roleOf(db, 'staff-1')).toBe('mitviste');
  });

  it('a restart on a version-5 file retires the label (the real startup path)', () => {
    const db = database.getDatabase();
    reset(db, { stray: false });
    database.resetDatabase();
    const again = database.getDatabase();
    expect(version(again)).toBe(10);
    expect(roleOf(again, 'staff-1')).toBe('user');
  });
});

describe('S5b the access digest does not move', () => {
  it('byMembership is IDENTICAL before and after the retirement, and nothing personal is printed', () => {
    const db = database.getDatabase();
    reset(db, { stray: false });
    const before = aggregates.computeAggregates(db);
    expect(before).toMatchObject({ userVersion: 5, mitvistes: 2, staffAlbumPairsEqual: true });
    migration.retireMitvisteLabel(db);
    const after = aggregates.computeAggregates(db);
    expect(after).toMatchObject({
      userVersion: 6,
      mitvistes: 0,
      legacyLabelRetired: true,
      staffAlbumPairsEqual: null,
    });
    expect(after.byMembership).toEqual(before.byMembership);
    expect(after.rights).toEqual(before.rights);
    expect(after.members).toBe(before.members);
    // non-vacuous: the digest covers real pairs (2 staff + the admin, over 2 albums)
    expect(after.byMembership.pairs).toBe(3 * 2);
    expect(JSON.stringify(after)).not.toMatch(/staff-|plain|root/);
  });
});
