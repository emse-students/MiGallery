/**
 * S6c: an upload records which association the photo belongs to, for the day it sits in no album.
 * The proxy's simple upload is driven as a function against a fake Immich (a real local HTTP
 * server, because the upload speaks `http.request`). The one rule under test: the uploader's
 * association is captured AT UPLOAD TIME; no row means MiTV.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { error } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';
import { addMember, addUser, ownAlbum } from './membership-helpers';

type Who = null | { id_user: string; role: string };
const state = vi.hoisted(() => ({
  user: null as Who,
  baseUrl: '',
}));

vi.mock('#lib/server/env.ts', () => ({
  env: {
    get IMMICH_BASE_URL() {
      return state.baseUrl;
    },
    IMMICH_API_KEY: 'k',
  },
}));
vi.mock('#lib/server/permissions.ts', () => ({
  requireScope: async () => {
    if (!state.user) throw error(401, 'Authentication required');
    return { user: state.user, grantedScope: 'write', viaApiKey: false };
  },
}));
vi.mock('#lib/server/auth.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/auth.ts')>()),
  getRealUser: () => state.user,
}));
vi.mock('#lib/server/logs.ts', () => ({ logEvent: async () => true }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ALBUM_PROD = id(900);
const ALBUM_TV = id(901);

let server: Server;
let dbDir: string;
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let proxy: typeof import('../src/routes/api/immich/[...path]/+server');
let owners: typeof import('#lib/server/asset-owners.ts');
/** What the fake Immich answers to the next upload. */
let next = { id: id(1), status: 'created' };

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(next));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-asset-owner-upload-'));
  process.env.DATABASE_PATH = join(dbDir, 'migallery.db');
  db = (await import('#lib/db/database.ts')).getDatabase();
  owners = await import('#lib/server/asset-owners.ts');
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

/** Uploads one small file as `who`, naming `album` as the page does, and waits for the answer. */
async function upload(who: Who, album?: string): Promise<number> {
  state.user = who;
  const form = new FormData();
  form.append('assetData', new Blob(['x'], { type: 'image/jpeg' }), 'a.jpg');
  const url = new URL('http://gallery.test/api/immich/assets');
  const request = new Request(url, {
    method: 'POST',
    headers: album ? { 'x-album-id': album } : {},
    body: form,
  });
  const res = await proxy.POST({
    request,
    url,
    params: { path: 'assets' },
    fetch,
    locals: {},
    cookies: { get: () => undefined },
    getClientAddress: () => '127.0.0.1',
  } as never);
  await res.text();
  return res.status;
}

const ownerOf = (asset: string) =>
  (
    db.prepare('SELECT association_id AS a FROM asset_owners WHERE asset_id = ?').get(asset) as
      | { a: string }
      | undefined
  )?.a ?? null;

/** The row is written out of band, after the client's answer: wait for it. */
const recorded = (asset: string, expected: string | null) =>
  vi.waitFor(() => expect(ownerOf(asset)).toBe(expected), { timeout: 3000 });

const user = (idUser: string, role = 'user') => ({ id_user: idUser, role });

describe('an upload records the uploader association', () => {
  it('records the association of a member of one', async () => {
    expect(await upload(user('prod-only'))).toBe(200);
    await recorded(id(1), 'miprod');
  });

  it('records MiTV for the platform admin and for a caller that is no member (a key)', async () => {
    expect(await upload(user('admin1', 'admin'))).toBe(200);
    await recorded(id(1), 'mitv');
    db.prepare('DELETE FROM asset_owners').run();
    expect(await upload(user('nobody-in-any-association'))).toBe(200);
    await recorded(id(1), 'mitv');
  });

  it('takes the first association by membership order when no album is named', async () => {
    expect(await upload(user('both'))).toBe(200);
    await recorded(id(1), 'mitv');
  });

  it('takes the association owning the album it uploads into, when the uploader may upload there', async () => {
    expect(await upload(user('both'), ALBUM_PROD)).toBe(200);
    await recorded(id(1), 'miprod');
  });

  it('ignores a named album that gives the uploader no upload right, and an id that is no album', async () => {
    // noupload holds can_upload=0 in miprod: the album names miprod, the right is missing there
    expect(await upload(user('noupload'), ALBUM_PROD)).toBe(200);
    await recorded(id(1), 'mitv');
    db.prepare('DELETE FROM asset_owners').run();
    expect(await upload(user('prod-only'), 'not-an-immich-id')).toBe(200);
    await recorded(id(1), 'miprod');
  });

  it('never gives a member an association by naming an album of one they are not in', async () => {
    expect(await upload(user('tv-only'), ALBUM_PROD)).toBe(200);
    await recorded(id(1), 'mitv');
  });

  it('records nothing for a duplicate, and never overwrites an owner already recorded', async () => {
    next = { id: id(1), status: 'duplicate' };
    expect(await upload(user('prod-only'))).toBe(200);
    // wait out the out-of-band branch, then check nothing was written
    await new Promise((r) => setTimeout(r, 200));
    expect(ownerOf(id(1))).toBeNull();
    owners.recordAssetOwner(id(1), 'mitv');
    next = { id: id(1), status: 'created' };
    expect(await upload(user('prod-only'))).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(ownerOf(id(1))).toBe('mitv');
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
      'CREATE TABLE albums (id TEXT); CREATE TABLE users (id_user TEXT, role TEXT); CREATE TABLE album_owners (album_id TEXT, association_id TEXT); CREATE TABLE association_members (association_id TEXT, id_user TEXT, can_upload INT, can_manage_albums INT, can_publish_outside INT, can_moderate INT, can_manage_members INT, can_see_all INT);'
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
