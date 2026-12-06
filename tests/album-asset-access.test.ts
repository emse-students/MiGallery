/**
 * The guards of an album's own routes (`album-asset-access.ts`) against a throwaway SQLite file:
 * which request opens an unlisted album without a session. The credential is the album's link - its
 * share token, or for an album made before tokens its bare id - and the photo must be a member of
 * that album. Immich and the session helper are faked.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';

const state = vi.hoisted(() => ({ members: [] as string[], fail: false }));
const requireScope = vi.fn();

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich', IMMICH_API_KEY: 'k' },
}));
vi.mock('#lib/immich/album-assets.ts', () => ({
  fetchAlbumAssets: async () => {
    if (state.fail) {
      throw new Error('immich down');
    }
    return state.members.map((id) => ({ id }));
  },
}));
vi.mock('#lib/server/permissions.ts', () => ({
  requireScope: (...a: unknown[]) => requireScope(...a),
}));

const OLD = '00000000-0000-4000-8000-000000000001';
const TOKENED = '00000000-0000-4000-8000-000000000002';
const PRIVATE = '00000000-0000-4000-8000-000000000003';
const OPEN = '00000000-0000-4000-8000-000000000004';
const MIXED_CASE = '00000000-0000-4000-8000-000000000005';
const UNKNOWN = '00000000-0000-4000-8000-000000000009';

let dbDir: string;
let guards: typeof import('#lib/server/album-asset-access.ts');
let tokens: typeof import('#lib/db/share-tokens.ts');
let token = '';

/** The request as a route receives it: `query` is the part after the path, `?k=...` for a link. */
const eventOf = (query = '') =>
  ({
    fetch,
    request: new Request(`http://x/?visibility=unlisted`),
    url: new URL(`http://x/api/albums/a${query}`),
  }) as never;

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-album-guards-'));
  process.env.DATABASE_PATH = join(dbDir, 'guards.db');
  const { getDatabase } = await import('#lib/db/database.ts');
  guards = await import('#lib/server/album-asset-access.ts');
  tokens = await import('#lib/db/share-tokens.ts');
  const db = getDatabase();
  const album = db.prepare('INSERT INTO albums (id, name, visibility) VALUES (?, ?, ?)');
  album.run(OLD, 'old', 'unlisted');
  db.prepare('UPDATE albums SET legacy_link_open = 1 WHERE id = ?').run(OLD);
  album.run(TOKENED, 'tokened', 'unlisted');
  token = tokens.createShareToken({ albumId: TOKENED, createdBy: null }).token;
  album.run(PRIVATE, 'private', 'private');
  album.run(OPEN, 'open', 'authenticated');
  album.run(MIXED_CASE, 'mixed', 'Unlisted');
  db.prepare('UPDATE albums SET legacy_link_open = 1 WHERE id = ?').run(MIXED_CASE);
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

beforeEach(() => {
  requireScope.mockReset().mockImplementation(async () => {
    throw new Error('requires a session');
  });
  guards.clearAlbumMembershipCache();
  state.members = [];
  state.fail = false;
});

