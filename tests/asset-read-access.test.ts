/**
 * Reading ONE photo by its id follows the photo's own rule (`requireAssetRead`,
 * `#lib/server/asset-access.ts`) on every route that serves one without naming an album: the Immich
 * proxy (record, picture, file, video), the external media route and a download. The handlers are
 * called as functions against a throwaway SQLite file and a fake Immich; each branch of the rule
 * has the case that lets a member in and the case that does not.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';
import { addMember, ownAlbum, ownAllAlbums } from './membership-helpers';

type Viewer = { id_user: string; role: string; formation?: string; promo?: number };

// The refusal line is a warn, which the logger drops under test unless told otherwise; the level
// is read when the logger loads, so it is set before anything imports it.
vi.hoisted(() => {
  process.env.LOG_LEVEL = 'warn';
});

const state = vi.hoisted(() => ({
  user: null as null | { id_user: string; role: string; formation?: string; promo?: number },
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
const OPEN_ALBUM = id(1);
const PRIVATE_ALBUM = id(2);
/** An album Immich has and the gallery's own table does not (a system album). */
const FOREIGN_ALBUM = id(3);

const MINE = id(10);
const ASKED_OF_ME = id(11);
const NOT_ME = id(12);
const ASKED_OF_OTHER = id(13);
const OWNERS = id(14);
const OWNERS_UNANSWERED = id(15);
const IN_OPEN = id(20);
const IN_PRIVATE = id(21);
const IN_FOREIGN = id(22);
const NOWHERE = id(23);
/** An unlisted album with a share token, and two photos in it: one also sits in the private album. */
const SHARED_ALBUM = id(4);
const IN_SHARED = id(24);
const IN_SHARED_AND_PRIVATE = id(25);
/** An unlisted album made before tokens (its bare id is its link) and its photo. */
const LEGACY_ALBUM = id(5);
const IN_LEGACY = id(26);
let sharedToken = '';

const MEMBER: Viewer = { id_user: 'member', role: 'user', formation: 'ICM', promo: 2026 };
/** A former mitviste: an ordinary account holding the rights of the MiTV membership (S5). */
const STAFF: Viewer = { id_user: 'staff', role: 'user' };

/** What the fake Immich knows: the albums holding each photo. */
const albumsOf: Record<string, string[]> = {
  [IN_OPEN]: [OPEN_ALBUM],
  [IN_PRIVATE]: [PRIVATE_ALBUM],
  [IN_FOREIGN]: [FOREIGN_ALBUM],
  [IN_SHARED]: [SHARED_ALBUM],
  [IN_LEGACY]: [LEGACY_ALBUM],
  [IN_SHARED_AND_PRIVATE]: [PRIVATE_ALBUM, SHARED_ALBUM],
};
let immichDown = false;
/** Every request the fake Immich received. */
let asked: Array<{ url: string; body: string | null }> = [];

function immich(url: string, init?: RequestInit): Response {
  asked.push({ url, body: typeof init?.body === 'string' ? init.body : null });
  const holding = /\/api\/albums\?assetId=([0-9a-f-]+)$/.exec(url);
  if (holding) {
    return immichDown
      ? new Response('down', { status: 500 })
      : Response.json((albumsOf[holding[1]] ?? []).map((album) => ({ id: album })));
  }
  if (url.endsWith('/api/download/archive')) {
    return new Response('zip', { headers: { 'content-type': 'application/zip' } });
  }
  if (/\/(thumbnail|original|playback)(\?|$)/.test(url)) {
    return new Response('picture', { headers: { 'content-type': 'image/jpeg' } });
  }
  return Response.json({ id: 'record', assets: [] });
}

type Handler = (event: RequestEvent) => Promise<Response> | Response;

let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let proxy: typeof import('../src/routes/api/immich/[...path]/+server');
let media: typeof import('../src/routes/api/external/media/[id]/+server');
let mint: typeof import('../src/routes/api/download/+server');
let redeem: typeof import('../src/routes/api/download/[token]/+server');
let access: typeof import('#lib/server/asset-access.ts');
let albumAccess: typeof import('#lib/server/album-asset-access.ts');

