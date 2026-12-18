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
import { join, relative, sep } from 'node:path';
import { readdirSync, readFileSync, statSync } from 'node:fs';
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
vi.mock('#lib/server/avatar-presence.ts', async (orig) => ({
  ...(await orig<typeof import('#lib/server/avatar-presence.ts')>()),
  usersWithPhoto: (ids: string[]) => ids,
  avatarPresenceOf: (ids: string[]) => ({
    withPhoto: ids,
    versions: new Map(ids.map((id) => [id, '0123456789abcdef'])),
  }),
}));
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

describe('avatar presence (what Canari core-service asks with the same key)', () => {
  const presence = async (key: string) => {
    const mod = await import('../src/routes/api/users/avatar-presence/+server');
    return statusOf(() =>
      mod.GET(eventWith(key, `/api/users/avatar-presence?ids=${MEMBER}`) as never)
    );
  };

  it('an avatars key gets the list and the versions of ONE reading: the same members', async () => {
    const mod = await import('../src/routes/api/users/avatar-presence/+server');
    const key = keys.createApiKey('p-one', ['read'], { albumScope: 'avatars' }).rawKey;
    const res = (await mod.GET(
      eventWith(key, `/api/users/avatar-presence?ids=${MEMBER}`) as never
    )) as Response;
    const body = (await res.json()) as { withPhoto: string[]; versions: Record<string, string> };
    expect(body.withPhoto).toEqual([MEMBER]);
    expect(Object.keys(body.versions)).toEqual(body.withPhoto);
  });

  it('an avatars key gets 200, an unscoped key 200, a preview key 403', async () => {
    expect(
      await presence(keys.createApiKey('p-av', ['read'], { albumScope: 'avatars' }).rawKey)
    ).toBe(200);
    expect(await presence(keys.createApiKey('p-un', ['read']).rawKey)).toBe(200);
    expect(
      await presence(keys.createApiKey('p-pv', ['read'], { albumScope: 'preview' }).rawKey)
    ).toBe(403);
  });
});

/** Every `+server.ts` under src/routes/api, with the HTTP methods it exports. */
function apiRoutes(dir = join(__dirname, '../src/routes/api')): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return apiRoutes(full);
    return name === '+server.ts' ? [full] : [];
  });
}

describe('an avatars key is refused on every API route but the two avatar routes', () => {
  // The routes that judge an album-scoped key themselves (each tested above for the avatars key)
  // and the two avatar routes. A route added later is NOT here, so it must refuse the key.
  const OWN_GATE = [
    'api/albums/+server.ts',
    'api/external/media/[id]/+server.ts',
    'api/immich/[...path]/+server.ts',
    'api/users/[username]/avatar/+server.ts',
    'api/users/avatar-presence/+server.ts',
  ];
  const rel = (f: string) => relative(join(__dirname, '../src/routes'), f).split(sep).join('/');

  it('only the known routes opt out of the default deny', () => {
    const optedOut = apiRoutes()
      .filter((f) =>
        /allowScopedKey|requireAvatarRead|requireViewerOfAlbum|requireAlbumAssetAccess|requireAlbumAccess/.test(
          readFileSync(f, 'utf8')
        )
      )
      .map(rel);
    // album guards are judged per album and refuse an avatars key (tested above): allowed here.
    for (const f of optedOut) {
      const text = readFileSync(join(__dirname, '../src/routes', f), 'utf8');
      if (/allowScopedKey|requireAvatarRead/.test(text)) {
        expect(OWN_GATE).toContain(f);
      }
    }
  });

  it('every other route that asks requireScope answers an avatars key with 403', async () => {
    const { rawKey } = keys.createApiKey('walk', ['read'], { albumScope: 'avatars' });
    const params = new Proxy({}, { get: () => 'x' }) as Record<string, string>;
    let walked = 0;
    for (const file of apiRoutes()) {
      const text = readFileSync(file, 'utf8');
      if (OWN_GATE.includes(rel(file)) || !/requireScope\(/.test(text)) continue;
      if (/requireScope\([^)]*'public'/.test(text)) continue;
      const mod = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        const handler = mod[method];
        if (typeof handler !== 'function') continue;
        const url = new URL('http://gallery.test/' + rel(file));
        const event = {
          request: new Request(url, { method, headers: { 'x-api-key': rawKey } }),
          url,
          params,
          locals: {},
          cookies: { get: () => undefined },
          fetch: () => Promise.reject(new Error('no network')),
          getClientAddress: () => '203.0.113.1',
        } as unknown as RequestEvent;
        const status = await statusOf(() => (handler as (e: RequestEvent) => unknown)(event));
        // 403 from requireScope; a route that gates on a session first may answer 401/403.
        expect([401, 403], `${method} ${rel(file)}`).toContain(status);
        walked++;
      }
    }
    expect(walked).toBeGreaterThan(20);
  }, 120_000);
});
