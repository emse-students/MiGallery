/**
 * S4: every album has an owning association (`backfillAlbumOwners`, user_version 3 -> 4). A pre-S4
 * file is rebuilt (album_owners dropped, version put back to 3), then started again. The backfill
 * must keep every access answer IDENTICAL (S1's report and S2's listing answers), take a backup
 * first, assert that every album is owned exactly once, run once, and a newly created album is
 * owned by MiTV too.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember } from './membership-helpers';

const state = vi.hoisted(() => ({
  user: null as null | { id_user: string; role: string },
  ownerFails: false,
}));
vi.mock('#lib/db/album-owner-migration.ts', async (original) => {
  const real = await original<typeof import('#lib/db/album-owner-migration.ts')>();
  return {
    ...real,
    ownAlbumByDefault: (...args: Parameters<typeof real.ownAlbumByDefault>) => {
      if (state.ownerFails) {
        throw new Error('owner insert failed');
      }
      return real.ownAlbumByDefault(...args);
    },
  };
});
vi.mock('#lib/server/auth.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/auth.ts')>()),
  getCurrentUser: () => state.user,
}));
vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));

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
let owners: typeof import('#lib/db/album-owner-migration.ts');

type Db = ReturnType<typeof database.getDatabase>;
const version = (db: Db) =>
  (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const count = (db: Db, sql: string) => (db.prepare(sql).get() as { n: number }).n;

function snapshot() {
  const db = database.getDatabase();
  const viewers = db
    .prepare('SELECT id_user, role, formation, promo FROM users ORDER BY id_user')
    .all() as Array<{
    id_user: string;
    role: string;
    formation: string | null;
    promo: number | null;
  }>;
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

function reopen(mutate?: (db: Db) => void) {
  database.resetDatabase();
  if (mutate) {
    const raw = database.openSqliteFile(file);
    mutate(raw);
    raw.close?.(true);
  }
  return database.getDatabase();
}

/** Put the file back as it was before S4: no owner table, version 3. */
const preS4 = (raw: Db) => {
  raw.exec('DROP TABLE album_owners; PRAGMA user_version = 3;');
};