/** A request as a handler receives it. */
function eventFor(
  path: string,
  params: Record<string, string>,
  init?: { method: string; body: unknown }
): RequestEvent {
  const url = new URL(`http://gallery.test${path}`);
  return {
    request: new Request(url, {
      method: init?.method ?? 'GET',
      ...(init
        ? { body: JSON.stringify(init.body), headers: { 'content-type': 'application/json' } }
        : {}),
    }),
    url,
    params,
    locals: {},
    cookies: { get: () => undefined },
    fetch,
  } as unknown as RequestEvent;
}

/** The status a handler ends with: the one a SvelteKit `error()` throws, or the one it returns. */
async function statusOf(handler: Handler, event: RequestEvent): Promise<number> {
  try {
    return (await handler(event)).status;
  } catch (thrown) {
    return (thrown as { status?: number }).status ?? 500;
  }
}

/** Every way one photo is read by its id alone, each answering for `photo`. */
function reads(photo: string): Array<[string, () => Promise<number>]> {
  const viaProxy = (tail: string) => (): Promise<number> => {
    const path = `assets/${photo}${tail}`;
    return statusOf(proxy.GET as unknown as Handler, eventFor(`/api/immich/${path}`, { path }));
  };
  return [
    ['record', viaProxy('')],
    ['thumbnail', viaProxy('/thumbnail')],
    ['original', viaProxy('/original')],
    ['video', viaProxy('/video/playback')],
    [
      'external media',
      () =>
        statusOf(
          media.GET as unknown as Handler,
          eventFor(`/api/external/media/${photo}`, { id: photo })
        ),
    ],
  ];
}

/** The status of every read of `photo`, by name. */
async function statuses(photo: string): Promise<Array<[string, number]>> {
  const out: Array<[string, number]> = [];
  for (const [name, read] of reads(photo)) out.push([name, await read()]);
  return out;
}

const all = (status: number) => reads(MINE).map(([name]) => [name, status]);

const mintFor = (body: unknown) =>
  mint.POST(eventFor('/api/download', {}, { method: 'POST', body }) as never) as Promise<Response>;

beforeAll(async () => {
  const dbDir = mkdtempSync(join(tmpdir(), 'migallery-asset-reads-'));
  process.env.DATABASE_PATH = join(dbDir, 'migallery.db');
  cleanup = () => removeTempDir(dbDir);
  const { getDatabase } = await import('#lib/db/database.ts');
  const { FACE_MODEL } = await import('#lib/face-embedding.ts');
  db = getDatabase();
  const user = db.prepare("INSERT INTO users (id_user, name, role) VALUES (?, ?, 'user')");
  for (const name of ['member', 'owner', 'other']) user.run(name, name);
  const album = db.prepare(
    'INSERT INTO albums (id, name, visibility, visible) VALUES (?, ?, ?, 1)'
  );
  album.run(OPEN_ALBUM, 'open', 'authenticated');
  album.run(PRIVATE_ALBUM, 'private', 'private');
  album.run(SHARED_ALBUM, 'shared', 'unlisted');
  album.run(LEGACY_ALBUM, 'legacy', 'unlisted');
  db.prepare('UPDATE albums SET legacy_link_open = 1 WHERE id = ?').run(LEGACY_ALBUM);
  addMember(db, STAFF.id_user);
  ownAllAlbums(db);
  sharedToken = (await import('#lib/db/share-tokens.ts')).createShareToken({
    albumId: SHARED_ALBUM,
    createdBy: null,
  }).token;
  const face = db.prepare(
    `INSERT INTO face_matches (asset_id, face_index, model, user_id, distance, band, state, created_at)
      VALUES (?, 0, ?, ?, 0.1, ?, ?, 0)`
  );
  face.run(MINE, FACE_MODEL, 'member', 'auto', 'pending');
  face.run(ASKED_OF_ME, FACE_MODEL, 'member', 'suggested', 'pending');
  face.run(NOT_ME, FACE_MODEL, 'member', 'suggested', 'rejected');
  face.run(ASKED_OF_OTHER, FACE_MODEL, 'other', 'suggested', 'pending');
  face.run(OWNERS, FACE_MODEL, 'owner', 'suggested', 'confirmed');
  face.run(OWNERS_UNANSWERED, FACE_MODEL, 'owner', 'suggested', 'pending');

  vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => immich(String(url), init));
  access = await import('#lib/server/asset-access.ts');
  albumAccess = await import('#lib/server/album-asset-access.ts');
  proxy = await import('../src/routes/api/immich/[...path]/+server');
  media = await import('../src/routes/api/external/media/[id]/+server');
  mint = await import('../src/routes/api/download/+server');
  redeem = await import('../src/routes/api/download/[token]/+server');
}, 120_000);

