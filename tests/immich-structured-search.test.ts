/**
 * The searches this server sends to Immich speak the STRUCTURED v4/v5 body
 * `{ filter, orderBy, cursor, size }` and page by `assets.nextCursor`. The fake Immich below REFUSES
 * (400) any flat field next to or instead of `filter` (`albumIds`, `isNotInAlbum`, `page`...), so a
 * caller that goes back to the deprecated form fails here, and it keeps the bin in its answer unless
 * a branch says `trashedAt: { eq: null }`, as the real one does. Also the admin medias routes that
 * sit on top: the orphan page (anonymous 401, member 403, admin 200) and the scan summary.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { filterMultiAlbum } from '#lib/admin/multi-album-filter.ts';

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));
const state = vi.hoisted(() => ({
  user: null as null | { id_user: string; role: string },
}));
vi.mock('#lib/server/auth.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/auth.ts')>()),
  getCurrentUser: () => state.user,
  requireAdminPage: () => ({ id_user: 'admin', role: 'admin' }),
}));

interface FakeAsset {
  id: string;
  trashed?: boolean;
  albums?: string[];
}
let library: FakeAsset[] = [];
const ALBUM = '11111111-1111-1111-1111-111111111111';
const bodies: Array<Record<string, unknown>> = [];

/** An Immich that only understands the structured body, 2 results at a time unless `size` says less. */
const immich = (async (_url: string, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as {
    filter?: Record<string, unknown>;
    cursor?: string;
    size: number;
  };
  bodies.push(body);
  const allowed = new Set(['filter', 'orderBy', 'cursor', 'size']);
  const flat = Object.keys(body).filter((key) => !allowed.has(key));
  if (flat.length > 0 || !body.filter) {
    return new Response(`flat fields ${flat.join(',')}`, { status: 400 });
  }
  const f = body.filter as {
    albumIds?: { any: string[] };
    hasAlbums?: { eq: boolean };
    trashedAt?: { eq: null };
  };
  let pool = library;
  if (f.trashedAt) pool = pool.filter((a) => !a.trashed);
  if (f.albumIds) pool = pool.filter((a) => a.albums?.some((id) => f.albumIds!.any.includes(id)));
  if (f.hasAlbums) pool = pool.filter((a) => (a.albums?.length ?? 0) > 0 === f.hasAlbums!.eq);
  const start = body.cursor === undefined ? 0 : Number(body.cursor);
  const size = Math.min(body.size, 2);
  const items = pool.slice(start, start + size);
  const next = start + size < pool.length ? String(start + size) : null;
  return Response.json({ assets: { items, nextCursor: next } });
}) as unknown as typeof fetch;

let dbDir: string;
beforeAll(() => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-structured-search-'));
  process.env.DATABASE_PATH = join(dbDir, 's.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
});
afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('the one search helper', () => {
  it('sends { filter, size } then { filter, cursor, size }, and walks every page by cursor', async () => {
    const { searchAllAssets } = await import('#lib/server/immich-search.ts');
    library = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, albums: ['x'] }));
    bodies.length = 0;
    const all = await searchAllAssets(immich, { albumIds: { any: ['x'] } }, { size: 2 });
    expect(all.map((a) => a.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toEqual({ filter: { albumIds: { any: ['x'] } }, size: 2 });
    expect(bodies[1]).toEqual({ filter: { albumIds: { any: ['x'] } }, cursor: '2', size: 2 });
  });

  it('stops at its cap and says so when the cursor never ends (never a silent truncation)', async () => {
    const { searchAllAssets } = await import('#lib/server/immich-search.ts');
    let calls = 0;
    const stuck = (async () => {
      calls++;
      return Response.json({ assets: { items: [{ id: `x${calls}` }], nextCursor: 'same' } });
    }) as unknown as typeof fetch;
    await expect(searchAllAssets(stuck, {}, { size: 1, maxPages: 4 })).rejects.toMatchObject({
      status: 502,
    });
    expect(calls).toBe(4);
  });

  it('a search by id keeps the bin out in every branch', async () => {
    const { searchAssetsByIds } = await import('#lib/server/immich-search.ts');
    library = [{ id: 'live' }, { id: 'gone', trashed: true }];
    bodies.length = 0;
    // The fake pages by 2 and honours only `trashedAt` at the top level: the branches are
    // checked on the wire, the answer on the filter the helper sent.
    await searchAssetsByIds(
      (async (u: string, i?: RequestInit) => {
        const sent = JSON.parse(String(i?.body)) as { filter: { or: unknown[] } };
        bodies.push(sent);
        return Response.json({ assets: { items: [{ id: 'live' }], nextCursor: null } });
      }) as unknown as typeof fetch,
      ['live', 'gone']
    );
    expect((bodies[0].filter as { or: unknown[] }).or).toEqual([
      { id: { eq: 'live' }, trashedAt: { eq: null } },
      { id: { eq: 'gone' }, trashedAt: { eq: null } },
    ]);
  });
});

