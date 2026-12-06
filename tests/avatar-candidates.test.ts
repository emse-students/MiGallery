/**
 * The avatar candidates Canari reads (`src/lib/server/avatar-candidates.ts` and its three routes):
 * a member's photos, one photo, and the square cut from it. REAL database, face store, sharp and
 * `requireScope`; only Immich is faked. The point of every test is a PHOTO THE MEMBER MAY NOT USE
 * (rejected, waiting for an answer, someone else's, withdrawn) or a SQUARE THAT LEAVES THEM OUT:
 * neither is listed, served nor cut.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { RequestEvent } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';
import { FACE_MODEL } from '#lib/face-embedding.ts';

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));

const W = 400;
const H = 300;
/** The member's face: 80 x 80 at (40, 30) of a 400 x 300 frame. */
const FACE = { x1: 40, y1: 30, x2: 120, y2: 110 };

let dbDir: string;
let database: typeof import('#lib/db/database.ts');
let faceDatabase: typeof import('#lib/db/face-database.ts');
let keys: typeof import('#lib/db/api-keys.ts');
let mod: typeof import('#lib/server/avatar-candidates.ts');
let listRoute: typeof import('../src/routes/api/users/[id]/avatar-candidates/+server');
let imageRoute: typeof import('../src/routes/api/users/[id]/avatar-candidates/[asset]/image/+server');
let cropRoute: typeof import('../src/routes/api/users/[id]/avatar-crop/+server');
let source: Buffer;
let immichCalls = 0;

const fetchFn = (async (url: string) => {
  immichCalls++;
  if (String(url).includes('/thumbnail?size=')) {
    return new Response(new Uint8Array(source), { headers: { 'content-type': 'image/png' } });
  }
  return new Response('?', { status: 599 });
}) as unknown as typeof fetch;

function event(
  user: string,
  path: string,
  params: Record<string, string>,
  headers: Record<string, string>
) {
  const url = new URL(`http://gallery.test${path}`);
  return {
    request: new Request(url, { headers }),
    url,
    params: { id: user, ...params },
    locals: {},
    cookies: { get: () => undefined },
    fetch: fetchFn,
    getClientAddress: () => '203.0.113.1',
  } as unknown as RequestEvent;
}

async function call(fn: unknown, e: RequestEvent): Promise<Response | { status: number }> {
  try {
    return (await (fn as (e: RequestEvent) => Promise<Response>)(e)) as Response;
  } catch (thrown) {
    return { status: (thrown as { status?: number }).status ?? 500 };
  }
}

let rawKey = '';
const key = () => ({ 'x-api-key': rawKey });
const crop = (asset: string, x: number, y: number, s: number, headers = key()) =>
  call(
    cropRoute.GET,
    event('m1', `/api/users/m1/avatar-crop?asset=${asset}&x=${x}&y=${y}&s=${s}`, {}, headers)
  );

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-avatar-cand-'));
  process.env.DATABASE_PATH = join(dbDir, 'migallery.db');
  database = await import('#lib/db/database.ts');
  faceDatabase = await import('#lib/db/face-database.ts');
  keys = await import('#lib/db/api-keys.ts');
  mod = await import('#lib/server/avatar-candidates.ts');
  listRoute = await import('../src/routes/api/users/[id]/avatar-candidates/+server');
  imageRoute = await import('../src/routes/api/users/[id]/avatar-candidates/[asset]/image/+server');
  cropRoute = await import('../src/routes/api/users/[id]/avatar-crop/+server');
  source = await sharp({ create: { width: W, height: H, channels: 3, background: '#d11' } })
    .png()
    .toBuffer();
  rawKey = keys.createApiKey('canari', ['read']).rawKey;
  const scoped = keys.createApiKey('previews', ['read'], { albumScope: 'preview' });
  scopedKey = scoped.rawKey;
});
let scopedKey = '';

afterAll(() => {
  faceDatabase.resetFaceDatabase();
  database.resetDatabase();
  removeTempDir(dbDir);
});