let cleanup: () => void = () => undefined;

afterAll(() => {
  vi.unstubAllGlobals();
  cleanup();
});

beforeEach(() => {
  state.user = MEMBER;
  immichDown = false;
  asked = [];
  access.clearAssetAccessCache();
  albumAccess.clearAlbumMembershipCache();
  db.prepare('DELETE FROM photo_access_permissions').run();
});

describe('a photo of an unlisted album', () => {
  /** The proxy's thumbnail of `photo`, with `query` (the share link) as the page appends it. */
  const thumbnail = (photo: string, query = '') => {
    const path = `assets/${photo}/thumbnail`;
    return statusOf(
      proxy.GET as unknown as Handler,
      eventFor(`/api/immich/${path}${query}`, { path })
    );
  };

  it('is not read through a bare photo id, by a member or by nobody', async () => {
    for (const viewer of [MEMBER, null]) {
      state.user = viewer;
      access.clearAssetAccessCache();
      for (const photo of [IN_SHARED, IN_SHARED_AND_PRIVATE]) {
        expect([photo, await thumbnail(photo)]).toEqual([photo, viewer ? 403 : 401]);
      }
    }
  });

  it('is read through the share link of the album that holds it, by a member or by nobody', async () => {
    const link = `?size=thumbnail&album=${SHARED_ALBUM}&k=${sharedToken}`;
    for (const viewer of [MEMBER, null]) {
      state.user = viewer;
      access.clearAssetAccessCache();
      for (const photo of [IN_SHARED, IN_SHARED_AND_PRIVATE]) {
        expect([photo, await thumbnail(photo, link)]).toEqual([photo, 200]);
      }
    }
  });

  it('is not read through a link that is wrong, or that names an album that does not hold the photo', async () => {
    for (const viewer of [MEMBER, null]) {
      state.user = viewer;
      access.clearAssetAccessCache();
      const refused = 403;
      expect(await thumbnail(IN_SHARED, `?album=${SHARED_ALBUM}&k=wrong`)).toBe(refused);
      expect(await thumbnail(IN_SHARED, `?album=${SHARED_ALBUM}`)).toBe(refused);
      // The link of the shared album does not open a photo that is only in the private album.
      expect(await thumbnail(IN_PRIVATE, `?album=${SHARED_ALBUM}&k=${sharedToken}`)).toBe(refused);
    }
  });

  it('is read through the bare id of an album made before tokens, and only when the link names THAT album', async () => {
    for (const viewer of [MEMBER, null]) {
      state.user = viewer;
      access.clearAssetAccessCache();
      expect(await thumbnail(IN_LEGACY, `?album=${LEGACY_ALBUM}`)).toBe(200);
      expect(await thumbnail(IN_LEGACY)).toBe(viewer ? 403 : 401);
      // The valid link of ANOTHER album names an album that does not hold this photo.
      expect(await thumbnail(IN_LEGACY, `?album=${SHARED_ALBUM}&k=${sharedToken}`)).toBe(403);
    }
  });

  it('is read through its bare id by a member the album was granted to, without any link', async () => {
    db.prepare(
      "INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'user', 'member')"
    ).run(SHARED_ALBUM);
    try {
      expect(await thumbnail(IN_SHARED)).toBe(200);
    } finally {
      db.prepare('DELETE FROM album_permissions WHERE album_id = ?').run(SHARED_ALBUM);
    }
  });
});

