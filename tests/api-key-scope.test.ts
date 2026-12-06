/**
 * What an API key may read of the albums: an owner, an expiry and a scope. Against a throwaway
 * SQLite file with the REAL `requireScope` and album guards (only Immich is faked): an unscoped key
 * keeps the reach every key had, a scoped key reaches the albums its scope names and no route that
 * does not apply its scope, and a `preview` key (Canari's link-preview reader) reads one card per
 * album and nothing else.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';

const state = vi.hoisted(() => ({ members: ['11111111-1111-4111-8111-111111111111'] }));

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));
vi.mock('#lib/immich/album-assets.ts', () => ({
  fetchAlbumAssets: async () => state.members.map((id) => ({ id })),
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OPEN = id(1);
const PRIVATE = id(2);
const LISTED = id(3);
const LINK = id(4);
const PHOTO = state.members[0];

let dbDir: string;
let keys: typeof import('#lib/db/api-keys.ts');
let guards: typeof import('#lib/server/album-asset-access.ts');
let perms: typeof import('#lib/server/permissions.ts');
let scope: typeof import('#lib/server/key-album-scope.ts');
let preview: typeof import('../src/routes/api/albums/[id]/preview/+server');
let list: typeof import('../src/routes/api/albums/+server');
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;

function eventWith(
  key: string | null,
  path = `/api/albums/${OPEN}/preview`,
  params = { id: OPEN }
) {
  const url = new URL(`http://gallery.test${path}`);
  return {
    request: new Request(url, { headers: key ? { 'x-api-key': key } : {} }),
    url,
    params,
    locals: {},
    cookies: { get: () => undefined },
    fetch,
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
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-key-scope-'));
  process.env.DATABASE_PATH = join(dbDir, 'keys.db');
  db = (await import('#lib/db/database.ts')).getDatabase();
  keys = await import('#lib/db/api-keys.ts');
  guards = await import('#lib/server/album-asset-access.ts');
  perms = await import('#lib/server/permissions.ts');
  scope = await import('#lib/server/key-album-scope.ts');
  preview = await import('../src/routes/api/albums/[id]/preview/+server');
  list = await import('../src/routes/api/albums/+server');
  const album = db.prepare('INSERT INTO albums (id, name, visibility) VALUES (?, ?, ?)');
  album.run(OPEN, 'open', 'authenticated');
  album.run(PRIVATE, 'private', 'private');
  album.run(LISTED, 'listed', 'private');
  album.run(LINK, 'link', 'unlisted');
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

beforeEach(() => guards.clearAlbumMembershipCache());

describe('a key made before scopes', () => {
  it('stays unscoped and reads every album, the private ones included', async () => {
    const { rawKey } = keys.createApiKey('legacy', ['read']);
    const grant = keys.resolveApiKey(rawKey)!;
    expect(grant.albumScope).toBeNull();
    expect(grant.ownerId).toBeNull();
    for (const album of [OPEN, PRIVATE, LINK]) {
      expect(
        await statusOf(() =>
          guards.requireViewerOfAlbum(eventWith(rawKey, `/x`, { id: album }), album)
        )
      ).toBe(200);
    }
    expect(keys.listApiKeys().find((k) => k.id === grant.id)!.unscoped).toBe(true);
  });
});

describe('a key that expires', () => {
  it('is refused once its day has passed, and revoked keys never work', () => {
    const now = Date.now();
    const { rawKey } = keys.createApiKey('short', ['read'], { expiresAt: now + 1000 });
    expect(keys.resolveApiKey(rawKey, now)).not.toBeNull();
    expect(keys.resolveApiKey(rawKey, now + 1001)).toBeNull();
    expect(keys.verifyRawKeyWithScope(rawKey, 'read')).toBe(true);
    db.prepare('UPDATE api_keys SET revoked = 1 WHERE key_hash IS NOT NULL AND label = ?').run(
      'short'
    );
    expect(keys.resolveApiKey(rawKey, now)).toBeNull();
  });
});

describe('a scoped key', () => {
  it('may not hold write or admin next to an album scope', () => {
    expect(keys.scopeRefusal(['read', 'write'], 'open')).not.toBeNull();
    expect(keys.scopeRefusal(['admin'], 'preview')).not.toBeNull();
    expect(keys.scopeRefusal(['read'], 'list', [])).not.toBeNull();
    expect(keys.scopeRefusal(['read'], 'open', [OPEN])).not.toBeNull();
    expect(keys.scopeRefusal(['read'], 'list', [OPEN])).toBeNull();
    expect(keys.scopeRefusal(['admin'], null)).toBeNull();
  });

  it('`open` reads the authenticated albums and no other', async () => {
    const { rawKey } = keys.createApiKey('open', ['read'], { albumScope: 'open' });
    const grant = keys.resolveApiKey(rawKey)!;
    expect(scope.keyMayReadAlbum(grant, { id: OPEN, visibility: 'authenticated' }).allowed).toBe(
      true
    );
    for (const visibility of ['private', 'unlisted', '', null]) {
      expect(scope.keyMayReadAlbum(grant, { id: PRIVATE, visibility }).allowed).toBe(
        visibility === 'authenticated'
      );
    }
    expect(
      await statusOf(() => guards.requireViewerOfAlbum(eventWith(rawKey, '/x', { id: OPEN }), OPEN))
    ).toBe(200);
    expect(
      await statusOf(() =>
        guards.requireViewerOfAlbum(eventWith(rawKey, '/x', { id: PRIVATE }), PRIVATE)
      )
    ).toBe(403);
  });

  it('`list` reads exactly the albums it names, and only their photos', async () => {
    const { rawKey } = keys.createApiKey('list', ['read'], {
      albumScope: 'list',
      albumIds: [LISTED],
    });
    const at = (album: string) => eventWith(rawKey, '/x', { id: album });
    expect(await statusOf(() => guards.requireViewerOfAlbum(at(LISTED), LISTED))).toBe(200);
    expect(await statusOf(() => guards.requireViewerOfAlbum(at(PRIVATE), PRIVATE))).toBe(403);
    // A photo of the listed album is read as that album's; a photo that is not in it is not.
    expect(await statusOf(() => guards.requireAlbumAssetAccess(at(LISTED), LISTED, PHOTO))).toBe(
      200
    );
    expect(await statusOf(() => guards.requireAlbumAssetAccess(at(LISTED), LISTED, id(900)))).toBe(
      403
    );
  });

  it('is refused by default on a route that does not apply its scope', async () => {
    const { rawKey } = keys.createApiKey('narrow', ['read'], { albumScope: 'open' });
    expect(await statusOf(() => perms.requireScope(eventWith(rawKey), 'read'))).toBe(403);
    expect(
      await statusOf(() => perms.requireScope(eventWith(rawKey), 'read', { allowScopedKey: true }))
    ).toBe(200);
    // An unscoped key is not affected by the default.
    const plain = keys.createApiKey('plain', ['read']).rawKey;
    expect(await statusOf(() => perms.requireScope(eventWith(plain), 'read'))).toBe(200);
  });

  it('the album list shows a scoped key what its scope names, and a preview key nothing', async () => {
    const open = keys.createApiKey('lo', ['read'], { albumScope: 'open' }).rawKey;
    const body = async (key: string) => {
      const res = await list.GET(eventWith(key, '/api/albums') as never);
      return ((await res.json()) as Array<{ albumName: string }>).map((a) => a.albumName);
    };
    expect(await body(open)).toEqual(['open']);
    const previewKey = keys.createApiKey('lp', ['read'], { albumScope: 'preview' }).rawKey;
    expect(await statusOf(() => list.GET(eventWith(previewKey, '/api/albums') as never))).toBe(403);
  });
});

describe('a preview key (Canari link previews)', () => {
  it('reads the card of any album, private included', async () => {
    const { rawKey } = keys.createApiKey('canari', ['read'], { albumScope: 'preview' });
    for (const album of [OPEN, PRIVATE, LINK]) {
      const res = (await preview.GET(
        eventWith(rawKey, `/api/albums/${album}/preview`, { id: album }) as never
      )) as Response;
      expect(res.status).toBe(200);
      expect(Object.keys(await res.json()).toSorted()).toEqual([
        'date',
        'location',
        'name',
        'visibility',
      ]);
    }
  });

  it('reads no photo, no album record, no photo list', async () => {
    const { rawKey } = keys.createApiKey('canari2', ['read'], { albumScope: 'preview' });
    const at = eventWith(rawKey, '/x', { id: OPEN });
    expect(await statusOf(() => guards.requireViewerOfAlbum(at, OPEN))).toBe(403);
    expect(await statusOf(() => guards.requireAlbumAssetAccess(at, OPEN, PHOTO))).toBe(403);
    expect(await statusOf(() => guards.requireAlbumAccess(at, OPEN))).toBe(403);
  });

  it('an unscoped key still reads previews, and a `list` key does not read other albums cards', async () => {
    const plain = keys.createApiKey('plain2', ['read']).rawKey;
    const listKey = keys.createApiKey('list2', ['read'], {
      albumScope: 'list',
      albumIds: [OPEN],
    }).rawKey;
    expect(
      await statusOf(() => preview.GET(eventWith(plain, `/p`, { id: PRIVATE }) as never))
    ).toBe(200);
    expect(
      await statusOf(() => preview.GET(eventWith(listKey, `/p`, { id: PRIVATE }) as never))
    ).toBe(403);
  });
});

describe('the Canari card (a preview key and the cover it then loads)', () => {
  it('returns the same four-field card for every visibility, plus a signed cover URL that opens the cover with no key', async () => {
    const { env } = await import('#lib/server/env.ts');
    const ogCover = await import('../src/routes/api/albums/[id]/og-cover/+server');
    const real = env.AVATAR_SIGNING_KEY;
    (env as { AVATAR_SIGNING_KEY?: string }).AVATAR_SIGNING_KEY = 'card-key';
    try {
      const { rawKey } = keys.createApiKey('canari3', ['read'], { albumScope: 'preview' });
      for (const album of [OPEN, PRIVATE, LINK]) {
        const res = (await preview.GET(
          eventWith(rawKey, `/api/albums/${album}/preview`, { id: album }) as never
        )) as Response;
        const card = (await res.json()) as Record<string, string>;
        expect(['date', 'location', 'name', 'visibility'].every((k) => k in card)).toBe(true);
        // The image is then loaded by a browser: no key, no cookie.
        const url = new URL(card.coverUrl);
        const anonymous = {
          request: new Request(url),
          url,
          params: { id: album },
          locals: {},
          cookies: { get: () => undefined },
          fetch: () => Promise.resolve(new Response('x')),
        } as never;
        const status = await statusOf(() => ogCover.GET(anonymous));
        expect([401, 403]).not.toContain(status);
      }
      // The keyless private cover (what Canari builds today) is still served: accepted exception.
      const bare = new URL(`http://gallery.test/api/albums/${PRIVATE}/og-cover`);
      expect([401, 403]).not.toContain(
        await statusOf(() =>
          ogCover.GET({
            request: new Request(bare),
            url: bare,
            params: { id: PRIVATE },
            locals: {},
            cookies: { get: () => undefined },
            fetch,
          } as never)
        )
      );
    } finally {
      (env as { AVATAR_SIGNING_KEY?: string }).AVATAR_SIGNING_KEY = real;
    }
  });
});
