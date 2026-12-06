/**
 * The `avatars` reach (slice C of the admin rework): a key made for showing members' profile photos
 * gets the avatar and nothing else, and a key of any other reach does not get the avatar.
 *
 * Against a throwaway SQLite file and the REAL routes and guards. The avatar's face crop is stubbed
 * (it needs Immich and the face store); what is under test is who is let through to it. A `preview`
 * key (Canari's link previews) must get 403 on the avatar, an `avatars` key 403 on the album list,
 * the preview card, the photo routes (external media and the Immich proxy), and the album guards.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));
vi.mock('#lib/immich/album-assets.ts', () => ({
  fetchAlbumAssets: async () => [],
}));
vi.mock('#lib/server/face-photos.ts', () => ({ profileFace: () => ({ faceId: 'f' }) }));
vi.mock('#lib/server/face-store.ts', () => ({ loadFaceBox: () => ({ x: 0, y: 0 }) }));
vi.mock('#lib/db/face-database.ts', () => ({ getFaceDatabase: () => ({}) }));
vi.mock('#lib/server/face-crop.ts', () => ({
  generateMemberFaceCrop: async () => ({ ok: true, buffer: Buffer.from('webp') }),
}));

const ALBUM = '00000000-0000-4000-8000-000000000001';
const PHOTO = '11111111-1111-4111-8111-111111111111';
const MEMBER = 'member-1';

let dbDir: string;
let keys: typeof import('#lib/db/api-keys.ts');
let guards: typeof import('#lib/server/album-asset-access.ts');
let avatar: typeof import('../src/routes/api/users/[username]/avatar/+server');
let list: typeof import('../src/routes/api/albums/+server');
let preview: typeof import('../src/routes/api/albums/[id]/preview/+server');
let media: typeof import('../src/routes/api/external/media/[id]/+server');
let proxy: typeof import('../src/routes/api/immich/[...path]/+server');

function eventWith(key: string, path: string, params: Record<string, string> = {}) {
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

const avatarOf = (key: string) =>
  statusOf(() =>
    avatar.GET(eventWith(key, `/api/users/${MEMBER}/avatar`, { username: MEMBER }) as never)
  );

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-avatars-scope-'));
  process.env.DATABASE_PATH = join(dbDir, 'keys.db');
  const db = (await import('#lib/db/database.ts')).getDatabase();
  keys = await import('#lib/db/api-keys.ts');
  guards = await import('#lib/server/album-asset-access.ts');
  avatar = await import('../src/routes/api/users/[username]/avatar/+server');
  list = await import('../src/routes/api/albums/+server');
  preview = await import('../src/routes/api/albums/[id]/preview/+server');
  media = await import('../src/routes/api/external/media/[id]/+server');
  proxy = await import('../src/routes/api/immich/[...path]/+server');
  db.prepare('INSERT INTO albums (id, name, visibility) VALUES (?, ?, ?)').run(
    ALBUM,
    'open',
    'authenticated'
  );
  db.prepare('INSERT INTO users (id_user, name, photos_asset_id) VALUES (?, ?, ?)').run(
    MEMBER,
    'member',
    PHOTO
  );
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('the avatars reach', () => {
  it('is a scope the admin can give, and it names no album', () => {
    expect(keys.isAlbumScope('avatars')).toBe(true);
    expect(keys.scopeRefusal(['read'], 'avatars')).toBeNull();
    expect(keys.scopeRefusal(['read'], 'avatars', [ALBUM])).not.toBeNull();
    expect(keys.scopeRefusal(['admin'], 'avatars')).not.toBeNull();
  });

  it('an avatars key gets the avatar', async () => {
    const { rawKey } = keys.createApiKey('canari avatars', ['read'], { albumScope: 'avatars' });
    expect(await avatarOf(rawKey)).toBe(200);
  });

  it('an unscoped key still gets the avatar', async () => {
    expect(await avatarOf(keys.createApiKey('legacy', ['read']).rawKey)).toBe(200);
  });

  it('a preview key, an open key and a list key get 403 on the avatar', async () => {
    for (const [scope, albumIds] of [
      ['preview', []],
      ['open', []],
      ['list', [ALBUM]],
    ] as const) {
      const { rawKey } = keys.createApiKey(`k-${scope}`, ['read'], {
        albumScope: scope,
        albumIds: [...albumIds],
      });
      expect(await avatarOf(rawKey)).toBe(403);
    }
  });
});

describe('an avatars key reaches nothing else', () => {
  let rawKey: string;
  beforeAll(() => {
    rawKey = keys.createApiKey('avatars only', ['read'], { albumScope: 'avatars' }).rawKey;
  });

  it('gets 403 on the album list, not an empty 200', async () => {
    expect(await statusOf(() => list.GET(eventWith(rawKey, '/api/albums') as never))).toBe(403);
  });

  it('gets 403 on the preview card', async () => {
    expect(
      await statusOf(() =>
        preview.GET(eventWith(rawKey, `/api/albums/${ALBUM}/preview`, { id: ALBUM }) as never)
      )
    ).toBe(403);
  });

  it('gets 403 on the album guards', async () => {
    const at = eventWith(rawKey, '/x', { id: ALBUM });
    expect(await statusOf(() => guards.requireViewerOfAlbum(at, ALBUM))).toBe(403);
    expect(await statusOf(() => guards.requireAlbumAssetAccess(at, ALBUM, PHOTO))).toBe(403);
  });

  it('gets 403 on external media', async () => {
    expect(
      await statusOf(() =>
        media.GET(eventWith(rawKey, `/api/external/media/${PHOTO}`, { id: PHOTO }) as never)
      )
    ).toBe(403);
  });

  it('gets 403 on the Immich proxy photo reads', async () => {
    for (const path of [`assets/${PHOTO}/thumbnail`, `assets/${PHOTO}/original`]) {
      expect(
        await statusOf(() => proxy.GET(eventWith(rawKey, `/api/immich/${path}`, { path }) as never))
      ).toBe(403);
    }
  });

  it('gets 403 on a route that does not apply its scope (default deny)', async () => {
    const perms = await import('#lib/server/permissions.ts');
    expect(await statusOf(() => perms.requireScope(eventWith(rawKey, '/x'), 'read'))).toBe(403);
  });
});