describe('a photo MiGallery removes from an album', () => {
  it('stops being served through that album on the next request, not a minute later', async () => {
    expect(await statuses(IN_OPEN)).toEqual(all(200));
    // Immich now says the photo is in no album; the cache still says otherwise ...
    albumsOf[IN_OPEN] = [];
    expect(await statuses(IN_OPEN)).toEqual(all(200));
    // ... until MiGallery itself removes the photo from the album.
    const { removeAlbumAssets } = await import('#lib/server/immich-album-assets.ts');
    try {
      await removeAlbumAssets(fetch, OPEN_ALBUM, [IN_OPEN]);
      expect(await statuses(IN_OPEN)).toEqual(all(403));
    } finally {
      albumsOf[IN_OPEN] = [OPEN_ALBUM];
    }
  });
});

describe('a photo read by its id, by a member', () => {
  it('is served when a face of it is theirs, without asking Immich where it is', async () => {
    expect(await statuses(MINE)).toEqual(all(200));
    expect(asked.filter((a) => a.url.includes('assetId='))).toEqual([]);
  });

  it('is served when a face of it waits for their answer', async () => {
    expect(await statuses(ASKED_OF_ME)).toEqual(all(200));
  });

  it('is refused when the face waits for the answer of someone else', async () => {
    expect(await statuses(ASKED_OF_OTHER)).toEqual(all(403));
  });

  it('is refused once they answered that the face is not theirs', async () => {
    expect(await statuses(NOT_ME)).toEqual(all(403));
  });

  it('is served when it is a photo of a member who authorised them, and refused the moment the authorisation goes', async () => {
    expect(await statuses(OWNERS)).toEqual(all(403));
    db.prepare(
      "INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES ('owner', 'member')"
    ).run();
    expect(await statuses(OWNERS)).toEqual(all(200));
    db.prepare('DELETE FROM photo_access_permissions').run();
    expect(await statuses(OWNERS)).toEqual(all(403));
  });

  it('is refused when the member who authorised them has not said the face is theirs', async () => {
    db.prepare(
      "INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES ('owner', 'member')"
    ).run();
    expect(await statuses(OWNERS_UNANSWERED)).toEqual(all(403));
  });

  it('is served when it is in an album they may open', async () => {
    expect(await statuses(IN_OPEN)).toEqual(all(200));
  });

  it.each([
    ['in an album they may not open', IN_PRIVATE],
    ['in an album that is not one of the gallery', IN_FOREIGN],
    ['in no album', NOWHERE],
  ])('is refused when it is %s', async (_what, photo) => {
    expect(await statuses(photo)).toEqual(all(403));
  });

  it('is answered 503, neither served nor refused, when Immich does not say where it is', async () => {
    immichDown = true;
    expect(await statuses(IN_OPEN)).toEqual(all(503));
    // Nothing was learned, so nothing was kept: the next request asks again and is served.
    immichDown = false;
    expect(await statuses(IN_OPEN)).toEqual(all(200));
  });

  it('asks Immich once per photo within the window', async () => {
    await statuses(IN_PRIVATE);
    expect(asked.filter((a) => a.url.includes('assetId=')).length).toBe(1);
  });
});

describe('a grid of refused photos', () => {
  it('writes one line for the viewer, with its count and the first photos', async () => {
    const lines = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (let n = 0; n < 40; n++) {
        const path = `assets/${id(500 + n)}/thumbnail`;
        const event = eventFor(`/api/immich/${path}`, { path });
        expect(await statusOf(proxy.GET as unknown as Handler, event)).toBe(403);
      }
      const refused = () =>
        lines.mock.calls.filter((call) => String(call[0]).includes('photo reads refused'));
      // Nothing is written per tile; the window's one line comes when it closes.
      expect(refused()).toEqual([]);
      access.flushAssetRefusals();
      expect(refused().length).toBe(1);
      expect(refused()[0][1]).toEqual({
        viewer: MEMBER.id_user,
        count: 40,
        firstAssetIds: [0, 1, 2, 3, 4].map((n) => id(500 + n)),
      });
    } finally {
      lines.mockRestore();
    }
  });
});

