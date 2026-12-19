/**
 * The face withdrawal routes, called as HANDLERS against a throwaway SQLite file with the session
 * helpers scripted: PATCH /api/users/me/face (the member's own withdrawal and an admin's for a
 * member), PUT and POST /api/users, DELETE /api/users/me, the photo-access grants. The Immich person
 * link (`users.photos_id`) is retired: a person id is refused and nothing stores it.
 *
 * Every case asserts the status AND the side effects (the face data, the grants, the consent row,
 * the crops), not a set of acceptable codes.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { removeTempDir } from './test-helpers';

const state = vi.hoisted(() => ({
  user: null as null | { id_user: string; role: string },
  admin: false,
  impersonating: false,
}));

vi.mock('#lib/server/permissions.ts', () => ({
  requireScope: async () => {
    if (!state.user) throw Object.assign(new Error('unauthorized'), { status: 401 });
    return {
      user: state.user,
      grantedScope: state.admin ? 'admin' : 'read',
      viaApiKey: false,
    };
  },
  requireSession: async () => {
    if (!state.user) throw Object.assign(new Error('unauthorized'), { status: 401 });
    return state.user;
  },
}));
vi.mock('#lib/server/auth.ts', () => ({
  isImpersonating: () => state.impersonating,
  getRequestSession: () => null,
}));
vi.mock('#lib/session.ts', () => ({ clearSessionCookie: vi.fn() }));
vi.mock('#lib/server/logs.ts', () => ({ logEvent: vi.fn() }));

let database: typeof import('#lib/db/database.ts');
let erasure: typeof import('#lib/server/face-erasure.ts');
let faceRoute: typeof import('../src/routes/api/users/me/face/+server');
let putUser: typeof import('../src/routes/api/users/[id]/+server');
let usersRoute: typeof import('../src/routes/api/users/+server');
let meRoute: typeof import('../src/routes/api/users/me/+server');
let grantRoute: typeof import('../src/routes/api/users/me/photo-access/+server');
let faceCrop: typeof import('#lib/server/face-crop.ts');
let consent: typeof import('#lib/server/face-consent.ts');
let dbDir: string;

const A = 'cccccccc-0000-4000-8000-00000000000a';

const req = (method: string, body: unknown) =>
  new Request('http://x.test/', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

async function call(fn: unknown, event: object): Promise<{ status: number; body: unknown }> {
  try {
    const res = (await (fn as (e: never) => Promise<Response>)(event as never)) as Response;
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch (e) {
    return { status: (e as { status?: number }).status ?? 500, body: null };
  }
}

const patch = (body: unknown) =>
  call(faceRoute.PATCH, { request: req('PATCH', body), fetch: globalThis.fetch });
const put = (id: string, body: unknown) =>
  call(putUser.PUT, { request: req('PUT', body), params: { id }, fetch: globalThis.fetch });

const db = () => database.getDatabase();
const addUser = (id: string, photoAsset: string | null = null) =>
  db()
    .prepare('INSERT INTO users (id_user, name, photos_asset_id) VALUES (?, ?, ?)')
    .run(id, id, photoAsset);
/** Give `id` a consent row and a visible match: face data the withdrawal must erase. */
function addFaceData(id: string) {
  consent.recordFaceConsent(db(), id, 'selfie');
  db()
    .prepare(
      `INSERT INTO face_matches (asset_id, face_index, model, user_id, distance, band, state, created_at)
       VALUES (?, 0, 'm', ?, 0.3, 'auto', 'pending', 1)`
    )
    .run('asset-of-' + id, id);
}
const hasFaceData = (id: string) => ({
  matches: db().prepare('SELECT 1 FROM face_matches WHERE user_id = ?').get(id) !== null,
  openConsent:
    db()
      .prepare('SELECT 1 FROM face_consents WHERE user_id = ? AND withdrawn_at IS NULL')
      .get(id) !== null,
  pointer: (
    db().prepare('SELECT photos_asset_id FROM users WHERE id_user = ?').get(id) as {
      photos_asset_id: string | null;
    }
  ).photos_asset_id,
});
const cropFile = (id: string) => path.join(faceCrop.memberCropDir(id), 'asset-1_0.webp');
function addCrop(id: string) {
  fs.mkdirSync(faceCrop.memberCropDir(id), { recursive: true });
  fs.writeFileSync(cropFile(id), 'x');
}
const grants = () =>
  db()
    .prepare('SELECT owner_id, authorized_id FROM photo_access_permissions ORDER BY owner_id')
    .all();

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-face-routes-'));
  process.env.DATABASE_PATH = join(dbDir, 'face-routes.db');
  database = await import('#lib/db/database.ts');
  erasure = await import('#lib/server/face-erasure.ts');
  faceRoute = await import('../src/routes/api/users/me/face/+server');
  putUser = await import('../src/routes/api/users/[id]/+server');
  usersRoute = await import('../src/routes/api/users/+server');
  meRoute = await import('../src/routes/api/users/me/+server');
  grantRoute = await import('../src/routes/api/users/me/photo-access/+server');
  faceCrop = await import('#lib/server/face-crop.ts');
  consent = await import('#lib/server/face-consent.ts');
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

