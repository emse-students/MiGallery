/**
 * S6c: an upload records which association the photo belongs to, for the day it sits in no album.
 * The proxy's simple upload is driven as a function against a fake Immich (a real local HTTP
 * server, because the upload speaks `http.request`). The one rule under test: the uploader's
 * association is captured AT UPLOAD TIME, BEFORE the client is answered; no row means MiTV.
 * Authentication is the REAL one: real sessions (impersonation included) and real API keys through
 * `requireScope`; only the Immich address is faked.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser, ownAlbum } from './membership-helpers';
import { CHUNK_MANIFEST_HEADER, chunkManifestSha256, sha256Hex } from '#lib/chunk-manifest.ts';

// Warnings and errors are asserted: the logger reads its level when it loads.
vi.hoisted(() => {
  process.env.LOG_LEVEL = 'debug';
});
const state = vi.hoisted(() => ({ baseUrl: '' }));

vi.mock('#lib/server/env.ts', () => ({
  env: {
    get IMMICH_BASE_URL() {
      return state.baseUrl;
    },
    IMMICH_API_KEY: 'k',
  },
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ALBUM_PROD = id(900);
const ALBUM_TV = id(901);

let server: Server;
let dbDir: string;
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let proxy: typeof import('../src/routes/api/immich/[...path]/+server');
let owners: typeof import('#lib/server/asset-owners.ts');
let sessions: typeof import('#lib/db/sessions.ts');
let apiKeys: typeof import('#lib/db/api-keys.ts');
/** What the fake Immich answers to the next upload. */
let next: { id?: string; status: string; http?: number } = { id: id(1), status: 'created' };

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.statusCode = next.http ?? 200;
      res.setHeader('content-type', 'application/json');
      // The five headers the proxy forwards, and one it must not.
      res.setHeader('etag', 'W/"abc"');
      res.setHeader('cache-control', 'no-store');
      res.setHeader('expires', 'Thu, 01 Jan 1970 00:00:00 GMT');
      res.setHeader('x-immich-cid', 'cid-1');
      res.setHeader('x-internal-secret', 'must-not-leak');
      res.end(JSON.stringify({ id: next.id, status: next.status }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-asset-owner-upload-'));
  process.env.DATABASE_PATH = join(dbDir, 'migallery.db');
  db = (await import('#lib/db/database.ts')).getDatabase();
  owners = await import('#lib/server/asset-owners.ts');
  sessions = await import('#lib/db/sessions.ts');
  apiKeys = await import('#lib/db/api-keys.ts');
  proxy = await import('../src/routes/api/immich/[...path]/+server');
  for (const [albumId, name] of [
    [ALBUM_PROD, 'prod'],
    [ALBUM_TV, 'tv'],
  ]) {
    db.prepare("INSERT INTO albums (id, name, visibility) VALUES (?, ?, 'private')").run(
      albumId,
      name
    );
  }
  ownAlbum(db, ALBUM_TV, 'mitv');
  ownAlbum(db, ALBUM_PROD, 'miprod');
  addUser(db, 'admin1', 'admin');
  addMember(db, 'tv-only', {}, 'mitv');
  addMember(db, 'prod-only', {}, 'miprod');
  // Both, MiTV the older membership.
  addMember(db, 'both', {}, 'mitv');
  addMember(db, 'both', {}, 'miprod');
  db.prepare(
    "UPDATE association_members SET created_at = 5 WHERE id_user = 'both' AND association_id = 'miprod'"
  ).run();
  db.prepare(
    "UPDATE association_members SET created_at = 1 WHERE id_user = 'both' AND association_id = 'mitv'"
  ).run();
  // Member of MiProd without the upload right there, and of MiTV with it.
  addMember(db, 'noupload', { can_upload: 0 }, 'miprod');
  addMember(db, 'noupload', {}, 'mitv');
  db.prepare(
    "UPDATE association_members SET created_at = 1 WHERE id_user = 'noupload' AND association_id = 'miprod'"
  ).run();
  db.prepare(
    "UPDATE association_members SET created_at = 2 WHERE id_user = 'noupload' AND association_id = 'mitv'"
  ).run();
}, 120_000);

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  removeTempDir(dbDir);
});

beforeEach(() => {
  db.prepare('DELETE FROM asset_owners').run();
  next = { id: id(1), status: 'created' };
});

/** How a request authenticates: a session cookie, an API key, or both riding together. */
interface Credentials {
  session?: string;
  key?: string;
}