describe('a photo read by its id, by a member who sees all', () => {
  it('is served for a photo of an album their association owns, and for a photo in no album', async () => {
    state.user = STAFF;
    expect(await statuses(IN_PRIVATE)).toEqual(all(200));
    expect(await statuses(NOWHERE)).toEqual(all(200));
  });

  const lookups = () => asked.filter((a) => a.url.includes('/api/albums?assetId=')).length;

  it('needs no Immich call when their associations own every album (the short-circuit)', async () => {
    state.user = STAFF;
    immichDown = true;
    try {
      expect(await statuses(IN_PRIVATE)).toEqual(all(200));
      expect(await statuses(NOWHERE)).toEqual(all(200));
      expect(lookups()).toBe(0);
    } finally {
      immichDown = false;
    }
  });

  it('is scoped again as soon as another association owns one album', async () => {
    const second = id(61);
    const inSecond = id(62);
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'second', 'private', 1)"
    ).run(second);
    db.prepare(
      "INSERT INTO associations (id, name, created_at) VALUES ('miprod', 'miprod', 1) ON CONFLICT DO NOTHING"
    ).run();
    db.prepare(
      "INSERT INTO album_owners (album_id, association_id, created_at) VALUES (?, 'miprod', 1)"
    ).run(second);
    albumsOf[inSecond] = [second];
    try {
      state.user = STAFF;
      // the short-circuit no longer applies: Immich is asked, and the photo of the other
      // association's album is refused
      expect(await statuses(inSecond)).toEqual(all(403));
      expect(lookups()).toBeGreaterThan(0);
      // a photo of an album their own association owns is still served
      expect(await statuses(IN_PRIVATE)).toEqual(all(200));
    } finally {
      delete albumsOf[inSecond];
      db.prepare('DELETE FROM album_owners WHERE album_id = ?').run(second);
      db.prepare('DELETE FROM albums WHERE id = ?').run(second);
    }
  });

  it('is refused for a photo held only by albums ANOTHER association owns (scoped, S5)', async () => {
    addMember(db, 'elsewhere', {}, 'miprod');
    state.user = { id_user: 'elsewhere', role: 'user' };
    expect(await statuses(IN_PRIVATE)).toEqual(all(403));
  });

  it('is refused for a member without can_see_all, whatever they hold elsewhere', async () => {
    addMember(db, 'nosee', { can_see_all: 0 });
    state.user = { id_user: 'nosee', role: 'user' };
    expect(await statuses(IN_PRIVATE)).toEqual(all(403));
  });
});

describe('a photo in no album, read by a member who sees all (S6c)', () => {
  const lookups = () => asked.filter((a) => a.url.includes('/api/albums?assetId=')).length;
  const OWN_PHOTO = id(70);
  const SECOND = id(71);

  /** A second association owning one album, and a MiProd member who sees all there. */
  function withSecondAssociation(): () => void {
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'second', 'private', 1)"
    ).run(SECOND);
    ownAlbum(db, SECOND, 'miprod');
    addMember(db, 'prod-member', {}, 'miprod');
    return () => {
      db.prepare('DELETE FROM asset_owners').run();
      db.prepare('DELETE FROM album_owners WHERE album_id = ?').run(SECOND);
      db.prepare('DELETE FROM albums WHERE id = ?').run(SECOND);
    };
  }

  it('keeps every answer and asks Immich nothing while the file has one association (the gate)', async () => {
    // Uploads recorded for MiTV only, the shape of production once the feature has run a while.
    db.prepare("INSERT INTO asset_owners VALUES (?, 'mitv', 1)").run(OWN_PHOTO);
    try {
      state.user = STAFF;
      immichDown = true;
      expect(await statuses(OWN_PHOTO)).toEqual(all(200));
      expect(await statuses(NOWHERE)).toEqual(all(200));
      expect(lookups()).toBe(0);
    } finally {
      immichDown = false;
      db.prepare('DELETE FROM asset_owners').run();
    }
  });

  it('refuses a MiProd member a MiTV photo (no row), and lets a MiTV member in', async () => {
    const undo = withSecondAssociation();
    try {
      state.user = { id_user: 'prod-member', role: 'user' };
      expect(await statuses(NOWHERE)).toEqual(all(403));
      state.user = STAFF;
      expect(await statuses(NOWHERE)).toEqual(all(200));
    } finally {
      undo();
    }
  });

  it('refuses a MiTV member a MiProd photo, and lets the MiProd member in', async () => {
    const undo = withSecondAssociation();
    db.prepare("INSERT INTO asset_owners VALUES (?, 'miprod', 1)").run(OWN_PHOTO);
    try {
      state.user = STAFF;
      expect(await statuses(OWN_PHOTO)).toEqual(all(403));
      state.user = { id_user: 'prod-member', role: 'user' };
      expect(await statuses(OWN_PHOTO)).toEqual(all(200));
    } finally {
      undo();
    }
  });

  it('answers 503, not served, when Immich does not name the albums and the short-circuit does not apply', async () => {
    const undo = withSecondAssociation();
    try {
      state.user = STAFF;
      immichDown = true;
      expect(await statuses(NOWHERE)).toEqual(all(503));
    } finally {
      immichDown = false;
      undo();
    }
  });

  it('leaves the platform admin, the uploader face rule and keys as they were', async () => {
    const undo = withSecondAssociation();
    db.prepare("INSERT INTO asset_owners VALUES (?, 'miprod', 1)").run(MINE);
    try {
      state.user = { id_user: 'root', role: 'admin' };
      expect(await statuses(OWN_PHOTO)).toEqual(all(200));
      // A face of the photo that is theirs still opens it, whoever owns it.
      state.user = MEMBER;
      expect(await statuses(MINE)).toEqual(all(200));
    } finally {
      undo();
    }
  });
});

