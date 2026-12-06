/**
 * The album-access upgrade on a database made BEFORE it (`upgradeAlbumAccess`): every existing album
 * keeps answering what it answered, and every existing API key keeps its reach. Run against a file
 * built with the old column set, then reopened, so a second start proves it is idempotent.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';

let dbDir: string;
let file: string;
let database: typeof import('#lib/db/database.ts');

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-access-migration-'));
  file = join(dbDir, 'old.db');
  process.env.DATABASE_PATH = join(dbDir, 'unused.db');
  database = await import('#lib/db/database.ts');
  const old = database.openSqliteFile(file);
  old.exec(`
    CREATE TABLE albums (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, date TEXT, location TEXT,
      visibility TEXT NOT NULL DEFAULT 'authenticated',
      visible INTEGER NOT NULL DEFAULT 1, cover_asset_id TEXT, cover_asset_type TEXT);
    CREATE TABLE api_keys (
      id INTEGER PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE, label TEXT, scopes TEXT,
      revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    INSERT INTO albums (id, name, visibility) VALUES ('a-unlisted', 'u', 'unlisted');
    INSERT INTO albums (id, name, visibility) VALUES ('a-unlisted-caps', 'u2', ' Unlisted ');
    INSERT INTO albums (id, name, visibility) VALUES ('a-private', 'p', 'private');
    INSERT INTO albums (id, name, visibility) VALUES ('a-open', 'o', 'authenticated');
    INSERT INTO albums (id, name, visibility) VALUES ('a-blank', 'b', '');
    INSERT INTO api_keys (key_hash, label, scopes, created_at) VALUES ('h1', 'canari', 'read', 1);
  `);
  database.ensureSchema(old);
  old.close?.(true);
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('the album-access upgrade on an old database', () => {
  it('keeps the bare-id link of every album that is unlisted today, and only of those', () => {
    const db = database.openSqliteFile(file);
    const rows = db.prepare('SELECT id, legacy_link_open AS open FROM albums ORDER BY id').all();
    db.close?.(true);
    expect(rows).toEqual([
      { id: 'a-blank', open: 0 },
      { id: 'a-open', open: 0 },
      { id: 'a-private', open: 0 },
      { id: 'a-unlisted', open: 1 },
      { id: 'a-unlisted-caps', open: 1 },
    ]);
  });

  it('writes the visibility a blank row was answering, so the new default changes nothing for it', () => {
    const db = database.openSqliteFile(file);
    const row = db.prepare("SELECT visibility FROM albums WHERE id = 'a-blank'").get() as {
      visibility: string;
    };
    db.close?.(true);
    expect(row.visibility).toBe('authenticated');
  });

  it('leaves an existing key unscoped, ownerless and without expiry', () => {
    const db = database.openSqliteFile(file);
    const key = db
      .prepare(
        'SELECT owner_id, expires_at, album_scope, last_used_at, last_used_kind FROM api_keys'
      )
      .get();
    db.close?.(true);
    expect(key).toEqual({
      owner_id: null,
      expires_at: null,
      album_scope: null,
      last_used_at: null,
      last_used_kind: null,
    });
  });

  it('is idempotent: a second start neither re-opens a rotated link nor rewrites anything', () => {
    const db = database.openSqliteFile(file);
    db.prepare("UPDATE albums SET legacy_link_open = 0 WHERE id = 'a-unlisted'").run();
    database.ensureSchema(db);
    const row = db
      .prepare("SELECT legacy_link_open AS open FROM albums WHERE id = 'a-unlisted'")
      .get();
    db.close?.(true);
    expect(row).toEqual({ open: 0 });
  });
});

describe('the upgrade is atomic', () => {
  it('a failure between the column and the flags leaves neither, so the next start does both', () => {
    const path = join(dbDir, 'atomic.db');
    const old = database.openSqliteFile(path);
    old.exec(`
      CREATE TABLE albums (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, date TEXT, location TEXT,
        visibility TEXT NOT NULL DEFAULT 'authenticated',
        visible INTEGER NOT NULL DEFAULT 1, cover_asset_id TEXT, cover_asset_type TEXT);
      INSERT INTO albums (id, name, visibility) VALUES ('u', 'u', 'unlisted');
      CREATE TRIGGER fail_flag BEFORE UPDATE ON albums BEGIN SELECT RAISE(ABORT, 'boom'); END;
    `);
    expect(() => database.ensureSchema(old)).toThrow();
    const columns = () =>
      (old.prepare('PRAGMA table_info(albums)').all() as Array<{ name: string }>).map(
        (c) => c.name
      );
    expect(columns()).not.toContain('legacy_link_open');
    old.exec('DROP TRIGGER fail_flag');
    database.ensureSchema(old);
    expect(old.prepare("SELECT legacy_link_open AS open FROM albums WHERE id = 'u'").get()).toEqual(
      {
        open: 1,
      }
    );
    old.close?.(true);
  });
});