/** Uploads one small file with `who`, naming `album` as the page does, and returns the answer. */
async function upload(who: Credentials, album?: string): Promise<Response> {
  const form = new FormData();
  form.append('assetData', new Blob(['x'], { type: 'image/jpeg' }), 'a.jpg');
  const url = new URL('http://gallery.test/api/immich/assets');
  const headers: Record<string, string> = {};
  if (album) headers['x-album-id'] = album;
  if (who.key) headers['x-api-key'] = who.key;
  const request = new Request(url, { method: 'POST', headers, body: form });
  return proxy.POST({
    request,
    url,
    params: { path: 'assets' },
    fetch,
    locals: {},
    cookies: { get: (name: string) => (name === 'migallery_session' ? who.session : undefined) },
    getClientAddress: () => '127.0.0.1',
  } as never);
}

/** A live session of an existing account. */
const sessionOf = (idUser: string): Credentials => ({
  session: sessions.createSession(idUser).token,
});

const ownerOf = (asset: string) =>
  (
    db.prepare('SELECT association_id AS a FROM asset_owners WHERE asset_id = ?').get(asset) as
      | { a: string }
      | undefined
  )?.a ?? null;

/** The upload answer's status and the owner row, read the moment the answer is back. */
async function uploaded(who: Credentials, album?: string): Promise<string | null> {
  const res = await upload(who, album);
  expect(res.status).toBe(200);
  await res.text();
  return ownerOf(next.id!);
}

describe('an upload records the uploader association, before it is answered', () => {
  it('records the association of a member of one, already there when the answer is back', async () => {
    expect(await uploaded(sessionOf('prod-only'))).toBe('miprod');
  });

  it('records MiTV for the platform admin and for an account that is in no association', async () => {
    expect(await uploaded(sessionOf('admin1'))).toBe('mitv');
    db.prepare('DELETE FROM asset_owners').run();
    addUser(db, 'nobody-in-any-association');
    expect(await uploaded(sessionOf('nobody-in-any-association'))).toBe('mitv');
  });

  it('records MiTV for a real API key, even with a MiProd member session cookie riding along', async () => {
    const { rawKey } = apiKeys.createApiKey('upload-test', ['write']);
    expect(await uploaded({ key: rawKey })).toBe('mitv');
    db.prepare('DELETE FROM asset_owners').run();
    expect(await uploaded({ key: rawKey, session: sessionOf('prod-only').session })).toBe('mitv');
  });

  it('credits the real admin, not the member, while an admin impersonates a MiProd member', async () => {
    const admin = sessionOf('admin1');
    sessions.setSessionImpersonation(admin.session!, 'prod-only');
    expect(await uploaded(admin)).toBe('mitv');
    // control: the same member on their own session is credited MiProd
    db.prepare('DELETE FROM asset_owners').run();
    expect(await uploaded(sessionOf('prod-only'))).toBe('miprod');
  });

  it('takes the first association by membership order when no album is named', async () => {
    expect(await uploaded(sessionOf('both'))).toBe('mitv');
  });

  it('takes the association owning the album it uploads into, when the uploader may upload there', async () => {
    expect(await uploaded(sessionOf('both'), ALBUM_PROD)).toBe('miprod');
  });

  it('ignores a named album that gives the uploader no upload right, and an id that is no album', async () => {
    // noupload holds can_upload=0 in miprod: the album names miprod, the right is missing there
    expect(await uploaded(sessionOf('noupload'), ALBUM_PROD)).toBe('mitv');
    db.prepare('DELETE FROM asset_owners').run();
    expect(await uploaded(sessionOf('prod-only'), 'not-an-immich-id')).toBe('miprod');
  });

  it('never gives a member an association by naming an album of one they are not in', async () => {
    expect(await uploaded(sessionOf('tv-only'), ALBUM_PROD)).toBe('mitv');
  });

  it('records nothing for a duplicate, and never overwrites an owner already recorded', async () => {
    // Control first: the SAME request as a fresh upload does write a row for this asset ...
    next = { id: id(2), status: 'created' };
    expect(await uploaded(sessionOf('prod-only'))).toBe('miprod');
    db.prepare('DELETE FROM asset_owners').run();
    // ... so its absence for a duplicate is the branch, not a request that could not write.
    next = { id: id(2), status: 'duplicate' };
    const res = await upload(sessionOf('prod-only'));
    expect(res.status).toBe(200);
    await res.text();
    // The deterministic signal: the import row of THIS answer is written in-band, flagged duplicate.
    const imported = db
      .prepare(
        "SELECT details FROM logs WHERE event_type = 'import' AND target_id = ? ORDER BY id DESC"
      )
      .get(id(2)) as { details: string };
    expect(JSON.parse(imported.details).duplicate).toBe(true);
    expect(ownerOf(id(2))).toBeNull();
    // An owner already recorded is never replaced by a later upload of the same asset.
    owners.recordAssetOwner(id(2), 'mitv');
    next = { id: id(2), status: 'created' };
    expect(await uploaded(sessionOf('prod-only'))).toBe('mitv');
  });

  it('still answers the upload, and logs at error, when Immich answers 200 with no asset id', async () => {
    next = { status: 'created' };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = await upload(sessionOf('prod-only'));
      expect(res.status).toBe(200);
      await res.text();
      expect(errors.mock.calls.flat().join(' ')).toMatch(/names no asset/);
    } finally {
      errors.mockRestore();
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM asset_owners').get()).toEqual({ n: 0 });
  });
});

