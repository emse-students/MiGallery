/**
 * Share links: the token table, the editor's routes (create, rotate, revoke), the way an album's
 * visibility keeps its links in step, and the album page that carries the token. Handlers are called
 * as functions against a throwaway SQLite file with the session helper scripted.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';
import { addMember, ownAllAlbums } from './membership-helpers';

const state = vi.hoisted(() => ({
  user: null as null | { id_user: string; role: string },
}));

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));
vi.mock('#lib/server/auth.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/auth.ts')>()),
  getCurrentUser: () => state.user,
}));
vi.mock('#lib/server/logs.ts', () => ({ logEvent: async () => undefined }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ALBUM = id(1);
const PRIVATE = id(2);
const OLD = id(3);

/** A former mitviste: an ordinary account holding the rights of the MiTV membership (S5). */
const STAFF = { id_user: 'staff', role: 'user' };
const MEMBER = { id_user: 'member', role: 'user' };

let dbDir: string;
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let tokens: typeof import('#lib/db/share-tokens.ts');
let shareRoute: typeof import('../src/routes/api/albums/[id]/share-link/+server');
let albumRoute: typeof import('../src/routes/api/albums/[id]/+server');
let page: typeof import('../src/routes/albums/[id]/+page.server');

function eventFor(album: string, init?: { method?: string; body?: unknown; query?: string }) {
  const url = new URL(`http://gallery.test/api/albums/${album}${init?.query ?? ''}`);
  return {
    request: new Request(url, {
      method: init?.method ?? 'GET',
      ...(init?.body === undefined
        ? {}
        : { body: JSON.stringify(init.body), headers: { 'content-type': 'application/json' } }),
    }),
    url,
    params: { id: album },
    locals: {},
    cookies: { get: () => undefined },
    fetch,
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

const live = (album: string) => tokens.listLiveShareTokens(album);
const legacyOpen = (album: string) =>
  (
    db.prepare('SELECT legacy_link_open AS open FROM albums WHERE id = ?').get(album) as {
      open: number;
    }
  ).open;

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-share-links-'));
  process.env.DATABASE_PATH = join(dbDir, 'links.db');
  db = (await import('#lib/db/database.ts')).getDatabase();
  tokens = await import('#lib/db/share-tokens.ts');
  shareRoute = await import('../src/routes/api/albums/[id]/share-link/+server');
  albumRoute = await import('../src/routes/api/albums/[id]/+server');
  page = await import('../src/routes/albums/[id]/+page.server');
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

beforeEach(() => {
  state.user = STAFF;
  db.prepare('DELETE FROM album_share_tokens').run();
  db.prepare('DELETE FROM albums').run();
  const album = db.prepare(
    "INSERT INTO albums (id, name, visibility, cover_asset_id) VALUES (?, ?, ?, 'cover')"
  );
  album.run(ALBUM, 'shared', 'unlisted');
  album.run(PRIVATE, 'private', 'private');
  album.run(OLD, 'old', 'unlisted');
  addMember(db, STAFF.id_user);
  ownAllAlbums(db);
  db.prepare('UPDATE albums SET legacy_link_open = 1 WHERE id = ?').run(OLD);
});

describe('the token table', () => {
  it('knows a live token of its own album and nothing else', () => {
    const { token } = tokens.createShareToken({ albumId: ALBUM, createdBy: 'staff' });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokens.isShareTokenValid(ALBUM, token)).toBe(true);
    expect(tokens.isShareTokenValid(OLD, token)).toBe(false);
    expect(tokens.isShareTokenValid(ALBUM, `${token}x`)).toBe(false);
    expect(tokens.isShareTokenValid(ALBUM, null)).toBe(false);
    expect(tokens.isShareTokenValid(ALBUM, '')).toBe(false);
  });

  it('refuses an expired token, and one that is revoked', () => {
    const now = Date.now();
    const { token } = tokens.createShareToken({
      albumId: ALBUM,
      createdBy: null,
      expiresAt: now + 1000,
      now,
    });
    expect(tokens.isShareTokenValid(ALBUM, token, now + 999)).toBe(true);
    expect(tokens.isShareTokenValid(ALBUM, token, now + 1000)).toBe(false);
    const fresh = tokens.createShareToken({ albumId: ALBUM, createdBy: null }).token;
    tokens.revokeShareTokens(ALBUM);
    expect(tokens.isShareTokenValid(ALBUM, fresh)).toBe(false);
  });

  it('a rotation revokes every earlier link and closes the bare-id link of an old album', () => {
    const first = tokens.createShareToken({ albumId: OLD, createdBy: null });
    // Minting a token for an old album also closes its bare-id link: the album has a credential now.
    expect(legacyOpen(OLD)).toBe(0);
    const second = tokens.createShareToken({ albumId: OLD, createdBy: null, rotate: true });
    expect(tokens.isShareTokenValid(OLD, first.token)).toBe(false);
    expect(tokens.isShareTokenValid(OLD, second.token)).toBe(true);
    expect(live(OLD)).toHaveLength(1);
  });
});

describe('the share-link route', () => {
  it('is the staff only: a member may neither read nor mint', async () => {
    state.user = MEMBER;
    expect(await statusOf(() => shareRoute.GET(eventFor(ALBUM) as never))).toBe(403);
    expect(
      await statusOf(() => shareRoute.POST(eventFor(ALBUM, { method: 'POST', body: {} }) as never))
    ).toBe(403);
    expect(
      await statusOf(() => shareRoute.DELETE(eventFor(ALBUM, { method: 'DELETE' }) as never))
    ).toBe(403);
    expect(live(ALBUM)).toEqual([]);
  });

  it('mints a link only for an unlisted album', async () => {
    expect(
      await statusOf(() =>
        shareRoute.POST(eventFor(PRIVATE, { method: 'POST', body: {} }) as never)
      )
    ).toBe(409);
    const res = await shareRoute.POST(eventFor(ALBUM, { method: 'POST', body: {} }) as never);
    expect(res.status).toBe(200);
    expect(live(ALBUM)).toHaveLength(1);
  });

  it('bounds a link by a whole number of days from 1 to 365, and refuses any other value', async () => {
    for (const expiresInDays of [0, -1, 366, 1.5, '7', true]) {
      expect(
        await statusOf(() =>
          shareRoute.POST(eventFor(ALBUM, { method: 'POST', body: { expiresInDays } }) as never)
        )
      ).toBe(400);
    }
    expect(live(ALBUM)).toEqual([]);
    const res = await shareRoute.POST(
      eventFor(ALBUM, { method: 'POST', body: { expiresInDays: 7 } }) as never
    );
    expect(res.status).toBe(200);
    const [row] = live(ALBUM);
    expect(row.expires_at).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    expect(row.expires_at).toBeLessThan(Date.now() + 8 * 86_400_000);
  });

  it('rotates: the new link opens, every old one - the bare id of an old album too - stops', async () => {
    const res = await shareRoute.POST(
      eventFor(OLD, { method: 'POST', body: { rotate: true } }) as never
    );
    expect(res.status).toBe(200);
    expect(legacyOpen(OLD)).toBe(0);
    expect(live(OLD)).toHaveLength(1);
    const read = await shareRoute.GET(eventFor(OLD) as never);
    expect(await read.json()).toMatchObject({ unlisted: true, legacy: false });
  });

  it('reports an album that still answers to its bare id', async () => {
    const read = await shareRoute.GET(eventFor(OLD) as never);
    expect(await read.json()).toMatchObject({ unlisted: true, legacy: true, links: [] });
  });

  it('revokes every link, the bare id included', async () => {
    tokens.createShareToken({ albumId: OLD, createdBy: null });
    db.prepare('UPDATE albums SET legacy_link_open = 1 WHERE id = ?').run(OLD);
    const res = await shareRoute.DELETE(eventFor(OLD, { method: 'DELETE' }) as never);
    expect(res.status).toBe(200);
    expect(live(OLD)).toEqual([]);
    expect(legacyOpen(OLD)).toBe(0);
  });
});

describe('the visibility keeps the links in step', () => {
  const patch = (album: string, visibility: unknown) =>
    statusOf(() =>
      albumRoute.PATCH(eventFor(album, { method: 'PATCH', body: { visibility } }) as never)
    );

  it('an album that becomes unlisted is given its first token at once', async () => {
    expect(await patch(PRIVATE, 'unlisted')).toBe(200);
    expect(live(PRIVATE)).toHaveLength(1);
    expect(legacyOpen(PRIVATE)).toBe(0);
  });

  it('an album that stops being unlisted loses every link, and coming back starts clean', async () => {
    tokens.createShareToken({ albumId: OLD, createdBy: null });
    db.prepare('UPDATE albums SET legacy_link_open = 1 WHERE id = ?').run(OLD);
    expect(await patch(OLD, 'private')).toBe(200);
    expect(live(OLD)).toEqual([]);
    expect(legacyOpen(OLD)).toBe(0);
    expect(await patch(OLD, 'unlisted')).toBe(200);
    expect(live(OLD)).toHaveLength(1);
    expect(legacyOpen(OLD)).toBe(0);
  });

  it('saving an unlisted album as unlisted again changes no link', async () => {
    const before = tokens.createShareToken({ albumId: ALBUM, createdBy: null }).token;
    expect(await patch(ALBUM, 'unlisted')).toBe(200);
    expect(live(ALBUM)).toHaveLength(1);
    // The same link still opens: nothing was minted or revoked.
    expect(tokens.isShareTokenValid(ALBUM, before)).toBe(true);
  });

  it('refuses a visibility this gallery does not define', async () => {
    expect(await patch(ALBUM, 'public')).toBe(400);
    expect(await patch(ALBUM, '')).toBe(400);
  });
});

describe('the album page', () => {
  const load = (album: string, query = '', user: unknown = null) =>
    page.load({
      params: { id: album },
      parent: async () => ({ session: user ? { user } : null }),
      url: new URL(`http://gallery.test/albums/${album}${query}`),
      fetch,
    } as never) as Promise<{ shareToken?: string | null }>;

  it('opens an album made before tokens to its bare id, with no session', async () => {
    expect(await load(OLD)).toMatchObject({ album: { id: OLD } });
  });

  it('opens a tokened album to its token only, and hands the token to the page', async () => {
    const { token } = tokens.createShareToken({ albumId: ALBUM, createdBy: null });
    expect(await load(ALBUM, `?k=${token}`)).toMatchObject({ shareToken: token });
    // The bare id, a wrong token: an anonymous visitor is sent to sign in, carrying the link.
    for (const query of ['', '?k=nope']) {
      await expect(load(ALBUM, query)).rejects.toMatchObject({ status: 303 });
    }
  });

  it('sends a signed-in member without a grant home from a tokened album, and lets a grant in', async () => {
    tokens.createShareToken({ albumId: ALBUM, createdBy: null });
    await expect(load(ALBUM, '', MEMBER)).rejects.toMatchObject({ status: 303, location: '/' });
    db.prepare(
      "INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'user', 'member')"
    ).run(ALBUM);
    expect(await load(ALBUM, '', MEMBER)).toMatchObject({ album: { id: ALBUM }, shareToken: null });
  });
});

describe('an erased account', () => {
  it('leaves the keys and links it made ownerless, never naming it', async () => {
    const { deleteUserAccountRows } = await import('#lib/server/face-erasure.ts');
    db.prepare("INSERT INTO users (id_user, name, role) VALUES ('gone', 'gone', 'user')").run();
    const keys = await import('#lib/db/api-keys.ts');
    const { id: keyId } = keys.createApiKey('made by gone', ['read'], { ownerId: 'gone' });
    tokens.createShareToken({ albumId: ALBUM, createdBy: 'gone' });
    deleteUserAccountRows(db as never, 'gone');
    expect(db.prepare('SELECT owner_id FROM api_keys WHERE id = ?').get(keyId)).toEqual({
      owner_id: null,
    });
    expect(live(ALBUM).map((row) => row.created_by)).toEqual([null]);
  });
});

describe('a share token is stored as a hash', () => {
  it('the database holds no usable link, and no route gives one back', async () => {
    const made = tokens.createShareToken({ albumId: ALBUM, createdBy: null });
    const stored = db.prepare('SELECT token_hash FROM album_share_tokens').all() as Array<{
      token_hash: string;
    }>;
    expect(stored.map((r) => r.token_hash)).toEqual([tokens.hashShareToken(made.token)]);
    expect(JSON.stringify(stored)).not.toContain(made.token);
    // The hash is not a credential: presenting it opens nothing.
    expect(tokens.isShareTokenValid(ALBUM, stored[0].token_hash)).toBe(false);
    const read = await shareRoute.GET(eventFor(ALBUM) as never);
    expect(JSON.stringify(await read.json())).not.toContain(made.token);
    // The one answer that carries the token is the one that makes it.
    const minted = await shareRoute.POST(eventFor(ALBUM, { method: 'POST', body: {} }) as never);
    expect(((await minted.json()) as { link: { token: string } }).link.token).toMatch(
      /^[A-Za-z0-9_-]{43}$/
    );
  });
});
