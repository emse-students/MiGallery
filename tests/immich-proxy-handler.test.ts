/**
 * The Immich proxy handler, run as a function against a fake Immich: the one canonical path, the
 * public-asset exception, the admin routes, who may delete which asset, no search, and the
 * people an asset's detail carries. Ids are synthetic.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { error } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';
import { addMember, ownAlbum, ownAllAlbums } from './membership-helpers';
import { scopedChunkFileId } from '#lib/server/chunk-upload.ts';

type Auth = {
  user: null | { id_user: string; role: string };
  grantedScope: string;
  viaApiKey: boolean;
};

const state = vi.hoisted(() => ({ auth: null as Auth | null, authFails: 0 }));

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));
vi.mock('#lib/server/permissions.ts', () => ({
  requireScope: async (_event: unknown, scope: string) => {
    const auth = state.auth;
    if (state.authFails) {
      throw error(state.authFails, 'the session layer failed');
    }
    if (!auth) {
      throw error(401, 'Authentication required');
    }
    if (scope === 'admin') {
      const admin = auth.viaApiKey ? auth.grantedScope === 'admin' : auth.user?.role === 'admin';
      if (!admin) {
        throw error(403, 'Admin role required');
      }
    }
    return auth;
  },
}));
vi.mock('#lib/server/logs.ts', () => ({ logEvent: async () => undefined }));

const PUBLIC = '00000000-0000-4000-8000-0000000000a1';
const VICTIM = '00000000-0000-4000-8000-0000000000b2';
const OWN = '00000000-0000-4000-8000-0000000000c3';
const DUP = '00000000-0000-4000-8000-0000000000d4';
const PERSON = '00000000-0000-4000-8000-0000000000e5';
/** An unlisted album made before share tokens (its bare id is its link), and one with a token. */
const OLD_LINK = '00000000-0000-4000-8000-0000000000f1';
const TOKENED = '00000000-0000-4000-8000-0000000000f2';
let tokenOfTokened = '';

const member = (id: string, role = 'user'): Auth => ({
  user: { id_user: id, role },
  grantedScope: 'write',
  viaApiKey: false,
});

/** Every URL the fake Immich was asked, and what it answers next. */
let asked: string[] = [];
let answer: (url: string) => Response = () => Response.json({});

let dbDir: string;
let proxy: typeof import('../src/routes/api/immich/[...path]/+server');

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-proxy-handler-'));
  process.env.DATABASE_PATH = join(dbDir, 'proxy.db');
  const database = await import('#lib/db/database.ts');
  const db = database.getDatabase();
  db.prepare("INSERT INTO users (id_user, name, role) VALUES ('m1', 'm1', 'user')").run();
  db.prepare("INSERT INTO users (id_user, name, role) VALUES ('m2', 'm2', 'user')").run();
  // A former mitviste, and a member of the same association WITHOUT the `moderate` right (S5).
  addMember(db, 'mv');
  addMember(db, 'nomod', { can_moderate: 0 });
  // full rights, but in ANOTHER association (it owns none of the albums below)
  addMember(db, 'elsewhere', {}, 'miprod');
  db.prepare(
    "INSERT INTO albums (id, name, visibility, legacy_link_open) VALUES (?, 'old', 'unlisted', 1)"
  ).run(OLD_LINK);
  db.prepare("INSERT INTO albums (id, name, visibility) VALUES (?, 'tokened', 'unlisted')").run(
    TOKENED
  );
  ownAllAlbums(db);
  tokenOfTokened = (await import('#lib/db/share-tokens.ts')).createShareToken({
    albumId: TOKENED,
    createdBy: null,
  }).token;
  const imported = db.prepare(
    "INSERT INTO logs (actor, event_type, target_type, target_id, details) VALUES (?, 'import', 'asset', ?, ?)"
  );
  imported.run('m1', OWN, JSON.stringify({ duplicate: false }));
  // m1 "uploaded" a copy of someone else's photo: Immich answered with the existing id.
  imported.run('m1', DUP, JSON.stringify({ duplicate: true }));
  // A face of VICTIM is m1's: the photo is one m1 reads (asset-access.ts), and still not one m1
  // uploaded, so not one m1 deletes.
  const { FACE_MODEL } = await import('#lib/face-embedding.ts');
  db.prepare(
    `INSERT INTO face_matches (asset_id, face_index, model, user_id, distance, band, state, created_at)
      VALUES (?, 0, ?, 'm1', 0.1, 'auto', 'pending', 0)`
  ).run(VICTIM, FACE_MODEL);
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(String(url));
    return answer(String(url));
  });
  proxy = await import('../src/routes/api/immich/[...path]/+server');
});