describe('the callers', () => {
  it('lists the orphans of a page with hasAlbums=false, without the bin, and hands the cursor back', async () => {
    const { getOrphanPage } = await import('#lib/server/media-anomalies.ts');
    library = [
      { id: 'o1', albums: [] },
      { id: 'o2', albums: [], trashed: true },
      { id: 'o3', albums: [] },
      { id: 'o4', albums: [] },
      { id: 'k1', albums: ['x'] },
    ];
    bodies.length = 0;
    const first = await getOrphanPage(immich, null);
    expect(bodies[0].filter).toEqual({ hasAlbums: { eq: false }, trashedAt: { eq: null } });
    expect(first.assets.map((a) => a.id)).toEqual(['o1', 'o3']);
    expect(first.nextCursor).toBe('2');
    const second = await getOrphanPage(immich, first.nextCursor);
    expect(bodies[1].cursor).toBe('2');
    expect(second.assets.map((a) => a.id)).toEqual(['o4']);
    expect(second.nextCursor).toBeNull();
  });

  it('reads the members of an album by cursor, bin excluded', async () => {
    const { fetchAlbumAssets } = await import('#lib/immich/album-assets.ts');
    library = [
      { id: 'm1', albums: [ALBUM] },
      { id: 'm2', albums: [ALBUM], trashed: true },
      { id: 'm3', albums: [ALBUM] },
      { id: 'm4', albums: [ALBUM] },
      { id: 'z', albums: ['other'] },
    ];
    bodies.length = 0;
    const albumFetch = (async (url: string, init?: RequestInit) =>
      url.includes('/api/albums/')
        ? Response.json({ id: 'alb', albumName: 'A', assets: [] })
        : immich(url, init)) as unknown as typeof fetch;
    const got = await fetchAlbumAssets(albumFetch, 'http://immich.test', 'k', ALBUM);
    expect(got.map((a) => a.id)).toEqual(['m1', 'm3', 'm4']);
  });
});

describe('an album read that never ends', () => {
  it('fails (502) at the page cap instead of returning a truncated album', async () => {
    const { fetchAlbumAssets } = await import('#lib/immich/album-assets.ts');
    let searches = 0;
    const stuck = (async (url: string) => {
      if (url.includes('/api/albums/')) {
        return Response.json({ id: ALBUM, albumName: 'A', assets: [] });
      }
      searches++;
      return Response.json({ assets: { items: [{ id: `m${searches}` }], nextCursor: 'same' } });
    }) as unknown as typeof fetch;
    await expect(fetchAlbumAssets(stuck, 'http://immich.test', 'k', ALBUM)).rejects.toMatchObject({
      status: 502,
    });
    expect(searches).toBe(50);
  });
});

describe('GET /api/admin/medias/orphans', () => {
  const call = async (query: string, key?: string) => {
    const { GET } = await import('../src/routes/api/admin/medias/orphans/+server');
    const url = new URL(`http://gallery.test/api/admin/medias/orphans${query}`);
    try {
      const res = await GET({
        request: new Request(url, { headers: key ? { 'x-api-key': key } : {} }),
        url,
        params: {},
        locals: {},
        cookies: { get: () => undefined },
        fetch: immich,
        getClientAddress: () => '203.0.113.1',
      } as never);
      return { status: res.status };
    } catch (thrown) {
      return { status: (thrown as { status?: number }).status ?? 500 };
    }
  };

  it('is closed to anonymous (401) and to a non-admin key (403), open to an admin key', async () => {
    const keys = await import('#lib/db/api-keys.ts');
    const admin = keys.createApiKey('admin for tests', ['admin']).rawKey;
    const writer = keys.createApiKey('writer for tests', ['write']).rawKey;
    library = [{ id: 'o1', albums: [] }];
    state.user = null;
    expect((await call('')).status).toBe(401);
    expect((await call('', writer)).status).toBe(403);
    expect((await call('', admin)).status).toBe(200);
  });

  it('refuses an empty cursor', async () => {
    const keys = await import('#lib/db/api-keys.ts');
    const admin = keys.createApiKey('admin for tests 2', ['admin']).rawKey;
    expect((await call('?cursor=', admin)).status).toBe(400);
  });
});

describe('the multi-album list', () => {
  const rows = [
    {
      id: '1',
      fileName: 'Gala-001.jpg',
      type: 'IMAGE',
      albums: [{ id: 'a', name: 'Soirée Gala' }],
    },
    { id: '2', fileName: 'ski.mp4', type: 'VIDEO', albums: [{ id: 'b', name: 'Raid' }] },
  ];
  it('keeps what matches every word of the search, accents and case ignored', () => {
    expect(filterMultiAlbum(rows, '').length).toBe(2);
    expect(filterMultiAlbum(rows, 'soiree gala').map((r) => r.id)).toEqual(['1']);
    expect(filterMultiAlbum(rows, 'SKI').map((r) => r.id)).toEqual(['2']);
    expect(filterMultiAlbum(rows, 'gala raid')).toEqual([]);
  });
});