beforeEach(() => {
  immichCalls = 0;
  const db = database.getDatabase();
  db.exec('DELETE FROM face_matches; DELETE FROM users;');
  const fdb = faceDatabase.getFaceDatabase();
  fdb.exec('DELETE FROM face_embeddings;');
  const user = db.prepare("INSERT INTO users (id_user, name, role) VALUES (?, ?, 'user')");
  user.run('m1', 'M');
  user.run('m2', 'N');
  const match = db.prepare(
    `INSERT INTO face_matches (asset_id, face_index, model, user_id, distance, band, state, created_at)
     VALUES (?, 0, ?, ?, 0.3, ?, ?, 1)`
  );
  match.run('ok-auto', FACE_MODEL, 'm1', 'auto', 'pending');
  match.run('ok-confirmed', FACE_MODEL, 'm1', 'suggested', 'confirmed');
  match.run('rejected', FACE_MODEL, 'm1', 'auto', 'rejected');
  match.run('waiting', FACE_MODEL, 'm1', 'suggested', 'pending');
  match.run('theirs', FACE_MODEL, 'm2', 'auto', 'pending');
  const emb = fdb.prepare(
    `INSERT INTO face_embeddings (asset_id, face_index, model, x1, y1, x2, y2, img_w, img_h, sealed, created_at)
     VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, x'00', 1)`
  );
  for (const a of ['ok-auto', 'ok-confirmed', 'rejected', 'waiting', 'theirs']) {
    emb.run(a, FACE_MODEL, FACE.x1, FACE.y1, FACE.x2, FACE.y2, W, H);
  }
});

describe('which photos are offered', () => {
  it('lists only visible matches of that member, confirmed first, with the face as fractions', () => {
    const list = mod.listCandidates(database.getDatabase(), faceDatabase.getFaceDatabase(), 'm1');
    expect(list.map((c) => c.asset_id)).toEqual(['ok-confirmed', 'ok-auto']);
    expect(list[0].face).toEqual({ x: 0.1, y: 0.1, w: 0.2, h: 80 / 300 });
  });

  it('lists nothing for a member with no match (faces off, withdrawn)', () => {
    expect(
      mod.listCandidates(database.getDatabase(), faceDatabase.getFaceDatabase(), 'm3')
    ).toEqual([]);
  });
});

describe('the photo and the cut are served only for a photo the member may use', () => {
  it.each(['rejected', 'waiting', 'theirs', 'unknown'])(
    '%s is a 404, with no Immich call',
    async (a) => {
      const img = await call(
        imageRoute.GET,
        event('m1', `/api/users/m1/avatar-candidates/${a}/image?size=preview`, { asset: a }, key())
      );
      expect(img.status).toBe(404);
      expect((await crop(a, 0, 0, 1000)).status).toBe(404);
      expect(immichCalls).toBe(0);
    }
  );

  it('serves a candidate with no-store', async () => {
    const res = (await call(
      imageRoute.GET,
      event('m1', '/api/users/m1/avatar-candidates/ok-auto/image', { asset: 'ok-auto' }, key())
    )) as Response;
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('cuts a 320 px WebP square holding the face, with an ETag', async () => {
    // s = 1000 is the whole shorter side (300 px): left 0, top 0 holds the face.
    const res = (await crop('ok-auto', 0, 0, 1000)) as Response;
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBe('"ok-auto:0:0:1000"');
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 320, 320]);
  });

  it('refuses a square that leaves the face out (422) or the photo (422)', async () => {
    // 100 px square at the right edge: no face in it.
    expect((await crop('ok-auto', 750, 0, 333)).status).toBe(422);
    // A square starting at 900/1000 of the width and as wide as the photo's short side: outside.
    expect((await crop('ok-auto', 900, 0, 1000)).status).toBe(422);
    expect((await crop('ok-auto', 0, 0, 0)).status).toBe(422);
  });

  it("answers 304 to a matching ETag only while the photo is still the member's", async () => {
    const etag = '"ok-auto:0:0:1000"';
    const withTag = { ...key(), 'if-none-match': etag };
    expect((await crop('ok-auto', 0, 0, 1000, withTag)).status).toBe(304);
    database
      .getDatabase()
      .exec("UPDATE face_matches SET state = 'rejected' WHERE asset_id = 'ok-auto'");
    expect((await crop('ok-auto', 0, 0, 1000, withTag)).status).toBe(404);
  });
});

describe('who may ask', () => {
  const ask = (headers: Record<string, string>, user = 'm1') =>
    call(listRoute.GET, event(user, `/api/users/${user}/avatar-candidates`, {}, headers));

  it('accepts a server key', async () => {
    expect((await ask(key())).status).toBe(200);
  });

  it('refuses a call with no key and no session (401)', async () => {
    expect((await ask({})).status).toBe(401);
  });

  it('refuses an album-scoped key', async () => {
    expect((await ask({ 'x-api-key': scopedKey })).status).toBe(403);
  });
});