afterAll(() => {
  vi.unstubAllGlobals();
  removeTempDir(dbDir);
});

beforeEach(async () => {
  // What Immich said about a photo's albums is kept a minute: each test asks afresh.
  (await import('#lib/server/asset-access.ts')).clearAssetAccessCache();
  asked = [];
  answer = (url) =>
    // The public check asks Immich which albums hold the photo: only PUBLIC is in the unlisted one.
    url.includes('/api/albums?assetId=')
      ? Response.json(url.endsWith(PUBLIC) ? [{ id: OLD_LINK }, { id: TOKENED }] : [])
      : Response.json({});
  state.auth = member('m1');
});

/** Call the handler; `path` is the param as the router hands it over, already decoded ONCE. */
async function send(method: string, path: string, body?: unknown, query = '') {
  const url = new URL(`http://x.test/api/immich/${path}${query}`);
  const request = new Request(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const handler = proxy[method as 'GET' | 'POST' | 'PUT' | 'DELETE'];
  try {
    return await handler({ request, url, params: { path }, fetch } as never);
  } catch (e) {
    return new Response(null, { status: (e as { status?: number }).status ?? 500 });
  }
}

/**
 * The Immich URLs asked, other than the public check's own question (which albums hold a photo),
 * which the proxy asks to decide and never hands over.
 */
const forwarded = () => asked.filter((u) => !u.includes('/api/albums?assetId='));

describe('an anonymous request', () => {
  beforeEach(() => {
    state.auth = null;
  });

  it('gets the picture of a photo through the share link of an album that holds it', async () => {
    // The link's own parameters never reach Immich.
    expect(
      (
        await send(
          'GET',
          `assets/${PUBLIC}/thumbnail`,
          undefined,
          `?size=preview&album=${TOKENED}&k=${tokenOfTokened}`
        )
      ).status
    ).toBe(200);
    expect(forwarded()).toEqual([`http://immich.test/api/assets/${PUBLIC}/thumbnail?size=preview`]);
    asked = [];
    // An album made before tokens is opened by naming it, until its staff rotate the link.
    expect(
      (await send('GET', `assets/${PUBLIC}/thumbnail`, undefined, `?album=${OLD_LINK}`)).status
    ).toBe(200);
  });

  it('is refused a photo that sits in an unlisted album when the request carries no link', async () => {
    // The photo IS in two unlisted albums: a bare photo id grants nothing.
    expect((await send('GET', `assets/${PUBLIC}/thumbnail`)).status).toBe(401);
    expect((await send('GET', `assets/${PUBLIC}/original`)).status).toBe(401);
    expect((await send('GET', `assets/${PUBLIC}/video/playback`)).status).toBe(401);
    expect(forwarded()).toEqual([]);
  });

  it('is refused when the link is the wrong one for the album it names', async () => {
    // A token is the secret of a tokened album: its bare id, a wrong or truncated token open nothing.
    for (const query of [
      `?album=${TOKENED}`,
      `?album=${TOKENED}&k=nope`,
      // the last character CHANGED: a fixed 'A' equals the real token one time in 64
      `?album=${TOKENED}&k=${tokenOfTokened.slice(0, -1)}${tokenOfTokened.endsWith('A') ? 'B' : 'A'}`,
    ]) {
      expect(
        (await send('GET', `assets/${PUBLIC}/thumbnail`, undefined, query)).status,
        query
      ).toBe(403);
    }
    // A token that names no album names nothing to open.
    expect(
      (await send('GET', `assets/${PUBLIC}/thumbnail`, undefined, `?k=${tokenOfTokened}`)).status
    ).toBe(401);
    expect(forwarded()).toEqual([]);
  });

  it('is refused a token that was revoked or has expired', async () => {
    const tokens = await import('#lib/db/share-tokens.ts');
    const expired = tokens.createShareToken({
      albumId: TOKENED,
      createdBy: null,
      expiresAt: Date.now() - 1000,
    });
    expect(
      (
        await send(
          'GET',
          `assets/${PUBLIC}/thumbnail`,
          undefined,
          `?album=${TOKENED}&k=${expired.token}`
        )
      ).status
    ).toBe(403);
    // Revoking closes every link of the album, the one that worked a moment ago included.
    expect(
      (
        await send(
          'GET',
          `assets/${PUBLIC}/thumbnail`,
          undefined,
          `?album=${TOKENED}&k=${tokenOfTokened}`
        )
      ).status
    ).toBe(200);
    tokens.revokeShareTokens(TOKENED);
    expect(
      (
        await send(
          'GET',
          `assets/${PUBLIC}/thumbnail`,
          undefined,
          `?album=${TOKENED}&k=${tokenOfTokened}`
        )
      ).status
    ).toBe(403);
    tokenOfTokened = tokens.createShareToken({ albumId: TOKENED, createdBy: null }).token;
    expect(forwarded().length).toBe(1);
  });

  it('lets only "nobody is signed in" fall to the share link: any other failure is the answer', async () => {
    const link = `?album=${OLD_LINK}`;
    try {
      for (const status of [403, 429, 500]) {
        state.authFails = status;
        expect(
          (await send('GET', `assets/${PUBLIC}/thumbnail`, undefined, link)).status,
          String(status)
        ).toBe(status);
      }
    } finally {
      state.authFails = 0;
    }
    expect(forwarded()).toEqual([]);
    // Control: with the session layer healthy, the same link serves.
    expect((await send('GET', `assets/${PUBLIC}/thumbnail`, undefined, link)).status).toBe(200);
  });

  it('is not let in by the link of an album that does not hold the photo', async () => {
    const res = await send('GET', `assets/${VICTIM}/thumbnail`, undefined, `?album=${OLD_LINK}`);
    expect(res.status).toBe(403);
    expect(forwarded()).toEqual([]);
  });

  it('cannot walk out of a public asset with encoded dot segments, single or double encoded', async () => {
    // `%2e%2e` sent once arrives decoded as `..`; `%252e%252e` arrives as `%2e%2e`.
    for (const path of [
      `assets/${PUBLIC}/thumbnail/../../${VICTIM}/original`,
      `assets/${PUBLIC}/thumbnail/%2e%2e/%2e%2e/${VICTIM}/original`,
      `assets/${PUBLIC}/thumbnail/%2E%2e/%2e%2E/%2e%2e/people/${PERSON}`,
    ]) {
      const res = await send('GET', path);
      expect(res.status, path).not.toBe(200);
    }
    expect(forwarded()).toEqual([]);
  });

  it('is not let in by a Referer naming a shared album the photo is not in', async () => {
    const path = `assets/${VICTIM}/thumbnail`;
    const url = new URL(`http://x.test/api/immich/${path}`);
    const request = new Request(url, { headers: { referer: `http://x.test/albums/${OLD_LINK}` } });
    await expect(
      proxy.GET({ request, url, params: { path }, fetch } as never)
    ).rejects.toMatchObject({
      status: 401,
    });
    expect(forwarded()).toEqual([]);
  });

  it('is answered 503, not served, when Immich does not say which albums hold the photo', async () => {
    answer = () => new Response('down', { status: 500 });
    expect(
      (await send('GET', `assets/${PUBLIC}/thumbnail`, undefined, `?album=${OLD_LINK}`)).status
    ).toBe(503);
    expect(forwarded()).toEqual([]);
  });

  it('gets nothing but the exact public paths', async () => {
    const link = `?album=${OLD_LINK}`;
    expect((await send('GET', `assets/${VICTIM}/thumbnail`, undefined, link)).status).toBe(403);
    expect((await send('GET', `assets/${PUBLIC}/preview`, undefined, link)).status).toBe(401);
    expect((await send('GET', `assets/${PUBLIC}`, undefined, link)).status).toBe(401);
    expect(forwarded()).toEqual([]);
  });
});

describe('a member session', () => {
  it('is refused the admin trash routes', async () => {
    expect((await send('GET', 'timeline/buckets', undefined, '?isTrashed=true')).status).toBe(403);
    expect((await send('POST', 'trash/restore/assets', { ids: [VICTIM] })).status).toBe(403);
    expect(forwarded()).toEqual([]);
  });

  it('may not delete an asset it did not upload, nor one it only re-uploaded a copy of', async () => {
    expect((await send('DELETE', 'assets', { ids: [VICTIM], force: true })).status).toBe(403);
    expect((await send('DELETE', 'assets', { ids: [OWN, VICTIM] })).status).toBe(403);
    expect((await send('DELETE', 'assets', { ids: [DUP] })).status).toBe(403);
    expect((await send('DELETE', 'ASSETS', { ids: [VICTIM] })).status).toBe(403);
    expect((await send('DELETE', 'assets', {})).status).toBe(400);
    expect(forwarded()).toEqual([]);
  });

  it('deletes its own upload, and an admin or a member holding moderate deletes any', async () => {
    expect((await send('DELETE', 'assets', { ids: [OWN] })).status).toBe(200);
    state.auth = member('boss', 'admin');
    expect((await send('DELETE', 'assets', { ids: [VICTIM] })).status).toBe(200);
    state.auth = member('mv');
    expect((await send('DELETE', 'assets', { ids: [VICTIM] })).status).toBe(200);
    // a member without `can_moderate` deletes only what they uploaded: not another's photo
    state.auth = member('nomod');
    expect((await send('DELETE', 'assets', { ids: [VICTIM] })).status).toBe(403);
    expect(forwarded()).toEqual([
      'http://immich.test/api/assets',
      'http://immich.test/api/assets',
      'http://immich.test/api/assets',
    ]);
  });

  it('deletes a photo only through an album its association owns (moderate is scoped)', async () => {
    const held = answer;
    // another association owns one album, so the MiTV member no longer covers every album
    const OTHER_ALBUM = '00000000-0000-4000-8000-0000000000f9';
    const dbx = (await import('#lib/db/database.ts')).getDatabase();
    dbx
      .prepare("INSERT INTO albums (id, name, visibility) VALUES (?, 'other', 'private')")
      .run(OTHER_ALBUM);
    ownAlbum(dbx, OTHER_ALBUM, 'miprod');
    answer = (url) =>
      url.includes('/api/albums?assetId=') ? Response.json([{ id: OLD_LINK }]) : Response.json({});
    state.auth = member('mv');
    expect((await send('DELETE', 'assets', { ids: [VICTIM] })).status).toBe(200);
    state.auth = member('elsewhere');
    expect((await send('DELETE', 'assets', { ids: [VICTIM] })).status).toBe(403);
    // Immich cannot place the photo: refused, never guessed
    answer = (url) =>
      url.includes('/api/albums?assetId=')
        ? new Response('down', { status: 500 })
        : Response.json({});
    (await import('#lib/server/asset-access.ts')).clearAssetAccessCache();
    state.auth = member('mv');
    expect((await send('DELETE', 'assets', { ids: [VICTIM] })).status).toBe(403);
    answer = held;
    dbx.prepare('DELETE FROM album_owners WHERE album_id = ?').run(OTHER_ALBUM);
    dbx.prepare('DELETE FROM albums WHERE id = ?').run(OTHER_ALBUM);
  });

  describe('a photo in no album (S6c)', () => {
    const FILED = OLD_LINK; // an album MiTV owns
    const MITV_UNFILED = '00000000-0000-4000-8000-000000000a10';
    const PROD_UNFILED = '00000000-0000-4000-8000-000000000a11';
    const OTHER_ALBUM = '00000000-0000-4000-8000-000000000a12';
    let rows: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;

    beforeEach(async () => {
      rows = (await import('#lib/db/database.ts')).getDatabase();
      rows
        .prepare("INSERT OR IGNORE INTO albums (id, name, visibility) VALUES (?, 'p', 'private')")
        .run(OTHER_ALBUM);
      ownAlbum(rows, OTHER_ALBUM, 'miprod');
      rows.prepare("INSERT OR REPLACE INTO asset_owners VALUES (?, 'miprod', 1)").run(PROD_UNFILED);
      // Immich: the two unfiled photos sit in no album, any other photo sits in FILED.
      answer = (url) =>
        url.includes('/api/albums?assetId=')
          ? Response.json(
              url.endsWith(PROD_UNFILED) || url.endsWith(MITV_UNFILED) ? [] : [{ id: FILED }]
            )
          : Response.json({});
    });
    afterEach(() => {
      rows.prepare('DELETE FROM asset_owners').run();
      rows.prepare('DELETE FROM album_owners WHERE album_id = ?').run(OTHER_ALBUM);
      rows.prepare('DELETE FROM albums WHERE id = ?').run(OTHER_ALBUM);
    });

    const del = (user: string, ids: string[]) => {
      state.auth = member(user);
      return send('DELETE', 'assets', { ids }).then((r) => r.status);
    };

    it('is deleted with moderate only in its owning association', async () => {
      // no row = MiTV
      expect(await del('mv', [MITV_UNFILED])).toBe(200);
      expect(await del('elsewhere', [MITV_UNFILED])).toBe(403);
      // a row = the uploader's association
      expect(await del('elsewhere', [PROD_UNFILED])).toBe(200);
      expect(await del('mv', [PROD_UNFILED])).toBe(403);
    });

    it('is refused without moderate, and still deleted by the platform admin', async () => {
      expect(await del('nomod', [MITV_UNFILED])).toBe(403);
      state.auth = member('boss', 'admin');
      expect((await send('DELETE', 'assets', { ids: [PROD_UNFILED] })).status).toBe(200);
    });

    it('judges a bulk of mixed photos photo by photo: one outside the right refuses the batch', async () => {
      expect(await del('mv', [FILED, MITV_UNFILED])).toBe(200);
      expect(await del('mv', [FILED, MITV_UNFILED, PROD_UNFILED])).toBe(403);
      expect(await del('elsewhere', [PROD_UNFILED, FILED])).toBe(403);
      expect(await del('elsewhere', [PROD_UNFILED, PROD_UNFILED])).toBe(200);
    });

    it('still lets an uploader delete their own upload whatever its owner', async () => {
      state.auth = member('m1');
      expect((await send('DELETE', 'assets', { ids: [OWN] })).status).toBe(200);
    });
  });

  const lookupsAsked = () => asked.filter((u) => u.includes('/api/albums?assetId=')).length;
  const manyIds = (n: number) =>
    Array.from(
      { length: n },
      (_, i) => `00000000-0000-4000-8000-${String(5000 + i).padStart(12, '0')}`
    );

  it('keeps the fast path while every recorded owner is covered, and loses it for another association', async () => {
    const rows = (await import('#lib/db/database.ts')).getDatabase();
    answer = (url) =>
      url.includes('/api/albums?assetId=')
        ? new Response('down', { status: 500 })
        : Response.json({});
    rows
      .prepare(
        "INSERT INTO asset_owners VALUES ('00000000-0000-4000-8000-000000000b01', 'mitv', 1)"
      )
      .run();
    try {
      state.auth = member('mv');
      expect((await send('DELETE', 'assets', { ids: manyIds(50) })).status).toBe(200);
      expect(lookupsAsked()).toBe(0);
      rows
        .prepare(
          "INSERT INTO asset_owners VALUES ('00000000-0000-4000-8000-000000000b02', 'miprod', 1)"
        )
        .run();
      // an owner mv does not hold moderate in: placement is back, and Immich cannot answer
      expect((await send('DELETE', 'assets', { ids: manyIds(50) })).status).toBe(403);
      expect(lookupsAsked()).toBeGreaterThan(0);
    } finally {
      rows.prepare('DELETE FROM asset_owners').run();
    }
  });

  it('deletes 300 photos with no lookup when moderate covers every album (as before S5)', async () => {
    answer = (url) =>
      url.includes('/api/albums?assetId=')
        ? new Response('down', { status: 500 })
        : Response.json({});
    state.auth = member('mv');
    expect((await send('DELETE', 'assets', { ids: manyIds(300) })).status).toBe(200);
    expect(lookupsAsked()).toBe(0);
    expect(forwarded()).toEqual(['http://immich.test/api/assets']);
  });

  it('places a large batch with bounded parallelism once another association owns an album', async () => {
    const OTHER_ALBUM = '00000000-0000-4000-8000-0000000000f8';
    const dbx = (await import('#lib/db/database.ts')).getDatabase();
    dbx
      .prepare("INSERT INTO albums (id, name, visibility) VALUES (?, 'other2', 'private')")
      .run(OTHER_ALBUM);
    ownAlbum(dbx, OTHER_ALBUM, 'miprod');
    const { PLACEMENT_CONCURRENCY } = await import('#lib/server/immich-proxy-allowlist.ts');
    const held = answer;
    let inFlight = 0;
    let peak = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(String(url));
      if (!String(url).includes('/api/albums?assetId=')) return answer(String(url));
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return Response.json([{ id: OLD_LINK }]);
    });
    try {
      state.auth = member('mv');
      expect((await send('DELETE', 'assets', { ids: manyIds(300) })).status).toBe(200);
      expect(lookupsAsked()).toBe(300);
      expect(peak).toBeLessThanOrEqual(PLACEMENT_CONCURRENCY);
      expect(peak).toBeGreaterThan(1);
      // one photo Immich cannot place refuses the whole batch, and later chunks are not asked
      (await import('#lib/server/asset-access.ts')).clearAssetAccessCache();
      asked = [];
      vi.stubGlobal('fetch', async (url: string) => {
        asked.push(String(url));
        return String(url).includes('/api/albums?assetId=')
          ? new Response('down', { status: 500 })
          : Response.json({});
      });
      expect((await send('DELETE', 'assets', { ids: manyIds(300) })).status).toBe(403);
      expect(lookupsAsked()).toBeLessThan(300);
      expect(forwarded()).toEqual([]);
    } finally {
      vi.stubGlobal('fetch', async (url: string) => {
        asked.push(String(url));
        return answer(String(url));
      });
      answer = held;
      dbx.prepare('DELETE FROM album_owners WHERE album_id = ?').run(OTHER_ALBUM);
      dbx.prepare('DELETE FROM albums WHERE id = ?').run(OTHER_ALBUM);
    }
  });

  it('is refused a route the list does not hold', async () => {
    expect((await send('DELETE', `albums/${VICTIM}/assets`, { ids: [VICTIM] })).status).toBe(404);
    expect((await send('POST', 'sync/stream', { types: ['PeopleV1'] })).status).toBe(404);
    expect(forwarded()).toEqual([]);
  });

  it('may not search: no search route is listed (lot A6)', async () => {
    expect(
      (await send('POST', 'search/metadata', { personIds: [PERSON], type: 'IMAGE' })).status
    ).toBe(404);
    expect(forwarded()).toEqual([]);
  });

  it("never gets the people of an asset's detail, nor does an admin or an API key (lot A6)", async () => {
    answer = () =>
      Response.json({
        id: VICTIM,
        people: [{ id: PERSON, name: 'Someone' }],
        unassignedFaces: [{ boundingBoxX1: 1 }],
        exifInfo: { make: 'x' },
      });
    for (const auth of [
      member('m1'),
      member('boss', 'admin'),
      { user: null, grantedScope: 'admin', viaApiKey: true },
    ]) {
      state.auth = auth;
      const res = await send('GET', `assets/${VICTIM}`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ id: VICTIM, exifInfo: { make: 'x' } });
      expect(text).not.toContain(PERSON);
    }
  });
});

