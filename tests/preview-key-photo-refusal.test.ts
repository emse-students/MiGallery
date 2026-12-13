/**
 * A `preview` key never reads a photo, and says so with 403, not 503.
 *
 * What it pins: the scoped-key photo rule used to ask Immich which albums hold the photo BEFORE
 * judging the scope, so when that lookup failed a preview key got 503 "Photo access could not be
 * checked" - a "try again later" for a refusal no retry can change, which its caller then retried.
 * Here the lookup always fails (Immich unreachable): a preview key must still get 403, on the
 * external media route and on the generic proxy; a key whose scope CAN depend on the lookup keeps
 * its 503.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));
vi.mock('#lib/immich/album-assets.ts', () => ({
  fetchAlbumAssets: async () => {
    throw new Error('immich unreachable');
  },
}));

const PHOTO = '11111111-1111-4111-8111-111111111111';

let dbDir: string;
let keys: typeof import('#lib/db/api-keys.ts');
let guards: typeof import('#lib/server/album-asset-access.ts');
let media: typeof import('../src/routes/api/external/media/[id]/+server');
let proxy: typeof import('../src/routes/api/immich/[...path]/+server');

function eventWith(key: string, path: string, params: Record<string, string>) {
  const url = new URL(`http://gallery.test${path}`);
  return {
    request: new Request(url, { headers: { 'x-api-key': key } }),
    url,
    params,
    locals: {},
    cookies: { get: () => undefined },
    fetch: () => Promise.reject(new Error('immich unreachable')),
    getClientAddress: () => '203.0.113.1',
  } as unknown as RequestEvent;
}

async function statusOf(run: () => unknown): Promise<number> {
  try {
    const out = (await run()) as Response | undefined;
    return out instanceof Response ? out.status : 200;
  } catch (thrown) {
    return (thrown as { status?: number }).status ?? 500;
  }
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-preview-photo-'));
  process.env.DATABASE_PATH = join(dbDir, 'keys.db');
  await import('#lib/db/database.ts');
  keys = await import('#lib/db/api-keys.ts');
  guards = await import('#lib/server/album-asset-access.ts');
  media = await import('../src/routes/api/external/media/[id]/+server');
  proxy = await import('../src/routes/api/immich/[...path]/+server');
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

beforeEach(() => guards.clearAlbumMembershipCache());

describe('a preview key asking for a photo while Immich cannot answer', () => {
  it('gets 403 on /api/external/media/<id>', async () => {
    const { rawKey } = keys.createApiKey('p1', ['read'], { albumScope: 'preview' });
    const status = await statusOf(() =>
      media.GET(eventWith(rawKey, `/api/external/media/${PHOTO}`, { id: PHOTO }) as never)
    );
    expect(status).toBe(403);
  });

  it('gets 403 on the generic proxy', async () => {
    const { rawKey } = keys.createApiKey('p2', ['read'], { albumScope: 'preview' });
    for (const path of [`assets/${PHOTO}/thumbnail`, `assets/${PHOTO}/original`]) {
      const status = await statusOf(() =>
        proxy.GET(eventWith(rawKey, `/api/immich/${path}`, { path }) as never)
      );
      expect(status).toBe(403);
    }
  });

  it('a `list` key, whose answer does depend on the lookup, still gets 503', async () => {
    const album = '00000000-0000-4000-8000-000000000001';
    (await import('#lib/db/database.ts'))
      .getDatabase()
      .prepare('INSERT INTO albums (id, name, visibility) VALUES (?, ?, ?)')
      .run(album, 'listed', 'private');
    const { rawKey } = keys.createApiKey('l1', ['read'], {
      albumScope: 'list',
      albumIds: [album],
    });
    const status = await statusOf(() =>
      media.GET(eventWith(rawKey, `/api/external/media/${PHOTO}`, { id: PHOTO }) as never)
    );
    expect(status).toBe(503);
  });
});