beforeEach(() => {
  db().exec(
    'DELETE FROM face_crop_erasures; DELETE FROM face_matches; DELETE FROM face_consents; DELETE FROM photo_access_permissions; DELETE FROM users;'
  );
  state.user = { id_user: 'member', role: 'user' };
  state.admin = false;
  state.impersonating = false;
});

/** Act as an admin session on their own account (`boss`, or `member` when `self`). */
function asAdmin(self = false) {
  state.admin = true;
  state.user = { id_user: self ? 'member' : 'boss', role: 'admin' };
}

describe('PATCH /api/users/me/face - the Immich person link is retired', () => {
  it('a MEMBER sending a person id gets 400 and nothing is erased', async () => {
    addUser('member', 'asset-of-member');
    addFaceData('member');
    const res = await patch({ person_id: A, selfie_asset_id: 'anything' });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toBe('person_link_retired');
    expect(hasFaceData('member')).toEqual({
      matches: true,
      openConsent: true,
      pointer: 'asset-of-member',
    });
  });

  it('an ADMIN no longer links a person either: 400 on their own account and on a member', async () => {
    addUser('member', 'asset-of-member');
    addFaceData('member');
    asAdmin(true);
    expect((await patch({ person_id: A })).status).toBe(400);
    expect((await patch({ person_id: A, user_id: 'member' })).status).toBe(400);
    expect(hasFaceData('member').matches).toBe(true);
  });

  it('a body WITHOUT person_id is malformed (its own 400), not a retired link', async () => {
    addUser('member', 'asset-of-member');
    addFaceData('member');
    const res = await patch({});
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).not.toBe('person_link_retired');
    expect(hasFaceData('member').matches).toBe(true);
  });
});

