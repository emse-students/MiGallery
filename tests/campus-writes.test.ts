/**
 * Campus follow-ups of the review: the album rule costs ONE query per album whatever the viewer
 * (the listing asks it 577 times), PATCH refuses ADDING a campus grant to a non-private album, an
 * edit's local writes are one transaction, and the import scripts label the albums they insert.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { removeTempDir } from './test-helpers';
import { addMember, addUser, ownAlbum } from './membership-helpers';

const state = vi.hoisted(() => ({
  user: null as null | { id_user: string; role: string },
  revokeFails: false,
}));
vi.mock('#lib/db/share-tokens.ts', async (original) => {
  const real = await original<typeof import('#lib/db/share-tokens.ts')>();
  return {
    ...real,
    revokeShareTokens: (...args: Parameters<typeof real.revokeShareTokens>) => {
      const out = real.revokeShareTokens(...args);
      if (state.revokeFails) throw new Error('links failed');
      return out;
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
let dbDir: string;
let database: typeof import('#lib/db/database.ts');
let albums: typeof import('#lib/albums.ts');
let patchRoute: typeof import('../src/routes/api/albums/[id]/+server');
let campuses: typeof import('#lib/server/album-campuses.ts');
type Db = ReturnType<typeof database.getDatabase>;

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-campus-writes-'));
  process.env.DATABASE_PATH = join(dbDir, 'writes.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  albums = await import('#lib/albums.ts');
  patchRoute = await import('../src/routes/api/albums/[id]/+server');
  campuses = await import('#lib/server/album-campuses.ts');
  const db = database.getDatabase();
  addUser(db, 'w-admin', 'admin');
  addMember(db, 'w-member', {}, 'asso-w');
});
afterAll(() => {
  state.user = null;
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('the album rule asks the database once per album', () => {
  it('one grants query for a viewer with a campus, a pair, and a named grant', () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'q', 'private', 1)"
    ).run(a(1));
    ownAlbum(db, a(1));
    db.prepare(
      "INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'formation', 'ICM'), (?, 'promo', '2026'), (?, 'campus', 'gardanne')"
    ).run(a(1), a(1), a(1));
    const viewer = {
      id_user: 'v',
      role: 'user',
      formation: 'icm',
      promo: 2026,
      campus: 'gardanne',
    };
    const sqls: string[] = [];
    const counting = new Proxy(db, {
      get(target, prop) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (sql.includes('album_permissions')) sqls.push(sql);
            return target.prepare(sql);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const spy = vi.spyOn(database, 'getDatabase').mockReturnValue(counting as never);
    try {
      // a viewer denied by everything but the campus reaches the LAST rule: the worst case
      const other = { ...viewer, formation: 'x', promo: 1900 };
      expect(albums.checkAlbumAccess(other as never, { id: a(1), visibility: 'private' })).toBe(
        true
      );
    } finally {
      spy.mockRestore();
    }
    expect(sqls.length).toBeLessThanOrEqual(1);
  });
});

describe('the stored formation is lower-cased like SQLite lower(): ASCII only', () => {
  const grantPair = (id: string, formation: string) => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'f', 'private', 1)"
    ).run(id);
    ownAlbum(db, id);
    db.prepare(
      "INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'formation', ?), (?, 'promo', '2026')"
    ).run(id, formation, id);
  };
  it('ICM matches icm; a stored accented capital does not match its lower-case twin', () => {
    grantPair(a(20), 'ICM');
    grantPair(a(21), 'École');
    const viewer = (formation: string) => ({ id_user: 'v', role: 'user', formation, promo: 2026 });
    expect(
      albums.explainAlbumAccess(viewer('icm') as never, { id: a(20), visibility: 'private' }).rule
    ).toBe('formation_and_promo');
    expect(
      albums.checkAlbumAccess(viewer('école') as never, { id: a(21), visibility: 'private' })
    ).toBe(false);
    expect(
      albums.checkAlbumAccess(viewer('École') as never, { id: a(21), visibility: 'private' })
    ).toBe(false);
  });
});

describe('PATCH and campus grants', () => {
  async function patch(user: string, id: string, body: Record<string, unknown>) {
    state.user = { id_user: user, role: user === 'w-admin' ? 'admin' : 'user' };
    const url = new URL(`http://gallery.test/api/albums/${id}`);
    try {
      const res = await patchRoute.PATCH({
        request: new Request(url, {
          method: 'PATCH',
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json' },
        }),
        url,
        params: { id },
        locals: {},
        cookies: { get: () => undefined },
        fetch: () => Promise.resolve(Response.json({})),
        getClientAddress: () => '203.0.113.1',
      } as never);
      return {
        status: res.status,
        error: ((await res.json()) as { error?: string }).error ?? null,
      };
    } catch (thrown) {
      return { status: (thrown as { status?: number }).status ?? 500, error: null };
    }
  }
  const grantsOf = (id: string) => campuses.readCampusGrants(database.getDatabase(), id);

  it('refuses ADDING a campus grant to a non-private album, still accepts re-saves and removals', async () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'open', 'authenticated', 1)"
    ).run(a(2));
    ownAlbum(db, a(2));
    campuses.replaceAlbumCampuses(db, a(2), ['saint-etienne']);
    expect(await patch('w-admin', a(2), { campusAccess: ['gardanne'] })).toEqual({
      status: 400,
      error: 'grants_need_private',
    });
    expect(grantsOf(a(2))).toEqual([]);
    // an album becoming non-private in the same edit is refused too
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'priv', 'private', 1)"
    ).run(a(3));
    ownAlbum(db, a(3));
    campuses.replaceAlbumCampuses(db, a(3), ['saint-etienne']);
    expect(
      await patch('w-admin', a(3), { visibility: 'authenticated', campusAccess: ['gardanne'] })
    ).toEqual({ status: 400, error: 'grants_need_private' });
    // a stored grant on a non-private album: re-saving it is fine, removing it is fine
    campuses.replaceCampusGrants(db, a(2), ['gardanne']);
    expect((await patch('w-admin', a(2), { campusAccess: ['gardanne'] })).status).toBe(200);
    expect((await patch('w-admin', a(2), { campusAccess: [] })).status).toBe(200);
    expect(grantsOf(a(2))).toEqual([]);
    // and on a private one, adding works
    expect((await patch('w-admin', a(3), { campusAccess: ['gardanne'] })).status).toBe(200);
    expect(grantsOf(a(3))).toEqual(['gardanne']);
  });

  it("the album's own reading of its visibility decides non-private (a blank stored value is private)", async () => {
    const db = database.getDatabase();
    db.prepare("INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'blank', '', 1)").run(
      a(5)
    );
    ownAlbum(db, a(5));
    campuses.replaceAlbumCampuses(db, a(5), ['saint-etienne']);
    expect((await patch('w-admin', a(5), { campusAccess: ['gardanne'] })).status).toBe(200);
    expect(grantsOf(a(5))).toEqual(['gardanne']);
  });

  it('the share links change in the SAME transaction as the visibility: a failure keeps both', async () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'link', 'unlisted', 1)"
    ).run(a(6));
    ownAlbum(db, a(6));
    campuses.replaceAlbumCampuses(db, a(6), ['saint-etienne']);
    const { createShareToken } = await import('#lib/db/share-tokens.ts');
    createShareToken({ albumId: a(6), createdBy: null });
    const live = () =>
      (
        db
          .prepare(
            'SELECT COUNT(*) AS n FROM album_share_tokens WHERE album_id = ? AND revoked_at IS NULL'
          )
          .get(a(6)) as { n: number }
      ).n;
    state.revokeFails = true;
    try {
      expect((await patch('w-admin', a(6), { visibility: 'private', name: 'x' })).status).toBe(500);
    } finally {
      state.revokeFails = false;
    }
    expect(live()).toBe(1);
    const row = db.prepare('SELECT name, visibility FROM albums WHERE id = ?').get(a(6)) as {
      name: string;
      visibility: string;
    };
    expect(row).toEqual({ name: 'link', visibility: 'unlisted' });
    // and without the failure both move together
    expect((await patch('w-admin', a(6), { visibility: 'private' })).status).toBe(200);
    expect(live()).toBe(0);
  });

  it('the local writes of an edit are ONE transaction: a failure leaves every row as it was', async () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'tx', 'private', 1)"
    ).run(a(4));
    ownAlbum(db, a(4));
    campuses.replaceAlbumCampuses(db, a(4), ['saint-etienne']);
    db.exec(
      "CREATE TRIGGER boom BEFORE INSERT ON album_permissions WHEN NEW.value = 'boom' BEGIN SELECT RAISE(ABORT, 'boom'); END"
    );
    try {
      const r = await patch('w-admin', a(4), {
        name: 'renamed',
        campuses: ['gardanne'],
        campusAccess: ['gardanne'],
        allowedUsers: ['boom'],
      });
      expect(r.status).toBe(500);
    } finally {
      db.exec('DROP TRIGGER boom');
    }
    expect(
      (db.prepare('SELECT name FROM albums WHERE id = ?').get(a(4)) as { name: string }).name
    ).toBe('tx');
    expect(campuses.readAlbumCampuses(db, a(4))).toEqual(['saint-etienne']);
    expect(grantsOf(a(4))).toEqual([]);
  });
});

describe('the import scripts label the albums they insert', () => {
  const { labelEveryAlbum } = createRequire(import.meta.url)('../scripts/own-albums.cjs') as {
    labelEveryAlbum: (db: Db) => number;
  };
  const labels = (db: Db, id: string) => campuses.readAlbumCampuses(db, id);

  it('labels with the owner city campus, else Saint-Etienne, and only the unlabelled', () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT OR IGNORE INTO associations (id, name, city, created_at) VALUES ('gar', 'Gar', 'Gardanne', 1)"
    ).run();
    db.prepare(
      "INSERT OR IGNORE INTO associations (id, name, created_at) VALUES ('nocity', 'NoCity', 1)"
    ).run();
    const album = db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'i', 'private', 1)"
    );
    for (const id of [a(10), a(11), a(12), a(13)]) album.run(id);
    ownAlbum(db, a(10), 'gar');
    ownAlbum(db, a(11), 'nocity');
    // a(12) has no owner row at all; a(13) is already labelled and must stay as it is
    campuses.replaceAlbumCampuses(db, a(13), ['gardanne']);
    const before = db
      .prepare(
        'SELECT COUNT(*) AS n FROM albums a WHERE NOT EXISTS (SELECT 1 FROM album_campuses c WHERE c.album_id = a.id)'
      )
      .get() as { n: number };
    expect(labelEveryAlbum(db)).toBe(before.n);
    expect(labels(db, a(10))).toEqual(['gardanne']);
    expect(labels(db, a(11))).toEqual(['saint-etienne']);
    expect(labels(db, a(12))).toEqual(['saint-etienne']);
    expect(labels(db, a(13))).toEqual(['gardanne']);
    expect(labelEveryAlbum(db)).toBe(0);
  });

  it('with several owners it labels the campus of EACH (the union), none being privileged', () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT OR IGNORE INTO associations (id, name, city, created_at) VALUES ('se', 'Se', 'Saint-Etienne', 1)"
    ).run();
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'co', 'private', 1)"
    ).run(a(16));
    ownAlbum(db, a(16), 'gar');
    ownAlbum(db, a(16), 'se');
    labelEveryAlbum(db);
    expect(labels(db, a(16))).toEqual(['saint-etienne', 'gardanne']);
  });

  it('does nothing below user_version 7 (the migration labels from the formations)', () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'old', 'private', 1)"
    ).run(a(14));
    db.exec('PRAGMA user_version = 6');
    try {
      expect(labelEveryAlbum(db)).toBe(0);
      expect(labels(db, a(14))).toEqual([]);
    } finally {
      db.exec('PRAGMA user_version = 7');
    }
  });

  it('throws when an album is left unlabelled', () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'stuck', 'private', 1)"
    ).run(a(15));
    db.exec('CREATE TRIGGER stuck BEFORE INSERT ON album_campuses BEGIN SELECT RAISE(IGNORE); END');
    try {
      expect(() => labelEveryAlbum(db)).toThrow(/no campus label/);
    } finally {
      db.exec('DROP TRIGGER stuck');
    }
  });
});

describe('deleting an album keeps its photos', () => {
  it('deletes the album in Immich and locally, and never a photo', async () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'gone', 'private', 1)"
    ).run(a(40));
    ownAlbum(db, a(40));
    state.user = { id_user: 'w-admin', role: 'admin' };
    const calls: string[] = [];
    const url = new URL(`http://gallery.test/api/albums/${a(40)}`);
    const res = await patchRoute.DELETE({
      request: new Request(url, { method: 'DELETE' }),
      url,
      params: { id: a(40) },
      locals: {},
      cookies: { get: () => undefined },
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
        // the album holds photos, and Immich says no other album holds them: the strongest case
        // for an orphan clean-up, which must still delete nothing
        if (new URL(String(input)).searchParams.has('assetId')) {
          return Promise.resolve(Response.json([]));
        }
        return Promise.resolve(Response.json({ id: a(40), assets: [{ id: 'p1' }, { id: 'p2' }] }));
      },
      getClientAddress: () => '203.0.113.1',
    } as never);
    expect(res.status).toBe(200);
    expect(calls).toContain(`DELETE /api/albums/${a(40)}`);
    // The dialog promises the photos stay; a photo in no album keeps its association (S6c).
    expect(calls.some((c) => c.startsWith('DELETE /api/assets'))).toBe(false);
    expect(db.prepare('SELECT id FROM albums WHERE id = ?').get(a(40))).toBeNull();
  });
});