const backupFiles = () =>
  readdirSync(join(dbDir, 'backups')).filter((f) => f.startsWith('migallery_pre_album_owners_'));

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-album-owners-'));
  file = join(dbDir, 'owners.db');
  process.env.DATABASE_PATH = file;
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  report = await import('#lib/server/admin-visibility.ts');
  albumsLib = await import('#lib/albums.ts');
  owners = await import('#lib/db/album-owner-migration.ts');
  const db = database.getDatabase();
  const album = db.prepare(
    'INSERT INTO albums (id, name, visibility, visible, legacy_link_open) VALUES (?, ?, ?, ?, ?)'
  );
  for (const row of ALBUMS) {
    album.run(...row);
  }
  db.prepare('INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)').run(
    a(5),
    'formation',
    'InfoCom'
  );
  const user = db.prepare(
    'INSERT INTO users (id_user, name, role, formation, promo) VALUES (?, ?, ?, ?, ?)'
  );
  user.run('u-plain', 'Plain', 'user', null, null);
  user.run('u-pair', 'Pair', 'user', 'InfoCom', 2027);
  user.run('u-staff-1', 'Staff one', 'user', null, null);
  addMember(db, 'u-staff-1');
  user.run('u-admin', 'Admin', 'admin', null, null);
  // The albums above were inserted after the start: own them the way the app now does.
  for (const row of ALBUMS) {
    owners.ownAlbumByDefault(db, row[0]);
  }
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('S4 the album owner backfill', () => {
  it('a fresh start has the table and is at user_version 12 (S5, S5b, the campus steps, the photos_id retirement, the notice tables, the selection rows and the audience defaults follow S4)', () => {
    const db = database.getDatabase();
    expect(version(db)).toBe(12);
    expect(owners.ALBUM_OWNERS_USER_VERSION).toBe(4);
  });

  it('every album ends owned by MiTV exactly once, whatever it was', () => {
    const db = reopen(preS4);
    expect(version(db)).toBe(12);
    const rows = db
      .prepare('SELECT album_id, association_id FROM album_owners ORDER BY album_id')
      .all();
    expect(rows).toEqual(ALBUMS.map((r) => ({ album_id: r[0], association_id: 'mitv' })));
  });

  it('changes NO access answer: the S1 report and every S2 listing answer are identical', () => {
    const before = snapshot();
    const db = reopen(preS4);
    expect(version(db)).toBe(12);
    expect(snapshot()).toEqual(before);
    // the proof is not vacuous
    expect(before.report.length).toBe(ALBUMS.length);
    expect(before.answers.flat().some((x) => x.allowed)).toBe(true);
    expect(before.answers.flat().some((x) => !x.allowed)).toBe(true);
  });

  it('takes ONE backup BEFORE the backfill: the albums, no owner row, the latest snapshot', () => {
    reopen(preS4);
    reopen((raw) => {
      preS4(raw);
      raw.exec("INSERT INTO albums (id, name, visibility) VALUES ('between', 'x', 'private')");
    });
    const files = backupFiles();
    expect(files.length).toBe(1);
    const copy = database.openSqliteFile(join(dbDir, 'backups', files[0]));
    expect(count(copy, "SELECT COUNT(*) AS n FROM albums WHERE id = 'between'")).toBe(1);
    expect(
      copy.prepare("SELECT name FROM sqlite_master WHERE name = 'album_owners'").all().length ===
        0 || count(copy, 'SELECT COUNT(*) AS n FROM album_owners') === 0
    ).toBe(true);
    copy.close?.(true);
    // leave the file consistent for the next tests
    database.getDatabase().prepare("DELETE FROM albums WHERE id = 'between'").run();
  });

  it('never keeps a leftover partial file', () => {
    const stray = join(
      dbDir,
      'backups',
      'migallery_pre_album_owners_2000-01-01T00-00-00-000Z.db.tmp'
    );
    writeFileSync(stray, 'truncated');
    reopen(preS4);
    expect(backupFiles().length).toBe(1);
    expect(backupFiles()[0].endsWith('.tmp')).toBe(false);
  });

  it('runs once: a later start does not backfill again or take another backup', () => {
    const db = reopen(preS4);
    db.prepare('DELETE FROM album_owners WHERE album_id = ?').run(a(1));
    const before = readdirSync(join(dbDir, 'backups')).length;
    const again = reopen();
    expect(count(again, 'SELECT COUNT(*) AS n FROM album_owners')).toBe(ALBUMS.length - 1);
    expect(readdirSync(join(dbDir, 'backups')).length).toBe(before);
    owners.ownAlbumByDefault(again, a(1));
  });

  it('rolls back, version included, when an album would not be owned exactly once', () => {
    reopen(preS4);
    // a second association owning one album already, at version 3: the album would have two owners
    const broken = reopen((raw) => {
      raw.exec(
        "INSERT INTO associations (id, name, created_at) VALUES ('other', 'Other', 1); PRAGMA user_version = 3;"
      );
      raw.exec('DROP TABLE album_owners');
      raw.exec(
        `CREATE TABLE album_owners (album_id TEXT NOT NULL, association_id TEXT NOT NULL, created_at INTEGER NOT NULL,
           PRIMARY KEY (album_id, association_id));
         INSERT INTO album_owners VALUES ('${a(2)}', 'other', 1);`
      );
    });
    expect(version(broken)).toBe(3);
    // the whole backfill is undone: only the stray row remains
    expect(count(broken, 'SELECT COUNT(*) AS n FROM album_owners')).toBe(1);
    // repair and retry: the next start completes it
    broken.exec(`DELETE FROM album_owners; DROP TABLE album_owners;`);
    broken.exec("DELETE FROM associations WHERE id = 'other'");
    const healed = reopen();
    expect(version(healed)).toBe(12);
    expect(count(healed, 'SELECT COUNT(*) AS n FROM album_owners')).toBe(ALBUMS.length);
  });

  it('rolls back when MiTV is missing', () => {
    const db = reopen((raw) => {
      raw.exec('DROP TABLE album_owners; PRAGMA user_version = 3; PRAGMA foreign_keys = OFF;');
      raw.exec("DELETE FROM associations WHERE id = 'mitv'");
    });
    expect(version(db)).toBe(3);
    expect(count(db, 'SELECT COUNT(*) AS n FROM album_owners')).toBe(0);
    // MiTV is what the seed makes: put it back for the next tests
    db.prepare("INSERT INTO associations (id, name, created_at) VALUES ('mitv', 'MiTV', 1)").run();
    expect(version(reopen())).toBe(12);
  });

  it('refuses to backfill when the backup cannot be written: version stays 3, no owner', () => {
    const blocker = join(dbDir, 'not-a-folder');
    writeFileSync(blocker, 'x');
    const saved = process.env.BACKUP_DIR;
    process.env.BACKUP_DIR = join(blocker, 'backups'); // a folder cannot be made under a file
    try {
      const db = reopen(preS4);
      expect(version(db)).toBe(3);
      expect(count(db, 'SELECT COUNT(*) AS n FROM album_owners')).toBe(0);
    } finally {
      process.env.BACKUP_DIR = saved;
    }
    expect(version(reopen())).toBe(12);
  });

  it('a start at user_version 1 reaches 6 in one start, every album owned', () => {
    const db = reopen((raw) => {
      raw.exec('DROP TABLE album_owners; DROP TABLE association_members; DROP TABLE associations;');
      raw.exec('PRAGMA user_version = 1');
    });
    expect(version(db)).toBe(12);
    expect(count(db, 'SELECT COUNT(*) AS n FROM album_owners')).toBe(ALBUMS.length);
  });

  it('skips while the association seed has not completed (version 2)', async () => {
    const db = reopen();
    const racing = {
      ...db,
      prepare: (sql: string) =>
        sql === 'PRAGMA user_version'
          ? ({ get: () => ({ user_version: 2 }) } as never)
          : db.prepare(sql),
    } as typeof db;
    expect(owners.backfillAlbumOwners(racing).ran).toBe(false);
  });

  it('does nothing when another process finished between the check and the lock', () => {
    const db = reopen();
    db.prepare('DELETE FROM album_owners').run();
    let first = true;
    const racing = {
      ...db,
      prepare: (sql: string) => {
        if (first && sql === 'PRAGMA user_version') {
          first = false;
          return { get: () => ({ user_version: 3 }) } as never;
        }
        return db.prepare(sql);
      },
    } as typeof db;
    expect(owners.backfillAlbumOwners(racing).ran).toBe(false);
    expect(count(db, 'SELECT COUNT(*) AS n FROM album_owners')).toBe(0);
    ALBUMS.forEach((r) => owners.ownAlbumByDefault(db, r[0]));
  });
});

