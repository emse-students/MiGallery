/**
 * The campus rules of the album rule and of the album routes: a campus GRANT opens an album to
 * everyone of that campus, OR'ed with the other rules and to nobody else; a person with no campus
 * gets nothing through it and keeps every other access; the LABEL never grants; the grant is wider
 * than the promos so it needs publish_outside (creation, edit), and only a private album takes it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser, ownAlbum } from './membership-helpers';

const state = vi.hoisted(() => ({
  user: null as null | { id_user: string; role: string },
}));
vi.mock('#lib/server/auth.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/auth.ts')>()),
  getCurrentUser: () => state.user,
}));
vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));

const a = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let dbDir: string;
let database: typeof import('#lib/db/database.ts');
let albums: typeof import('#lib/albums.ts');
let postRoute: typeof import('../src/routes/api/albums/+server');
let patchRoute: typeof import('../src/routes/api/albums/[id]/+server');
let infoRoute: typeof import('../src/routes/api/albums/[id]/info/+server');
let options: typeof import('../src/routes/api/albums/permissions/options/+server');
let campuses: typeof import('#lib/server/album-campuses.ts');

type Db = ReturnType<typeof database.getDatabase>;
const grant = (db: Db, album: string, kind: string, value: string) =>
  db
    .prepare('INSERT OR IGNORE INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)')
    .run(album, kind, value);

const SE = { id_user: 'v-se', role: 'user', campus: 'saint-etienne' };
const GA = { id_user: 'v-ga', role: 'user', campus: 'gardanne' };
const NONE = { id_user: 'v-none', role: 'user', campus: null };
const ABSENT = { id_user: 'v-absent', role: 'user' };

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-campus-access-'));
  process.env.DATABASE_PATH = join(dbDir, 'access.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  albums = await import('#lib/albums.ts');
  postRoute = await import('../src/routes/api/albums/+server');
  patchRoute = await import('../src/routes/api/albums/[id]/+server');
  infoRoute = await import('../src/routes/api/albums/[id]/info/+server');
  options = await import('../src/routes/api/albums/permissions/options/+server');
  campuses = await import('#lib/server/album-campuses.ts');
  const db = database.getDatabase();
  const album = db.prepare(
    'INSERT INTO albums (id, name, visibility, visible) VALUES (?, ?, ?, 1)'
  );
  album.run(a(1), 'campus-open', 'private');
  album.run(a(2), 'label-only', 'private');
  album.run(a(3), 'pair-and-campus', 'private');
  album.run(a(4), 'authenticated', 'authenticated');
  grant(db, a(1), 'campus', 'saint-etienne');
  campuses.replaceAlbumCampuses(db, a(2), ['saint-etienne', 'gardanne']);
  grant(db, a(3), 'formation', 'ICM');
  grant(db, a(3), 'promo', '2026');
  grant(db, a(3), 'campus', 'gardanne');
  for (const id of [a(1), a(2), a(3), a(4)]) ownAlbum(db, id);
  for (const v of [SE, GA, NONE, ABSENT]) addUser(db, v.id_user);
  db.prepare("UPDATE users SET campus = 'saint-etienne' WHERE id_user = 'v-se'").run();
});

afterAll(() => {
  state.user = null;
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('the campus grant in the album rule', () => {
  it('opens the album to everyone of that campus, and says why', () => {
    expect(albums.explainAlbumAccess(SE as never, { id: a(1), visibility: 'private' })).toEqual({
      allowed: true,
      rule: 'campus_grant',
    });
  });

  it('opens it to nobody of another campus', () => {
    expect(albums.checkAlbumAccess(GA as never, { id: a(1), visibility: 'private' })).toBe(false);
  });

  it('a person with no campus (NULL or absent) gets nothing through it', () => {
    for (const viewer of [NONE, ABSENT]) {
      expect(
        albums.explainAlbumAccess(viewer as never, { id: a(1), visibility: 'private' })
      ).toEqual({
        allowed: false,
        rule: 'denied_no_grant',
      });
    }
  });

  it('the LABEL never grants: an album labelled with both campuses opens to none of them', () => {
    for (const viewer of [SE, GA, NONE]) {
      expect(albums.checkAlbumAccess(viewer as never, { id: a(2), visibility: 'private' })).toBe(
        false
      );
    }
  });

  it('is OR-ed with the other rules: it opens one door, never closes another', () => {
    // formation AND promo still opens, for a person of another campus
    const pair = { id_user: 'v-pair', role: 'user', formation: 'ICM', promo: 2026, campus: null };
    expect(albums.explainAlbumAccess(pair as never, { id: a(3), visibility: 'private' }).rule).toBe(
      'formation_and_promo'
    );
    // a named user without a campus still opens
    grant(database.getDatabase(), a(1), 'user', 'v-none');
    expect(albums.explainAlbumAccess(NONE as never, { id: a(1), visibility: 'private' }).rule).toBe(
      'user_grant'
    );
    // and the campus opens the album to someone who matches neither of the others
    expect(albums.checkAlbumAccess(GA as never, { id: a(3), visibility: 'private' })).toBe(true);
    // `authenticated` still opens an unlabelled, ungranted album to a person with no campus
    expect(albums.checkAlbumAccess(NONE as never, { id: a(4), visibility: 'authenticated' })).toBe(
      true
    );
  });

  it('an anonymous visitor is not given the campus either', () => {
    expect(albums.checkAlbumAccess(null, { id: a(1), visibility: 'private' })).toBe(false);
  });
});

describe('the campus grant and label through the album routes', () => {
  let immichCalls = 0;
  let next = 900;
  function eventFor(method: string, path: string, body: unknown = {}, id?: string): never {
    const url = new URL(`http://gallery.test${path}`);
    const newId = a(next++);
    return {
      request: new Request(url, {
        method,
        ...(method === 'GET'
          ? {}
          : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
      }),
      url,
      params: id ? { id } : {},
      locals: {},
      cookies: { get: () => undefined },
      fetch: () => {
        immichCalls += 1;
        return Promise.resolve(Response.json({ id: newId }));
      },
      getClientAddress: () => '203.0.113.1',
    } as never;
  }
  async function create(user: string, body: Record<string, unknown>) {
    state.user = { id_user: user, role: user === 'c-admin' ? 'admin' : 'user' };
    immichCalls = 0;
    try {
      const res = await postRoute.POST(
        eventFor('POST', '/api/albums', { albumName: 'T', ...body })
      );
      const json = (await res.json()) as { id?: string; error?: string };
      return { status: res.status, id: json.id ?? null, error: json.error ?? null, immichCalls };
    } catch (thrown) {
      return {
        status: (thrown as { status?: number }).status ?? 500,
        id: null,
        error: null,
        immichCalls,
      };
    }
  }
  async function patch(user: string, id: string, body: Record<string, unknown>) {
    state.user = { id_user: user, role: user === 'c-admin' ? 'admin' : 'user' };
    try {
      const res = await patchRoute.PATCH(eventFor('PATCH', `/api/albums/${id}`, body, id));
      const json = (await res.json()) as { error?: string };
      return { status: res.status, error: json.error ?? null };
    } catch (thrown) {
      return { status: (thrown as { status?: number }).status ?? 500, error: null };
    }
  }
  const labelsOf = (id: string | null) =>
    campuses.readAlbumCampuses(database.getDatabase(), String(id));
  const grantsOf = (id: string | null) =>
    campuses.readCampusGrants(database.getDatabase(), String(id));

  beforeAll(() => {
    const db = database.getDatabase();
    addUser(db, 'c-admin', 'admin');
    addMember(db, 'c-pub', {}, 'gardanne-asso');
    db.prepare("UPDATE associations SET city = 'Gardanne' WHERE id = 'gardanne-asso'").run();
    addMember(db, 'c-nopub', { can_publish_outside: 0 }, 'nopub-asso');
  });

  it('a new album is labelled with its association campus (city), else Saint-Etienne', async () => {
    const fromCity = await create('c-pub', {});
    expect(labelsOf(fromCity.id)).toEqual(['gardanne']);
    const fallback = await create('c-nopub', {});
    expect(labelsOf(fallback.id)).toEqual(['saint-etienne']);
    // MiTV (the admin default) says Saint-Etienne through the city seeded by S3
    const named = await create('c-pub', { campuses: ['saint-etienne', 'gardanne'] });
    expect(labelsOf(named.id)).toEqual(['saint-etienne', 'gardanne']);
    // none of those labels opens anything
    expect(grantsOf(fromCity.id)).toEqual([]);
    expect(grantsOf(named.id)).toEqual([]);
  });

  it('refuses an unknown campus and an empty label, before Immich', async () => {
    const bad = await create('c-pub', { campuses: ['lyon'] });
    expect([bad.status, bad.error, bad.immichCalls]).toEqual([400, 'campus_invalid', 0]);
    const badAccess = await create('c-pub', { campusAccess: ['lyon'] });
    expect([badAccess.status, badAccess.error, badAccess.immichCalls]).toEqual([
      400,
      'campus_invalid',
      0,
    ]);
    const none = await create('c-pub', { campuses: [] });
    expect([none.status, none.error, none.immichCalls]).toEqual([400, 'campus_label_required', 0]);
  });

  it('opening to a campus needs publish_outside: refused with its own code, before Immich', async () => {
    const refused = await create('c-nopub', { campusAccess: ['saint-etienne'] });
    expect([refused.status, refused.error, refused.immichCalls]).toEqual([
      403,
      'campus_needs_publish',
      0,
    ]);
    const ok = await create('c-pub', { campusAccess: ['gardanne'] });
    expect(ok.status).toBeLessThan(300);
    expect(grantsOf(ok.id)).toEqual(['gardanne']);
    const admin = await create('c-admin', { campusAccess: ['saint-etienne', 'gardanne'] });
    expect(grantsOf(admin.id)).toEqual(['saint-etienne', 'gardanne']);
  });

  it('a campus grant only goes on a private album', async () => {
    const r = await create('c-pub', { visibility: 'authenticated', campusAccess: ['gardanne'] });
    expect([r.status, r.error, r.immichCalls]).toEqual([400, 'grants_need_private', 0]);
  });

  it('the edit route: adding a campus grant needs publish_outside, keeping or removing does not', async () => {
    const made = await create('c-admin', { campusAccess: ['gardanne'] });
    const id = String(made.id);
    database
      .getDatabase()
      .prepare(
        "INSERT OR IGNORE INTO album_owners (album_id, association_id, created_at) VALUES (?, 'nopub-asso', 1)"
      )
      .run(id);
    // a member of nopub-asso may edit the album (manage_albums) but not add a campus grant
    expect(await patch('c-nopub', id, { campusAccess: ['gardanne', 'saint-etienne'] })).toEqual({
      status: 403,
      error: 'campus_needs_publish',
    });
    expect(grantsOf(id)).toEqual(['gardanne']);
    // saving the stored list back (what the editor does) is fine
    expect((await patch('c-nopub', id, { campusAccess: ['gardanne'], name: 'kept' })).status).toBe(
      200
    );
    // and so is removing a grant
    expect((await patch('c-nopub', id, { campusAccess: [] })).status).toBe(200);
    expect(grantsOf(id)).toEqual([]);
    // the admin adds one
    expect((await patch('c-admin', id, { campusAccess: ['saint-etienne'] })).status).toBe(200);
    expect(grantsOf(id)).toEqual(['saint-etienne']);
  });

  it('the edit route: the label is replaced, never empty, never an unknown campus', async () => {
    const made = await create('c-admin', {});
    const id = String(made.id);
    expect((await patch('c-admin', id, { campuses: ['gardanne'] })).status).toBe(200);
    expect(labelsOf(id)).toEqual(['gardanne']);
    expect(await patch('c-admin', id, { campuses: [] })).toEqual({
      status: 400,
      error: 'campus_label_required',
    });
    expect(await patch('c-admin', id, { campuses: ['mars'] })).toEqual({
      status: 400,
      error: 'campus_invalid',
    });
    expect(labelsOf(id)).toEqual(['gardanne']);
    // the label change alone opens nothing
    expect(grantsOf(id)).toEqual([]);
  });

  it('the info route gives the editor both lists apart, and whether it may open to a campus', async () => {
    const made = await create('c-admin', {
      campuses: ['gardanne'],
      campusAccess: ['saint-etienne'],
    });
    const id = String(made.id);
    const read = async (user: string, role = 'user') => {
      state.user = { id_user: user, role };
      return (await (
        await infoRoute.GET(eventFor('GET', `/api/albums/${id}/info`, {}, id))
      ).json()) as {
        campuses: string[];
        campusAccess: string[];
        mayOpenToCampus: boolean;
      };
    };
    expect(await read('c-admin', 'admin')).toMatchObject({
      campuses: ['gardanne'],
      campusAccess: ['saint-etienne'],
      mayOpenToCampus: true,
    });
  });

  it('the options give the campuses and each association default campus', async () => {
    state.user = { id_user: 'c-pub', role: 'user' };
    const body = (await (
      await options.GET(eventFor('GET', '/api/albums/permissions/options'))
    ).json()) as {
      campuses: string[];
      associations: Array<{ id: string; defaultCampus: string }>;
    };
    expect(body.campuses).toEqual(['saint-etienne', 'gardanne']);
    expect(body.associations).toEqual([
      expect.objectContaining({ id: 'gardanne-asso', defaultCampus: 'gardanne' }),
    ]);
  });
});