describe('requireAlbumAssetAccess', () => {
  it('ignores a visibility hint in the request: a private album needs a session', async () => {
    state.members = ['a1'];
    await expect(guards.requireAlbumAssetAccess(eventOf(), PRIVATE, 'a1')).rejects.toThrow(
      'requires a session'
    );
  });

  it('an unknown album needs a session', async () => {
    await expect(guards.requireAlbumAssetAccess(eventOf(), UNKNOWN, 'a1')).rejects.toThrow(
      'requires a session'
    );
  });

  it('lets an album made before tokens serve its own photo to its bare id, without a session', async () => {
    state.members = ['a1'];
    await expect(guards.requireAlbumAssetAccess(eventOf(), OLD, 'a1')).resolves.toBeUndefined();
    expect(requireScope).not.toHaveBeenCalled();
  });

  it('lets a tokened album serve its own photo to its token only', async () => {
    state.members = ['a1'];
    await expect(
      guards.requireAlbumAssetAccess(eventOf(`?k=${token}`), TOKENED, 'a1')
    ).resolves.toBeUndefined();
    await expect(guards.requireAlbumAssetAccess(eventOf(), TOKENED, 'a1')).rejects.toThrow(
      'requires a session'
    );
    await expect(
      guards.requireAlbumAssetAccess(eventOf('?k=wrong'), TOKENED, 'a1')
    ).rejects.toThrow('requires a session');
  });

  it('does not let the token of one album open another album', async () => {
    state.members = ['a1'];
    await expect(
      guards.requireAlbumAssetAccess(eventOf(`?k=${token}`), OLD, 'a1')
    ).resolves.toBeUndefined();
    // OLD opens to its id anyway; the point is a private album, which no token opens.
    await expect(
      guards.requireAlbumAssetAccess(eventOf(`?k=${token}`), PRIVATE, 'a1')
    ).rejects.toThrow('requires a session');
  });

  it('does not let a link unlock a photo that is not in the album', async () => {
    state.members = ['a1'];
    await expect(guards.requireAlbumAssetAccess(eventOf(), OLD, 'other')).rejects.toThrow(
      'requires a session'
    );
    await expect(
      guards.requireAlbumAssetAccess(eventOf(`?k=${token}`), TOKENED, 'other')
    ).rejects.toThrow('requires a session');
  });

  it('stops serving a token the moment it is revoked or has expired', async () => {
    state.members = ['a1'];
    const short = tokens.createShareToken({
      albumId: TOKENED,
      createdBy: null,
      expiresAt: Date.now() - 1000,
    });
    await expect(
      guards.requireAlbumAssetAccess(eventOf(`?k=${short.token}`), TOKENED, 'a1')
    ).rejects.toThrow('requires a session');
    const fresh = tokens.createShareToken({ albumId: TOKENED, createdBy: null });
    await expect(
      guards.requireAlbumAssetAccess(eventOf(`?k=${fresh.token}`), TOKENED, 'a1')
    ).resolves.toBeUndefined();
    tokens.revokeShareTokens(TOKENED);
    await expect(
      guards.requireAlbumAssetAccess(eventOf(`?k=${fresh.token}`), TOKENED, 'a1')
    ).rejects.toThrow('requires a session');
    // Back to the state the other tests expect.
    token = tokens.createShareToken({ albumId: TOKENED, createdBy: null }).token;
  });
});

describe('requireAlbumAssetAccess failure modes', () => {
  it('fails closed when Immich is down', async () => {
    state.fail = true;
    await expect(guards.requireAlbumAssetAccess(eventOf(), OLD, 'a1')).rejects.toThrow(
      'requires a session'
    );
  });

  it('does not cache an empty list, so the next request can succeed', async () => {
    await expect(guards.requireAlbumAssetAccess(eventOf(), OLD, 'a1')).rejects.toThrow(
      'requires a session'
    );
    state.members = ['a1'];
    await expect(guards.requireAlbumAssetAccess(eventOf(), OLD, 'a1')).resolves.toBeUndefined();
  });

  it('reads the visibility case-insensitively, like the album page does', async () => {
    state.members = ['a1'];
    await expect(
      guards.requireAlbumAssetAccess(eventOf(), MIXED_CASE, 'a1')
    ).resolves.toBeUndefined();
  });
});

describe('the membership cache', () => {
  it('forgets an album the moment MiGallery adds or removes a photo of it', async () => {
    const { albumMembershipChanged } = await import('#lib/server/membership-invalidation.ts');
    state.members = ['a1'];
    await expect(guards.requireAlbumAssetAccess(eventOf(), OLD, 'a1')).resolves.toBeUndefined();
    // Removed in Immich: the cache (a minute) still serves it ...
    state.members = ['b2'];
    await expect(guards.requireAlbumAssetAccess(eventOf(), OLD, 'a1')).resolves.toBeUndefined();
    // ... until the removal is MiGallery's own.
    albumMembershipChanged(OLD, ['a1']);
    await expect(guards.requireAlbumAssetAccess(eventOf(), OLD, 'a1')).rejects.toThrow(
      'requires a session'
    );
  });
});

describe('requireAlbumAccess', () => {
  it('is public only for the holder of an unlisted album link', async () => {
    await expect(guards.requireAlbumAccess(eventOf(), OLD)).resolves.toBeUndefined();
    await expect(
      guards.requireAlbumAccess(eventOf(`?k=${token}`), TOKENED)
    ).resolves.toBeUndefined();
    await expect(guards.requireAlbumAccess(eventOf(), TOKENED)).rejects.toThrow(
      'requires a session'
    );
    await expect(guards.requireAlbumAccess(eventOf(), OPEN)).rejects.toThrow('requires a session');
  });
});