describe('S4 a new album is owned by MiTV', () => {
  it('ownAlbumByDefault is idempotent and adds nothing for an unknown association', () => {
    const db = database.getDatabase();
    db.prepare("INSERT INTO albums (id, name, visibility) VALUES ('fresh', 'x', 'private')").run();
    expect(owners.ownAlbumByDefault(db, 'fresh')).toBe(true);
    expect(owners.ownAlbumByDefault(db, 'fresh')).toBe(false);
    expect(owners.ownAlbumByDefault(db, 'fresh', 'nope')).toBe(false);
    expect(
      db.prepare("SELECT association_id FROM album_owners WHERE album_id = 'fresh'").all()
    ).toEqual([{ association_id: 'mitv' }]);
    // co-ownership (S7) is allowed by the key; deleting the album takes its owners with it
    db.prepare(
      "INSERT INTO associations (id, name, created_at) VALUES ('miprod', 'MiProd', 1)"
    ).run();
    expect(owners.ownAlbumByDefault(db, 'fresh', 'miprod')).toBe(true);
    db.prepare("DELETE FROM albums WHERE id = 'fresh'").run();
    expect(count(db, "SELECT COUNT(*) AS n FROM album_owners WHERE album_id = 'fresh'")).toBe(0);
    db.prepare("DELETE FROM associations WHERE id = 'miprod'").run();
  });

  it('the real POST /api/albums route gives the album its owner', async () => {
    state.user = { id_user: 'u-admin', role: 'admin' };
    const route = await import('../src/routes/api/albums/+server');
    const url = new URL('http://gallery.test/api/albums');
    const created = a(900);
    const event = {
      request: new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ albumName: 'Born today', visibility: 'private' }),
      }),
      url,
      params: {},
      locals: {},
      cookies: { get: () => undefined },
      fetch: () => Promise.resolve(Response.json({ id: created })),
      getClientAddress: () => '203.0.113.1',
    } as never;
    const res = await route.POST(event as never);
    expect(res.status).toBeLessThan(300);
    const db = database.getDatabase();
    expect(
      db.prepare('SELECT association_id FROM album_owners WHERE album_id = ?').all(created)
    ).toEqual([{ association_id: 'mitv' }]);
    state.user = null;
  });

  it('an owner insert that throws leaves NO ownerless album behind', async () => {
    state.user = { id_user: 'u-admin', role: 'admin' };
    const route = await import('../src/routes/api/albums/+server');
    const url = new URL('http://gallery.test/api/albums');
    const doomed = a(901);
    const event = {
      request: new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ albumName: 'Doomed', visibility: 'private' }),
      }),
      url,
      params: {},
      locals: {},
      cookies: { get: () => undefined },
      fetch: () => Promise.resolve(Response.json({ id: doomed })),
      getClientAddress: () => '203.0.113.1',
    } as never;
    state.ownerFails = true;
    try {
      await Promise.resolve(route.POST(event)).catch(() => undefined);
    } finally {
      state.ownerFails = false;
      state.user = null;
    }
    const db = database.getDatabase();
    expect(db.prepare('SELECT id FROM albums WHERE id = ?').all(doomed)).toEqual([]);
    expect(
      count(
        db,
        'SELECT COUNT(*) AS n FROM albums a WHERE NOT EXISTS (SELECT 1 FROM album_owners o WHERE o.album_id = a.id)'
      )
    ).toBe(0);
  });

  it('an album already local without an owner gets its owner when the route meets it again', async () => {
    state.user = { id_user: 'u-admin', role: 'admin' };
    const route = await import('../src/routes/api/albums/+server');
    const db = database.getDatabase();
    const id = a(902);
    db.prepare("INSERT INTO albums (id, name, visibility) VALUES (?, 'ownerless', 'private')").run(
      id
    );
    const url = new URL('http://gallery.test/api/albums');
    const event = {
      request: new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ albumName: 'ownerless', visibility: 'private' }),
      }),
      url,
      params: {},
      locals: {},
      cookies: { get: () => undefined },
      fetch: () => Promise.resolve(Response.json({ id })),
      getClientAddress: () => '203.0.113.1',
    } as never;
    await route.POST(event);
    state.user = null;
    expect(
      db.prepare('SELECT association_id FROM album_owners WHERE album_id = ?').all(id)
    ).toEqual([{ association_id: 'mitv' }]);
  });

  it('every album the app can create is owned: no INSERT INTO albums in src outside the route', async () => {
    const { readFileSync, readdirSync: ls, statSync } = await import('node:fs');
    const root = join(import.meta.dirname, '..', 'src');
    const walk = (dir: string): string[] =>
      ls(dir).flatMap((n) => {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) {
          return n === 'paraglide' ? [] : walk(p);
        }
        return /\.(ts|svelte)$/.test(n) ? [p] : [];
      });
    const inserting = walk(root).filter((f) => /INTO\s+albums\b/i.test(readFileSync(f, 'utf-8')));
    expect(inserting.map((f) => f.replace(/\\/g, '/').split('/src/')[1])).toEqual([
      'routes/api/albums/+server.ts',
    ]);
    expect(readFileSync(join(root, 'routes/api/albums/+server.ts'), 'utf-8')).toContain(
      'ownAlbumByDefault('
    );
  });
});