describe('cache validators', () => {
  it("an answer stripped of its people carries none of Immich's validators, and no JSON route takes a conditional", async () => {
    let conditional: string | null = 'unset';
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push(String(url));
      conditional = new Headers(init?.headers).get('if-none-match');
      if (String(url).endsWith('/thumbnail')) {
        return new Response('img', { headers: { 'content-type': 'image/webp', etag: 'W/"img"' } });
      }
      return Response.json(
        { id: VICTIM, people: [{ id: PERSON }] },
        { headers: { etag: 'W/"full"', 'last-modified': 'Thu, 01 Jan 2026 00:00:00 GMT' } }
      );
    });
    const ask = (path: string) => {
      const url = new URL(`http://x.test/api/immich/${path}`);
      const request = new Request(url, { headers: { 'if-none-match': 'W/"full"' } });
      return proxy.GET({ request, url, params: { path }, fetch } as never);
    };
    try {
      for (const auth of [member('m1'), member('boss', 'admin')]) {
        state.auth = auth;
        const res = await ask(`assets/${VICTIM}`);
        expect(res.headers.get('etag')).toBeNull();
        expect(res.headers.get('last-modified')).toBeNull();
        expect(conditional).toBeNull();
      }
      // The media bytes keep their validators both ways.
      const img = await ask(`assets/${VICTIM}/thumbnail`);
      expect(img.headers.get('etag')).toBe('W/"img"');
      expect(conditional).toBe('W/"full"');
    } finally {
      vi.stubGlobal('fetch', async (url: string) => {
        asked.push(String(url));
        return answer(String(url));
      });
    }
  });
});

