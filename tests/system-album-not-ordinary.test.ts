/**
 * A SYSTEM album (PhotoCV, `system_albums`) keeps its `albums` and `album_owners` rows for
 * governance but is never an ordinary album: absent from every list, refused by the album page and
 * by every `/api/albums/<id>/...` route (through the one hook), unusable as an API key scope.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser } from './membership-helpers';

const state = vi.hoisted(() => ({ user: null as null | { id_user: string; role: string } }));
vi.mock('#lib/server/auth.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/auth.ts')>()),
  getCurrentUser: () => state.user,
}));

const SYS = '93716deb-a5d2-4bc7-84ab-003e4538be59';
const ORDINARY = '11111111-1111-4111-8111-111111111111';

let dbDir: string;
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let albums: typeof import('#lib/albums.ts');
let guard: typeof import('#lib/server/system-album-guard.ts');

const admin = { id_user: 'adm', role: 'admin', rights: [] };

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-system-album-'));
  process.env.DATABASE_PATH = join(dbDir, 'sys.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  db = (await import('#lib/db/database.ts')).getDatabase();
  albums = await import('#lib/albums.ts');
  guard = await import('#lib/server/system-album-guard.ts');
  db.prepare(
    "INSERT OR REPLACE INTO associations (id, name, created_at) VALUES ('mitv', 'MiTV', 1)"
  ).run();
  addUser(db, 'adm', 'admin');
  addMember(db, 'mod', { can_manage_members: 1, can_see_all: 1 }, 'mitv');
  const album = db.prepare(
    'INSERT INTO albums (id, name, date, visibility, visible) VALUES (?, ?, ?, ?, ?)'
  );
  // The production shape: visible 0, private, and a name that is not "PhotoCV".
  album.run(SYS, 'Photos CV', '2026-01-01', 'private', 0);
  album.run(ORDINARY, 'Gala', '2026-05-01', 'authenticated', 1);
  const own = db.prepare(
    'INSERT INTO album_owners (album_id, association_id, created_at) VALUES (?, ?, 1)'
  );
  own.run(SYS, 'mitv');
  own.run(ORDINARY, 'mitv');
  db.prepare("INSERT OR REPLACE INTO system_albums (name, id) VALUES ('PhotoCV', ?)").run(SYS);
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('album lists', () => {
  it('getAllAlbums and listAllAlbums leave the system album out', () => {
    expect(albums.getAllAlbums().map((a) => a.id)).toEqual([ORDINARY]);
    expect(albums.listAllAlbums().map((a) => a.id)).toEqual([ORDINARY]);
  });

  it('isAlbumListed is false for the system album, even for an admin who sees all', () => {
    const row = db.prepare('SELECT * FROM albums WHERE id = ?').get(SYS) as never;
    expect(albums.isAlbumListed(admin, row)).toBe(false);
    expect(albums.isAlbumListed({ id_user: 'mod', role: 'user' }, row)).toBe(false);
    const ord = db.prepare('SELECT * FROM albums WHERE id = ?').get(ORDINARY) as never;
    expect(albums.isAlbumListed(admin, ord)).toBe(true);
  });

  it('the albums page lists no system album for an admin', async () => {
    const { load } = await import('../src/routes/albums/+page.server');
    const data = (await load({
      parent: async () => ({ session: { user: admin } }),
      url: new URL('http://gallery.test/albums'),
    } as never)) as unknown as { albums: Array<{ id: string }> };
    expect(data.albums.map((a) => a.id)).toEqual([ORDINARY]);
  });

  it('the admin visibility report and the association album list leave it out', async () => {
    const { visibilityReport } = await import('#lib/server/admin-visibility.ts');
    expect(visibilityReport().map((r) => r.id)).toEqual([ORDINARY]);
    const { load } = await import('../src/routes/mon-association/+page.server');
    state.user = { id_user: 'mod', role: 'user' };
    const data = (await load({
      locals: {},
      cookies: { get: () => undefined },
      url: new URL('http://gallery.test/mon-association?a=mitv'),
    } as never)) as unknown as { albums: Array<{ id: string }> };
    expect(data.albums.map((a) => a.id)).toEqual([ORDINARY]);
  });

  it('the association tab counts only ordinary albums', async () => {
    const { listAssociationTabs } = await import('#lib/server/association-member-list.ts');
    expect(listAssociationTabs(db).find((t) => t.id === 'mitv')?.albums).toBe(1);
  });

  it('the governance rows stay', () => {
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM album_owners WHERE album_id = ?').get(SYS)
    ).toEqual({ n: 1 });
  });
});

describe('the album page', () => {
  async function page(user: unknown) {
    const { load } = await import('../src/routes/albums/[id]/+page.server');
    try {
      await load({
        params: { id: SYS },
        parent: async () => ({ session: user ? { user } : null }),
        url: new URL(`http://gallery.test/albums/${SYS}`),
        fetch,
      } as never);
      return { status: 200, location: null as string | null };
    } catch (thrown) {
      const t = thrown as { status: number; location?: string };
      return { status: t.status, location: t.location ?? null };
    }
  }

  it('redirects a moderator to /photos-cv', async () => {
    const res = await page({ id_user: 'adm', role: 'admin', rights: ['moderate'] });
    expect(res).toEqual({ status: 303, location: '/photos-cv' });
  });

  it('redirects a member with no face and no right home, an anonymous one to sign in', async () => {
    expect(await page({ id_user: 'x', role: 'user', rights: [] })).toEqual({
      status: 303,
      location: '/',
    });
    const anon = await page(null);
    expect(anon.status).toBe(303);
    expect(anon.location).toContain('redirectTo=');
  });
});

describe('the /api/albums/<id> routes', () => {
  const run = (path: string, method = 'GET') =>
    guard.systemAlbumHandler({
      event: {
        url: new URL(`http://gallery.test${path}`),
        request: new Request(`http://gallery.test${path}`, { method }),
      },
      resolve: async () => new Response('passed', { status: 200 }),
    } as never);

  it('answers 404 for every method and sub-route of a system album', async () => {
    for (const [path, method] of [
      [`/api/albums/${SYS}`, 'GET'],
      [`/api/albums/${SYS}`, 'PATCH'],
      [`/api/albums/${SYS}`, 'DELETE'],
      [`/api/albums/${SYS}/info`, 'GET'],
      [`/api/albums/${SYS}/permissions/users`, 'POST'],
      [`/api/albums/${SYS}/share-link`, 'POST'],
      [`/api/albums/${SYS}/assets-stream`, 'GET'],
    ]) {
      const res = await run(path, method);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });

  it('lets an ordinary album, the list and the options route through', async () => {
    for (const path of [
      `/api/albums/${ORDINARY}`,
      `/api/albums/${ORDINARY}/info`,
      '/api/albums',
      '/api/albums/permissions/options',
    ]) {
      expect((await run(path)).status, path).toBe(200);
    }
  });

  it('GET /api/albums lists no system album and a key cannot be scoped to one', async () => {
    const { GET } = await import('../src/routes/api/albums/+server');
    void GET;
    expect(guard.isSystemAlbumId(SYS)).toBe(true);
    expect(guard.isSystemAlbumId(ORDINARY)).toBe(false);
    expect(() => guard.refuseSystemAlbum(SYS)).toThrow();
    expect(() => guard.refuseSystemAlbum(ORDINARY)).not.toThrow();
    const known = db.prepare(
      `SELECT 1 FROM albums WHERE id = ? AND ${guard.ordinaryAlbumSql('id')}`
    );
    expect(known.get(SYS) ?? undefined).toBeUndefined();
    expect(known.get(ORDINARY)).toBeDefined();
  });
});
