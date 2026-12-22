/**
 * Retiring `users.photos_id` (`retirePhotosId`, user_version 7 -> 8, owner decision 2026-12-19) on a
 * file shaped like production at v2.43.0: the column, its unique index, the `face_erasures` journal
 * and its index, a populated users table, user_version 7. What it pins: the column, the index and
 * the journal are gone; every other user column and every row survive; a backup is taken first;
 * a rerun and a full `ensureSchema` are no-ops (nothing brings the column back); a file below 7 is
 * refused; a failed assertion rolls everything back; a fresh file has none of it.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';

let dbDir: string;
let database: typeof import('#lib/db/database.ts');
let migration: typeof import('#lib/db/photos-id-retirement-migration.ts');
let faceConsent: typeof import('#lib/server/face-consent.ts');

type Db = ReturnType<typeof database.getDatabase>;
const version = (db: Db) =>
  (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const columns = (db: Db, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const exists = (db: Db, type: 'table' | 'index', name: string) =>
  db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get(type, name) !== null;
const backups = () =>
  readdirSync(join(dbDir, 'backups')).filter((f) => f.startsWith('migallery_pre_photos_id_'));

const OTHER_USER_COLUMNS = [
  'id_user',
  'name',
  'first_name',
  'last_name',
  'photos_asset_id',
  'role',
  'promo',
  'formation',
  'campus',
  'locale',
  'photos_asset_source',
];

/** Put the file back as production v2.43.0 has it: the column, its index, the journal, version 7. */
function resetToV7(db: Db) {
  db.exec('DROP INDEX IF EXISTS idx_users_photos_id_unique');
  db.exec('DROP INDEX IF EXISTS idx_face_erasures_pending');
  db.exec('DROP TABLE IF EXISTS face_erasures');
  if (!columns(db, 'users').includes('photos_id')) {
    db.exec('ALTER TABLE users ADD COLUMN photos_id TEXT');
  }
  db.exec(
    `CREATE UNIQUE INDEX idx_users_photos_id_unique ON users(photos_id) WHERE photos_id IS NOT NULL;
     CREATE TABLE face_erasures (
       id INTEGER PRIMARY KEY, person_id TEXT, reason TEXT NOT NULL, requested_at INTEGER NOT NULL,
       attempts INTEGER NOT NULL DEFAULT 0, last_attempt_at INTEGER, last_error TEXT,
       done_at INTEGER, outcome TEXT);
     CREATE INDEX idx_face_erasures_pending ON face_erasures(done_at);`
  );
  db.exec('DELETE FROM face_consents; DELETE FROM users;');
  const user = db.prepare(
    `INSERT INTO users (id_user, name, first_name, last_name, photos_id, photos_asset_id,
       photos_asset_source, role, promo, formation, campus, locale)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  user.run(
    'u-linked',
    'Linked One',
    'Linked',
    'One',
    'p-0001',
    'asset-1',
    'chosen',
    'user',
    2026,
    'ICM',
    'saint-etienne',
    'fr'
  );
  user.run(
    'u-other',
    'Other Two',
    'Other',
    'Two',
    'p-0002',
    null,
    null,
    'admin',
    2024,
    'ISMIN',
    'gardanne',
    'en'
  );
  user.run('u-plain', 'Plain Three', null, null, null, null, null, 'user', null, null, null, null);
  db.exec('PRAGMA user_version = 7');
}

const snapshot = (db: Db) =>
  db.prepare(`SELECT ${OTHER_USER_COLUMNS.join(', ')} FROM users ORDER BY id_user`).all() as Array<
    Record<string, unknown>
  >;

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-photos-id-'));
  process.env.DATABASE_PATH = join(dbDir, 'photos-id.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  migration = await import('#lib/db/photos-id-retirement-migration.ts');
  faceConsent = await import('#lib/server/face-consent.ts');
  database.getDatabase();
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
  delete process.env.BACKUP_DIR;
});

beforeEach(() => {
  resetToV7(database.getDatabase());
});

describe('a fresh file', () => {
  it('has neither the column, the index, nor the journal, and sits at version 10 (the notice tables and the campus label retirement follow)', () => {
    // The shared test file is reshaped to v7 around every test: build another one from nothing.
    const fresh = database.openSqliteFile(join(dbDir, 'fresh.db'));
    try {
      database.ensureSchema(fresh);
      expect(columns(fresh, 'users')).not.toContain('photos_id');
      expect(exists(fresh, 'index', 'idx_users_photos_id_unique')).toBe(false);
      expect(exists(fresh, 'table', 'face_erasures')).toBe(false);
      expect(version(fresh)).toBe(10);
    } finally {
      fresh.close?.();
    }
  });
});

describe('retirePhotosId on a v7 file', () => {
  it('drops the column, the unique index and the journal; keeps every other column and row', () => {
    const db = database.getDatabase();
    const before = snapshot(db);
    expect(columns(db, 'users')).toContain('photos_id');
    expect(exists(db, 'index', 'idx_users_photos_id_unique')).toBe(true);

    const result = migration.retirePhotosId(db);

    expect(result).toMatchObject({ ran: true, droppedColumn: true, droppedJournal: true });
    expect(columns(db, 'users')).not.toContain('photos_id');
    expect(exists(db, 'index', 'idx_users_photos_id_unique')).toBe(false);
    expect(exists(db, 'table', 'face_erasures')).toBe(false);
    expect(exists(db, 'index', 'idx_face_erasures_pending')).toBe(false);
    expect(version(db)).toBe(8);
    // Same rows, same values in every column that is left.
    expect(snapshot(db)).toEqual(before);
    expect(columns(db, 'users').sort()).toEqual([...OTHER_USER_COLUMNS].sort());
    // A backup was taken first, and it still holds the old shape (the operator's rollback).
    expect(backups()).toHaveLength(1);
  });

  it('is a no-op on a second run: no backup, nothing changed', () => {
    const db = database.getDatabase();
    migration.retirePhotosId(db);
    const files = backups();
    const after = snapshot(db);

    expect(migration.retirePhotosId(db)).toMatchObject({ ran: false, backup: null });
    expect(backups()).toEqual(files);
    expect(snapshot(db)).toEqual(after);
    expect(version(db)).toBe(8);
  });

  it('ensureSchema runs it, and a later start does not bring the column back', () => {
    const db = database.getDatabase();
    database.ensureSchema(db);
    expect(columns(db, 'users')).not.toContain('photos_id');
    expect(exists(db, 'table', 'face_erasures')).toBe(false);
    expect(version(db)).toBe(10);
    database.ensureSchema(db);
    expect(columns(db, 'users')).not.toContain('photos_id');
    expect(exists(db, 'table', 'face_erasures')).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 3 });
  });

  it('passes on a file that already lost the column (a half-applied earlier start)', () => {
    const db = database.getDatabase();
    db.exec('DROP INDEX idx_users_photos_id_unique');
    db.exec('ALTER TABLE users DROP COLUMN photos_id');
    const result = migration.retirePhotosId(db);
    expect(result).toMatchObject({ ran: true, droppedColumn: false, droppedJournal: true });
    expect(version(db)).toBe(8);
  });

  it('refuses a file below version 7: the campus labelling comes first', () => {
    const db = database.getDatabase();
    db.exec('PRAGMA user_version = 6');
    expect(migration.retirePhotosId(db)).toMatchObject({ ran: false });
    expect(columns(db, 'users')).toContain('photos_id');
    expect(version(db)).toBe(6);
  });

  it('rolls everything back, version included, when a step cannot complete', () => {
    const db = database.getDatabase();
    // A view naming the column makes the drop impossible: the whole attempt must leave no trace.
    db.exec('CREATE VIEW v_photos_id_block AS SELECT photos_id FROM users');
    try {
      expect(() => migration.retirePhotosId(db)).toThrow();
      expect(columns(db, 'users')).toContain('photos_id');
      expect(exists(db, 'index', 'idx_users_photos_id_unique')).toBe(true);
      expect(exists(db, 'table', 'face_erasures')).toBe(true);
      expect(version(db)).toBe(7);
      expect(snapshot(db)).toHaveLength(3);
    } finally {
      db.exec('DROP VIEW v_photos_id_block');
    }
    // Once the obstacle is gone, the retry completes.
    expect(migration.retirePhotosId(db)).toMatchObject({ ran: true });
  });
});

describe('what no longer runs at every start', () => {
  it('the legacy consent backfill is gone: no consent row is invented', () => {
    const db = database.getDatabase();
    database.ensureSchema(db);
    expect(db.prepare('SELECT COUNT(*) AS n FROM face_consents').get()).toEqual({ n: 0 });
    expect(faceConsent).not.toHaveProperty('backfillLegacyConsents');
  });
});

describe('after a rollback to an older image', () => {
  it('drops the objects an older image brought back at version 8, with a fresh backup', () => {
    const db = database.getDatabase();
    migration.retirePhotosId(db);
    expect(backups()).toHaveLength(1);
    const [before] = backups();
    // The older image's ensureSchema re-adds the column, its index and the journal; the version stays 8.
    resetToV7(db);
    db.exec('PRAGMA user_version = 8');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); // a distinct millisecond stamp

    expect(migration.retirePhotosId(db)).toMatchObject({
      ran: true,
      droppedColumn: true,
      droppedJournal: true,
    });
    expect(columns(db, 'users')).not.toContain('photos_id');
    expect(exists(db, 'index', 'idx_users_photos_id_unique')).toBe(false);
    expect(exists(db, 'table', 'face_erasures')).toBe(false);
    expect(version(db)).toBe(8);
    // The name carries a millisecond stamp: a NEW snapshot replaced the first one.
    const after = backups();
    expect(after).toHaveLength(1);
    expect(after[0]).not.toBe(before);
    // And a clean file at 8 stays a no-op.
    expect(migration.retirePhotosId(db)).toMatchObject({ ran: false });
  });
});