describe("PATCH /api/users/me/face - the withdrawal erases the member's OWN face data", () => {
  async function memberWithEverything() {
    addUser('member', 'asset-of-member');
    addUser('friend');
    addFaceData('member');
    addFaceData('friend');
    addCrop('member');
    addCrop('friend');
    db()
      .prepare('INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?)')
      .run('member', 'friend');
    db()
      .prepare('INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?)')
      .run('friend', 'member');
  }

  afterEach(() => {
    fs.rmSync(faceCrop.memberCropDir('friend'), { recursive: true, force: true });
    fs.rmSync(faceCrop.memberCropDir('member'), { recursive: true, force: true });
  });

  it('a self-service withdrawal drops the references-side data, the grants given, the pointer and the crops, and only theirs', async () => {
    await memberWithEverything();

    expect((await patch({ person_id: null })).status).toBe(200);

    expect(hasFaceData('member')).toEqual({ matches: false, openConsent: false, pointer: null });
    // The consent record is closed, not deleted.
    expect(
      db().prepare("SELECT 1 FROM face_consents WHERE user_id = 'member'").get()
    ).not.toBeNull();
    // Only what the member GAVE goes; what the friend gave them is about the friend's face.
    expect(grants()).toEqual([{ owner_id: 'friend', authorized_id: 'member' }]);
    expect(fs.existsSync(cropFile('member'))).toBe(false);
    // Another member is untouched.
    expect(hasFaceData('friend').matches).toBe(true);
    expect(hasFaceData('friend').openConsent).toBe(true);
    expect(fs.existsSync(cropFile('friend'))).toBe(true);
  });

  it('an ADMIN withdrawing a member (user_id) erases the same data of that member, not their own', async () => {
    await memberWithEverything();
    addUser('boss');
    addFaceData('boss');
    asAdmin();

    expect((await patch({ person_id: null, user_id: 'member' })).status).toBe(200);

    expect(hasFaceData('member')).toEqual({ matches: false, openConsent: false, pointer: null });
    expect(grants()).toEqual([{ owner_id: 'friend', authorized_id: 'member' }]);
    expect(fs.existsSync(cropFile('member'))).toBe(false);
    expect(hasFaceData('boss').matches).toBe(true);
    expect(fs.existsSync(cropFile('friend'))).toBe(true);
  });

  it('a member cannot withdraw another member: user_id is ignored for a non-admin', async () => {
    await memberWithEverything();
    state.user = { id_user: 'friend', role: 'user' };

    expect((await patch({ person_id: null, user_id: 'member' })).status).toBe(200);

    expect(hasFaceData('member').matches).toBe(true);
    expect(hasFaceData('friend').matches).toBe(false);
  });

  it('an unknown member is 404 and an anonymous call is 401', async () => {
    asAdmin();
    expect((await patch({ person_id: null, user_id: 'ghost' })).status).toBe(404);
    state.user = null;
    expect((await patch({ person_id: null })).status).toBe(401);
  });

  it('a withdrawal over a crop that will not go still commits, and the crop stays owed', async () => {
    addUser('member', 'asset-of-member');
    addFaceData('member');
    addCrop('member');
    const spy = vi.spyOn(fs, 'rmSync').mockImplementation(() => {
      throw Object.assign(new Error('perm'), { code: 'EPERM' });
    });
    try {
      expect((await patch({ person_id: null })).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(hasFaceData('member')).toEqual({ matches: false, openConsent: false, pointer: null });
    expect(db().prepare('SELECT COUNT(*) AS n FROM face_crop_erasures').get()).toEqual({ n: 1 });
    // The next drain finishes it.
    expect(erasure.drainCropErasures(db())).toBe(1);
    expect(fs.existsSync(cropFile('member'))).toBe(false);
  });

  it('an account deletion deletes the member face crops too', async () => {
    addUser('member');
    addCrop('member');
    expect(erasure.deleteUserAccount(db(), 'member')).toBe(true);
    expect(fs.existsSync(faceCrop.memberCropDir('member'))).toBe(false);
  });
});

describe('impersonation', () => {
  it('refuses a withdrawal, and changes nothing', async () => {
    addUser('member', 'asset-of-member');
    addFaceData('member');
    state.impersonating = true;
    expect((await patch({ person_id: null })).status).toBe(403);
    expect(hasFaceData('member')).toEqual({
      matches: true,
      openConsent: true,
      pointer: 'asset-of-member',
    });
  });

  it('refuses giving and revoking a photo-access grant', async () => {
    addUser('member');
    addUser('friend');
    state.impersonating = true;
    const give = await call(grantRoute.POST, {
      request: req('POST', { user_id: 'friend' }),
    });
    expect(give.status).toBe(403);
    expect(grants()).toEqual([]);

    db()
      .prepare('INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?)')
      .run('member', 'friend');
    const take = await call(grantRoute.DELETE, {
      request: req('DELETE', { user_id: 'friend' }),
    });
    expect(take.status).toBe(403);
    expect(grants()).toHaveLength(1);
  });

  it('refuses deleting the account', async () => {
    addUser('member');
    state.impersonating = true;
    const res = await call(meRoute.DELETE, { request: req('DELETE', {}), cookies: {} });
    expect(res.status).toBe(403);
    expect(db().prepare("SELECT 1 FROM users WHERE id_user = 'member'").get()).not.toBeNull();
  });
});

describe('an impersonated admin session cannot erase the face data of a member', () => {
  beforeEach(() => {
    state.admin = true;
    state.user = { id_user: 'boss', role: 'admin' };
    state.impersonating = true;
  });

  it('DELETE is 403 and changes nothing; PUT still edits the profile and never touches face data', async () => {
    addUser('member', 'asset-of-member');
    addFaceData('member');
    const del = await call(putUser.DELETE, {
      request: req('DELETE', {}),
      params: { id: 'member' },
    });
    expect(del.status).toBe(403);
    expect(hasFaceData('member').matches).toBe(true);

    expect((await put('member', { name: 'Renamed', role: 'user' })).status).toBe(200);
    expect(hasFaceData('member')).toEqual({
      matches: true,
      openConsent: true,
      pointer: 'asset-of-member',
    });
  });
});

describe('admin writes of a member', () => {
  beforeEach(() => {
    state.admin = true;
    state.user = { id_user: 'boss', role: 'admin' };
  });

  it('PUT edits the profile, leaves every face datum alone, and ignores a stray photos_id', async () => {
    addUser('member', 'asset-of-member');
    addFaceData('member');

    const res = await put('member', { name: 'M', role: 'user', photos_id: A });
    expect(res.status).toBe(200);

    expect(db().prepare("SELECT name FROM users WHERE id_user = 'member'").get()).toEqual({
      name: 'M',
    });
    expect(hasFaceData('member')).toEqual({
      matches: true,
      openConsent: true,
      pointer: 'asset-of-member',
    });
    expect((res.body as { updated: object }).updated).not.toHaveProperty('photos_id');
  });

  it('PUT on an unknown user: 404, and no stray consent row', async () => {
    expect((await put('ghost', { name: 'G', role: 'user' })).status).toBe(404);
    expect(db().prepare("SELECT 1 FROM face_consents WHERE user_id = 'ghost'").get()).toBeNull();
  });

  it('POST creates a member with no face data; a duplicate id is 409', async () => {
    const create = (id: string) =>
      call(usersRoute.POST, { request: req('POST', { id_user: id, name: id }) });
    const first = await create('new-one');
    expect(first.status).toBe(200);
    expect((first.body as { created: object }).created).not.toHaveProperty('photos_id');
    expect(hasFaceData('new-one')).toEqual({ matches: false, openConsent: false, pointer: null });
    expect((await create('new-one')).status).toBe(409);
  });
});
