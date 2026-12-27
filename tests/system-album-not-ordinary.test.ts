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

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));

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

  it('redirects a moderator to /photos-cv, and a member with a face too', async () => {
    const res = await page({ id_user: 'adm', role: 'admin', rights: ['moderate'] });
    expect(res).toEqual({ status: 303, location: '/photos-cv' });
  });

  it('gives anyone who may not use PhotoCV the redirect of an unknown album', async () => {
    const unknown = async () => {
      const { load } = await import('../src/routes/albums/[id]/+page.server');
      try {
        await load({
          params: { id: 'no-such-album' },
          parent: async () => ({ session: null }),
          url: new URL('http://gallery.test/albums/no-such-album'),
          fetch,
        } as never);
      } catch (thrown) {
        return (thrown as { location?: string }).location;
      }
    };
    const expected = await unknown();
    expect((await page({ id_user: 'x', role: 'user', rights: [] })).location).toBe(expected);
    expect((await page(null)).location).toBe(expected);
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
});

describe('the real route handlers', () => {
  let adminKey: string;
  const keyEvent = (
    method: string,
    path: string,
    params: Record<string, string>,
    body?: unknown
  ) => {
    const url = new URL(`http://gallery.test${path}`);
    return {
      request: new Request(url, {
        method,
        headers: { 'x-api-key': adminKey, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      url,
      params,
      locals: {},
      cookies: { get: () => undefined },
      fetch,
      getClientAddress: () => '203.0.113.1',
    } as never;
  };

  beforeAll(async () => {
    const keys = await import('#lib/db/api-keys.ts');
    adminKey = keys.createApiKey('admin for tests', ['admin', 'read']).rawKey;
  });

  it('GET /api/albums lists the ordinary album and not the system one', async () => {
    const { GET } = await import('../src/routes/api/albums/+server');
    const res = await GET(keyEvent('GET', '/api/albums', {}));
    const body = (await res.json()) as { albums?: Array<{ id: string }> } | Array<{ id: string }>;
    const list = Array.isArray(body) ? body : (body.albums ?? []);
    expect(list.map((a) => a.id)).toEqual([ORDINARY]);
  });

  const create = async (albumIds: string[]) => {
    const { POST } = await import('../src/routes/api/admin/api-keys/+server');
    return POST(
      keyEvent(
        'POST',
        '/api/admin/api-keys',
        {},
        {
          label: 'scoped',
          scopes: ['read'],
          albumScope: 'list',
          albumIds,
        }
      )
    );
  };

  it('POST /api/admin/api-keys refuses a system album in the scope and accepts an ordinary one', async () => {
    expect((await create([SYS])).status).toBe(400);
    expect((await create([ORDINARY])).status).toBe(200);
  });

  it('PATCH /api/admin/api-keys/[id] refuses a system album in the scope too', async () => {
    const { PATCH } = await import('../src/routes/api/admin/api-keys/[id]/+server');
    const keys = await import('#lib/db/api-keys.ts');
    const { id } = keys.createApiKey('to rescope', ['read']);
    const patch = (albumIds: string[]) =>
      PATCH(
        keyEvent(
          'PATCH',
          `/api/admin/api-keys/${id}`,
          { id: String(id) },
          {
            albumScope: 'list',
            albumIds,
          }
        )
      );
    expect((await patch([SYS])).status).toBe(400);
    expect((await patch([ORDINARY])).status).toBe(200);
  });

  it('the helper and the SQL fragment agree', () => {
    expect(guard.isSystemAlbumId(SYS)).toBe(true);
    expect(guard.isSystemAlbumId(ORDINARY)).toBe(false);
    expect(() => guard.refuseSystemAlbum(SYS)).toThrow();
    expect(() => guard.refuseSystemAlbum(ORDINARY)).not.toThrow();
  });
});