describe('a chunked upload', () => {
  const CHUNK_DIR = join(process.cwd(), 'data', 'chunk-uploads');
  const fileId = `handler-test-${process.pid}`;
  const partOf = (owner: string) =>
    join(CHUNK_DIR, `immich_proxy_${scopedChunkFileId(owner, fileId)}.part`);

  /** One chunk of an upload, with the headers a client sends. */
  async function chunk(headers: Record<string, string>, bytes = 16) {
    const url = new URL('http://x.test/api/immich/assets');
    const request = new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-file-id': fileId, ...headers },
      body: new Uint8Array(bytes),
    });
    return proxy.POST({ request, url, params: { path: 'assets' }, fetch } as never);
  }

  afterAll(() => {
    for (const owner of ['user:m1', 'user:m2']) {
      rmSync(partOf(owner), { force: true });
      rmSync(`${partOf(owner)}.lock`, { force: true });
      rmSync(`${partOf(owner)}.total`, { force: true });
      rmSync(`${partOf(owner)}.hashes`, { force: true });
    }
  });

  it('refuses an index or a total that is not a whole number in range', async () => {
    for (const headers of [
      { 'x-chunk-index': '-1', 'x-chunk-total': '2' },
      { 'x-chunk-index': 'abc', 'x-chunk-total': '2' },
      { 'x-chunk-index': '2', 'x-chunk-total': '2' },
      { 'x-chunk-index': '0', 'x-chunk-total': '0' },
      { 'x-chunk-index': '0', 'x-chunk-total': '99999' },
    ]) {
      expect((await chunk(headers)).status).toBe(400);
    }
  });

  it('refuses a chunk larger than a chunk may be, and writes nothing for it', async () => {
    const res = await chunk({ 'x-chunk-index': '0', 'x-chunk-total': '2' }, 5 * 1024 * 1024 + 1);
    expect(res.status).toBe(413);
    expect(existsSync(partOf('user:m1'))).toBe(false);
    expect(existsSync(`${partOf('user:m1')}.lock`)).toBe(false);
  });

  it('accepts an in-range chunk and refuses an index past the announced total', async () => {
    const ok = await chunk({ 'x-chunk-index': '0', 'x-chunk-total': '2' });
    expect(ok.status).toBe(200);
    // Announced as ONE chunk: a second index cannot exist.
    const full = await chunk({ 'x-chunk-index': '1', 'x-chunk-total': '1' });
    expect(full.status).toBe(400);
  });

  it('answers a chunk-status for an id that could name a path with a 400', async () => {
    state.auth = member('m1');
    const res = await send('GET', 'assets', undefined, '?chunk-status&fileId=../../x');
    expect(res.status).toBe(400);
  });

  it('scopes a part file to its uploader: two members sending the same x-file-id never share one', async () => {
    const status = async () => {
      const url = new URL('http://x.test/api/immich/assets?chunk-status');
      const request = new Request(url, { headers: { 'x-file-id': fileId } });
      const res = await proxy.GET({ request, url, params: { path: 'assets' }, fetch } as never);
      return (await res.json()) as { exists: boolean; receivedBytes: number };
    };
    state.auth = member('m1');
    expect((await chunk({ 'x-chunk-index': '0', 'x-chunk-total': '2' }, 16)).status).toBe(200);
    expect(await status()).toMatchObject({ exists: true, receivedBytes: 16 });

    state.auth = member('m2');
    // m2 sees nothing of m1's upload, and its own chunk lands in its own file.
    expect((await status()).exists).toBe(false);
    expect((await chunk({ 'x-chunk-index': '0', 'x-chunk-total': '2' }, 32)).status).toBe(200);
    expect(await status()).toMatchObject({ exists: true, receivedBytes: 32 });
    expect(existsSync(partOf('user:m1'))).toBe(true);
    expect(existsSync(partOf('user:m2'))).toBe(true);
    expect(partOf('user:m1')).not.toBe(partOf('user:m2'));

    // m1 resuming with the same id still finds its own file.
    state.auth = member('m1');
    expect(await status()).toMatchObject({ exists: true, receivedBytes: 16 });
  });

  it('pins the total announced by the first chunk and refuses a later chunk that changes it', async () => {
    state.auth = member('m1');
    rmSync(partOf('user:m1'), { force: true });
    expect(
      (await chunk({ 'x-chunk-index': '0', 'x-chunk-total': '3' }, 5 * 1024 * 1024)).status
    ).toBe(200);
    const raised = await chunk({ 'x-chunk-index': '1', 'x-chunk-total': '900' });
    expect(raised.status).toBe(400);
    expect((await chunk({ 'x-chunk-index': '1', 'x-chunk-total': '3' })).status).toBe(200);
  });

  it('refuses on a declared content-length over a chunk, before reading the body', async () => {
    state.auth = member('m1');
    const res = await chunk({
      'x-chunk-index': '0',
      'x-chunk-total': '2',
      'content-length': String(5 * 1024 * 1024 + 1),
    });
    expect(res.status).toBe(413);
  });
});