describe('a download', () => {
  it('is refused when one of its photos is not readable, and mints nothing', async () => {
    await expect(mintFor({ assetIds: [MINE, IN_PRIVATE] })).rejects.toMatchObject({ status: 403 });
  });

  it.each([
    ['an id that is not an Immich id', { assetIds: [MINE, '../albums'] }],
    ['no photo', { assetIds: [] }],
    ['more photos than one archive holds', { assetIds: Array.from({ length: 201 }, () => MINE) }],
    ['an album id that is not an Immich id', { assetIds: [MINE], albumId: 'x' }],
  ])('is answered 400 for %s', async (_what, body) => {
    await expect(mintFor(body)).rejects.toMatchObject({ status: 400 });
  });

  it('carries exactly the photos judged when it was asked, whatever the redemption says', async () => {
    const { token } = (await (await mintFor({ assetIds: [MINE, ASKED_OF_ME] })).json()) as {
      token: string;
    };
    asked = [];
    const event = eventFor(`/api/download/${token}?assetIds=${IN_PRIVATE}`, { token });
    expect(await statusOf(redeem.GET as unknown as Handler, event)).toBe(200);
    const archive = asked.find((a) => a.url.endsWith('/api/download/archive'));
    expect(JSON.parse(archive?.body ?? '{}')).toEqual({ assetIds: [MINE, ASKED_OF_ME] });
    // One use: the same token opens nothing a second time.
    expect(await statusOf(redeem.GET as unknown as Handler, event)).toBe(404);
  });

  it('is redeemed by the member who asked for it, and by nobody else', async () => {
    const { token } = (await (await mintFor({ assetIds: [MINE] })).json()) as { token: string };
    const event = () => eventFor(`/api/download/${token}`, { token });
    state.user = { id_user: 'other', role: 'user' };
    expect(await statusOf(redeem.GET as unknown as Handler, event())).toBe(403);
    state.user = null;
    expect(await statusOf(redeem.GET as unknown as Handler, event())).toBe(401);
    // Refused redemptions did not spend it: its owner still downloads.
    state.user = MEMBER;
    expect(await statusOf(redeem.GET as unknown as Handler, event())).toBe(200);
  });

  it('reads the photos as those of the album it names', async () => {
    // Immich lists the album's photos; a photo of another album is not one of them.
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) =>
      String(url).endsWith(`/api/albums/${OPEN_ALBUM}`)
        ? Response.json({ id: OPEN_ALBUM, assets: [{ id: IN_OPEN }] })
        : immich(String(url), init)
    );
    try {
      expect((await mintFor({ assetIds: [IN_OPEN], albumId: OPEN_ALBUM })).status).toBe(200);
      await expect(mintFor({ assetIds: [IN_PRIVATE], albumId: OPEN_ALBUM })).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        mintFor({ assetIds: [IN_PRIVATE], albumId: PRIVATE_ALBUM })
      ).rejects.toMatchObject({ status: 403 });
    } finally {
      vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => immich(String(url), init));
    }
  });
});