describe('the rule "no row = MiTV"', () => {
  it('reads an unrecorded photo as MiTV and a recorded one as its association', () => {
    expect(owners.unfiledOwnerOf(id(77))).toBe('mitv');
    owners.recordAssetOwner(id(77), 'miprod');
    expect(owners.unfiledOwnerOf(id(77).toUpperCase())).toBe('miprod');
  });
});

describe('the read-only aggregates report the table with counts only', () => {
  it('says "absent" on a file from before S6c, and counts rows once the table exists', async () => {
    const { computeAggregates } = await import('../scripts/access-aggregates.ts');
    const { Database } = await import('bun:sqlite');
    const bare = new Database(':memory:');
    bare.exec(
      'CREATE TABLE albums (id TEXT, visibility TEXT); CREATE TABLE users (id_user TEXT, role TEXT, formation TEXT, promo INT); CREATE TABLE album_permissions (album_id TEXT, kind TEXT, value TEXT); CREATE TABLE album_owners (album_id TEXT, association_id TEXT); CREATE TABLE association_members (association_id TEXT, id_user TEXT, can_upload INT, can_manage_albums INT, can_publish_outside INT, can_moderate INT, can_manage_members INT, can_see_all INT);'
    );
    expect(computeAggregates(bare).assetOwners).toEqual({
      present: false,
      rows: 0,
      outsideMitv: 0,
    });
    const before = computeAggregates(db);
    db.prepare('DELETE FROM asset_owners').run();
    owners.recordAssetOwner(id(80), 'mitv');
    owners.recordAssetOwner(id(81), 'miprod');
    const after = computeAggregates(db);
    expect(after.assetOwners).toEqual({ present: true, rows: 2, outsideMitv: 1 });
    // the access pairs of albums do not read the table: no access answer moves with it
    expect(after.byMembership).toEqual(before.byMembership);
    expect(JSON.stringify(after.assetOwners)).not.toMatch(/0000/);
  });
});

describe('the fast path over every photo', () => {
  const tvOnly = { id_user: 'tv-only', role: 'user' };

  it('is kept only while the albums and every owner row are covered', () => {
    db.prepare('DELETE FROM asset_owners').run();
    for (let n = 0; n < 50; n++) owners.recordAssetOwner(id(1000 + n), 'mitv');
    expect(owners.holdsRightOverEveryPhoto(tvOnly, 'see_all')).toBe(false); // MiProd album exists
  });

  it('never scans asset_owners: the very statement that runs is planned on index seeks', () => {
    const plan = (
      db
        .prepare(`EXPLAIN QUERY PLAN ${owners.uncoveredOwnerSql('see_all')}`)
        .all('mitv', 'tv-only') as Array<{ detail: string }>
    )
      .map((r) => r.detail)
      .join('\n');
    expect(plan).toMatch(/idx_asset_owners_association/);
    expect(plan).not.toMatch(/SCAN asset_owners/);
    // the skip step is a RANGE seek past the previous owner, not a filtered walk of the index
    expect(plan).toMatch(/idx_asset_owners_association \(association_id>\?\)/);
  });

  it('sees an owner that sorts AFTER mitv: lost when the right is missing only there', () => {
    db.prepare('DELETE FROM albums WHERE id = ?').run(ALBUM_PROD);
    db.prepare('DELETE FROM asset_owners').run();
    addMember(db, 'z-lack', {}, 'mitv');
    addMember(db, 'z-lack', { can_see_all: 0 }, 'zz');
    addMember(db, 'z-both', {}, 'mitv');
    addMember(db, 'z-both', {}, 'zz');
    owners.recordAssetOwner(id(3000), 'mitv');
    owners.recordAssetOwner(id(3001), 'zz');
    owners.clearFastPathReports();
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(owners.holdsRightOverEveryPhoto({ id_user: 'z-lack', role: 'user' }, 'see_all')).toBe(
        false
      );
      expect(owners.holdsRightOverEveryPhoto({ id_user: 'z-both', role: 'user' }, 'see_all')).toBe(
        true
      );
    } finally {
      warns.mockRestore();
      db.prepare('DELETE FROM asset_owners').run();
      db.prepare("INSERT INTO albums (id, name, visibility) VALUES (?, 'prod', 'private')").run(
        ALBUM_PROD
      );
      ownAlbum(db, ALBUM_PROD, 'miprod');
    }
  });

  it('reports albums without an owner once, whenever one first appears in the process', () => {
    owners.clearFastPathReports();
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const said = () =>
      warns.mock.calls.filter((c) => JSON.stringify(c).includes('without an owning')).length;
    const orphan = id(3100);
    try {
      // fast path lost for a legitimate reason (the MiProd album), nothing ownerless: no warning
      expect(owners.holdsRightOverEveryPhoto(tvOnly, 'see_all')).toBe(false);
      expect(said()).toBe(0);
      // an album later loses its owner in the SAME process: still reported, and once
      db.prepare("INSERT INTO albums (id, name, visibility) VALUES (?, 'orphan', 'private')").run(
        orphan
      );
      for (let n = 0; n < 3; n++) owners.holdsRightOverEveryPhoto(tvOnly, 'see_all');
      expect(said()).toBe(1);
    } finally {
      warns.mockRestore();
      db.prepare('DELETE FROM albums WHERE id = ?').run(orphan);
    }
  });

  it('is lost, with ONE warning per cause per process, when a row names an association that is gone', () => {
    // A MiTV-only world: drop the MiProd album so the albums alone would cover the member.
    db.prepare('DELETE FROM albums WHERE id = ?').run(ALBUM_PROD);
    owners.clearFastPathReports();
    db.prepare('DELETE FROM asset_owners').run();
    expect(owners.holdsRightOverEveryPhoto(tvOnly, 'see_all')).toBe(true);
    owners.recordAssetOwner(id(2000), 'ghost-association');
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (let n = 0; n < 5; n++) {
        expect(owners.holdsRightOverEveryPhoto(tvOnly, 'see_all')).toBe(false);
      }
      const said = warns.mock.calls.filter((c) => String(c.flat().join(' ')).includes('fast path'));
      expect(said).toHaveLength(1);
      expect(JSON.stringify(said[0])).toMatch(/ghost-association/);
      expect(JSON.stringify(said[0])).toMatch(/associationExists/);
    } finally {
      warns.mockRestore();
      db.prepare('DELETE FROM asset_owners').run();
      db.prepare("INSERT INTO albums (id, name, visibility) VALUES (?, 'prod', 'private')").run(
        ALBUM_PROD
      );
      ownAlbum(db, ALBUM_PROD, 'miprod');
    }
  });
});