describe('an upstream failure', () => {
  it('is not relayed as text: the client gets a generic answer, the status is kept', async () => {
    state.auth = member('boss', 'admin');
    answer = () =>
      new Response('connect ECONNREFUSED internal-host.example:2283', {
        status: 502,
        headers: { 'content-type': 'text/plain' },
      });
    const res = await send('GET', `assets/${VICTIM}`);
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('internal-host');
  });
});

describe('a permanent deletion (force) empties the bin only', () => {
  const BIN = '00000000-0000-4000-8000-0000000000a9';
  const LIVE = '00000000-0000-4000-8000-0000000000aa';
  const calls: Array<{ url: string; method: string; body: string }> = [];
  let previous: typeof fetch;

  beforeEach(() => {
    calls.length = 0;
    previous = globalThis.fetch;
    state.auth = member('boss', 'admin');
    // A fake Immich: the bin holds BIN only, and the structured search answers by `trashedAt: ne null`.
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const body = String(init?.body ?? '');
      calls.push({ url: String(url), method: init?.method ?? 'GET', body });
      if (String(url).endsWith('/api/search/metadata')) {
        const or = (JSON.parse(body) as { filter: { or: Array<{ id: { eq: string } }> } }).filter
          .or;
        return Response.json({
          assets: {
            items: or.filter((b) => b.id.eq === BIN).map((b) => ({ id: b.id.eq })),
            nextCursor: null,
          },
        });
      }
      return Response.json({});
    });
  });
  afterEach(() => vi.stubGlobal('fetch', previous));

  const deletes = () => calls.filter((c) => c.method === 'DELETE');

  it('refuses with 409 and deletes nothing when one id is not in the bin', async () => {
    expect((await send('DELETE', 'assets', { ids: [BIN, LIVE], force: true })).status).toBe(409);
    expect(deletes()).toEqual([]);
    // The check asked for trashed assets only, branch by branch.
    const search = calls.find((c) => c.url.endsWith('/api/search/metadata'))!;
    expect((JSON.parse(search.body) as { filter: { or: unknown[] } }).filter.or).toEqual([
      { id: { eq: BIN }, trashedAt: { ne: null } },
      { id: { eq: LIVE }, trashedAt: { ne: null } },
    ]);
  });

  it('forwards the deletion when every id is in the bin', async () => {
    expect((await send('DELETE', 'assets', { ids: [BIN], force: true })).status).toBe(200);
    expect(deletes()).toHaveLength(1);
  });

  it('leaves the non-force deletion (to the trash) alone: no bin check', async () => {
    expect((await send('DELETE', 'assets', { ids: [LIVE], force: false })).status).toBe(200);
    expect((await send('DELETE', 'assets', { ids: [LIVE] })).status).toBe(200);
    expect(calls.some((c) => c.url.endsWith('/api/search/metadata'))).toBe(false);
    expect(deletes()).toHaveLength(2);
  });

  it('keeps the other gates: a member who may not delete is refused before any check', async () => {
    state.auth = member('m1');
    expect((await send('DELETE', 'assets', { ids: [BIN], force: true })).status).toBe(403);
    expect(calls).toEqual([]);
  });
});
