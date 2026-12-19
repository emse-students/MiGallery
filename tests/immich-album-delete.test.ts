import { describe, expect, it } from 'vitest';
import { deleteOrphanedAlbumAssets } from '#lib/server/immich-album-delete.ts';

type RequestRecord = { url: string; method: string; body?: unknown };

describe('deleteOrphanedAlbumAssets', () => {
  it('deletes only assets that have no other album', async () => {
    const requests: RequestRecord[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });

      // The real shape: GET /api/albums?assetId= answers the list of albums holding the asset
      // (the deleted album may still be listed, or not).
      const holder = new URL(url).searchParams.get('assetId');
      if (url.includes('/api/albums?') && holder === 'orphan') {
        return new Response(JSON.stringify([{ id: 'album-1' }]), { status: 200 });
      }
      if (url.includes('/api/albums?') && holder === 'gone') {
        return new Response('[]', { status: 200 });
      }
      if (url.includes('/api/albums?') && holder === 'shared') {
        return new Response(JSON.stringify([{ id: 'album-1' }, { id: 'album-2' }]), {
          status: 200,
        });
      }
      if (url.includes('/api/albums?') && holder === 'no-id') {
        return new Response(JSON.stringify([{ albumName: 'unreadable' }]), { status: 200 });
      }
      if (url.includes('/api/albums?') && holder === 'not-a-list') {
        return new Response(JSON.stringify({ albums: [] }), { status: 200 });
      }
      if (url.includes('/api/albums?') && holder === 'unverified') {
        return new Response('upstream failure', { status: 503 });
      }
      if (url.endsWith('/api/assets') && method === 'DELETE') {
        return new Response('[]', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const result = await deleteOrphanedAlbumAssets(
      fetchFn,
      'album-1',
      ['orphan', 'gone', 'shared', 'no-id', 'not-a-list', 'unverified'],
      'https://immich.test',
      'test-key'
    );

    expect(result).toEqual({
      checked: 6,
      deleted: 2,
      skipped: 4,
      verificationFailures: 2,
    });
    const deletes = requests.filter((request) => request.method === 'DELETE');
    expect(deletes).toHaveLength(1);
    expect(deletes[0].body).toEqual({ ids: ['orphan', 'gone'] });
    // never the old endpoint, which carries no album list
    expect(requests.some((request) => /\/api\/assets\/[^/?]+$/.test(request.url))).toBe(false);
  });

  it('does not call Immich when there are no assets', async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response('[]', { status: 200 });
    }) as unknown as typeof fetch;

    const result = await deleteOrphanedAlbumAssets(
      fetchFn,
      'album-1',
      [],
      'https://immich.test',
      'test-key'
    );

    expect(result.deleted).toBe(0);
    expect(calls).toBe(0);
  });
});