/** What a client sees of an upload answer: status, the forwarded headers, and the body. */
async function seen(res: Response) {
  const body = await res.text();
  const names = ['content-type', 'etag', 'cache-control', 'expires', 'x-immich-cid'];
  return {
    status: res.status,
    headers: Object.fromEntries(names.map((n) => [n, res.headers.get(n)])),
    leaked: res.headers.get('x-internal-secret'),
    body,
  };
}

/** The same one-chunk upload as the chunked path sends it (the last and only chunk). */
async function uploadChunked(who: Credentials, fileId: string): Promise<Response> {
  const url = new URL('http://gallery.test/api/immich/assets');
  const body = new Uint8Array([1, 2, 3]);
  const manifest = await chunkManifestSha256([await sha256Hex(body)]);
  const request = new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      [CHUNK_MANIFEST_HEADER]: manifest,
      'x-chunk-index': '0',
      'x-chunk-total': '1',
      'x-file-id': fileId,
      'x-original-name': 'big.mov',
    },
    body,
  });
  return proxy.POST({
    request,
    url,
    params: { path: 'assets' },
    fetch,
    locals: {},
    cookies: { get: (name: string) => (name === 'migallery_session' ? who.session : undefined) },
    getClientAddress: () => '127.0.0.1',
  } as never);
}

describe("the answer the client gets is Immich's, unchanged, on both upload paths", () => {
  const answers: Array<[string, { id: string; status: string; http: number }]> = [
    ['created', { id: id(5000), status: 'created', http: 201 }],
    ['duplicate', { id: id(5001), status: 'duplicate', http: 200 }],
  ];
  for (const [kind, answer] of answers) {
    for (const path of ['simple', 'chunked']) {
      it(`relays a ${kind} answer on the ${path} path: status, five headers, JSON body`, async () => {
        next = answer;
        const who = sessionOf('prod-only');
        const res =
          path === 'simple'
            ? await upload(who)
            : await uploadChunked(who, `s6cchunk${kind}${path}${Date.now()}`);
        const got = await seen(res);
        expect(got.status).toBe(answer.http);
        expect(got.headers).toEqual({
          'content-type': 'application/json',
          etag: 'W/"abc"',
          'cache-control': 'no-store',
          expires: 'Thu, 01 Jan 1970 00:00:00 GMT',
          'x-immich-cid': 'cid-1',
        });
        expect(got.leaked).toBeNull();
        expect(JSON.parse(got.body)).toEqual({ id: answer.id, status: answer.status });
        // and the owner follows the same rule on both paths
        expect(ownerOf(answer.id)).toBe(kind === 'created' ? 'miprod' : null);
      });
    }
  }
});
