/**
 * S7 co-ownership (docs/wiki/governance.md, "Co-ownership"): an album may belong to several
 * associations, ALL EQUAL. Any owner's `manage_albums` member adds any existing association or
 * removes an owning one; the last owner can never go (typed refusal, nothing written); every change
 * leaves an audit row; the rights of each owner are its own members' (ORed by `mayActOnAlbum`); a
 * removed association's members lose their rights on the album, which keeps its visibility; each
 * association lists the albums it owns.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser, ownAlbum } from './membership-helpers';
import { toggleOwner, ownerDelta, ownerNames } from '#lib/album-owner-field.ts';

const state = vi.hoisted(() => ({ user: null as null | { id_user: string; role: string } }));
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
let patchRoute: typeof import('../src/routes/api/albums/[id]/+server');
let infoRoute: typeof import('../src/routes/api/albums/[id]/info/+server');
let memberships: typeof import('#lib/db/memberships.ts');
let albums: typeof import('#lib/albums.ts');
let mine: typeof import('../src/routes/mon-association/+page.server');
type Db = ReturnType<typeof database.getDatabase>;

const roleOf = (user: string) => (user === 'o-admin' ? 'admin' : 'user');

async function patch(user: string, id: string, body: Record<string, unknown>) {
  state.user = { id_user: user, role: roleOf(user) };
  const url = new URL(`http://gallery.test/api/albums/${id}`);
  try {
    const res = await patchRoute.PATCH({
      request: new Request(url, {
        method: 'PATCH',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
      }),
      url,
      params: { id },
      locals: {},
      cookies: { get: () => undefined },
      fetch: () => Promise.resolve(Response.json({})),
      getClientAddress: () => '203.0.113.1',
    } as never);
    return { status: res.status, error: ((await res.json()) as { error?: string }).error ?? null };
  } catch (thrown) {
    return { status: (thrown as { status?: number }).status ?? 500, error: null };
  }
}
const ownersOf = (db: Db, id: string) =>
  (
    db
      .prepare('SELECT association_id FROM album_owners WHERE album_id = ? ORDER BY association_id')
      .all(id) as Array<{ association_id: string }>
  ).map((r) => r.association_id);
const auditRows = (db: Db, id: string) =>
  db
    .prepare(
      "SELECT event_type, details FROM logs WHERE target_id = ? AND event_type LIKE 'album_owner_%' ORDER BY id"
    )
    .all(id) as Array<{ event_type: string; details: string }>;
const nameOf = (db: Db, id: string) =>
  (db.prepare('SELECT name FROM albums WHERE id = ?').get(id) as { name: string }).name;

function newAlbum(db: Db, id: string, owners: string[], visibility = 'private') {
  db.prepare("INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'start', ?, 1)").run(
    id,
    visibility
  );
  for (const o of owners) ownAlbum(db, id, o);
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-co-owners-'));
  process.env.DATABASE_PATH = join(dbDir, 'owners.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  patchRoute = await import('../src/routes/api/albums/[id]/+server');
  infoRoute = await import('../src/routes/api/albums/[id]/info/+server');
  memberships = await import('#lib/db/memberships.ts');
  albums = await import('#lib/albums.ts');
  mine = await import('../src/routes/mon-association/+page.server');
  const db = database.getDatabase();
  addUser(db, 'o-admin', 'admin');
  // MiTV: a manager of albums who may NOT publish, and a plain member who only uploads
  addMember(db, 'o-tv', { can_publish_outside: 0 }, 'mitv');
  addMember(db, 'o-tv-plain', { can_manage_albums: 0, can_see_all: 0 }, 'mitv');
  // MiProd: a manager of albums who may publish and sees all
  addMember(db, 'o-prod', {}, 'miprod');
  // a third association that owns nothing (yet)
  addMember(db, 'o-third', {}, 'third');
});

afterAll(() => {
  state.user = null;
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('all owners are equal', () => {
  it('MiTV adds MiProd, then MiProd removes MiTV: the album ends owned by MiProd alone', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(1), ['mitv']);
    expect(await patch('o-tv', a(1), { ownersAdd: ['miprod'] })).toEqual({
      status: 200,
      error: null,
    });
    expect(ownersOf(db, a(1))).toEqual(['miprod', 'mitv']);
    expect(await patch('o-prod', a(1), { ownersRemove: ['mitv'] })).toEqual({
      status: 200,
      error: null,
    });
    expect(ownersOf(db, a(1))).toEqual(['miprod']);
    // MiTV's manager has no hand on it any more
    expect((await patch('o-tv', a(1), { name: 'mine' })).status).toBe(403);
    expect(nameOf(db, a(1))).toBe('start');
  });

  it('a member of an association that does NOT own the album cannot change its owners', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(2), ['mitv']);
    expect((await patch('o-third', a(2), { ownersAdd: ['third'] })).status).toBe(403);
    expect((await patch('o-prod', a(2), { ownersRemove: ['mitv'] })).status).toBe(403);
    expect(ownersOf(db, a(2))).toEqual(['mitv']);
  });

  it("an owner member without manage_albums cannot either (the right is each member's)", async () => {
    const db = database.getDatabase();
    expect((await patch('o-tv-plain', a(2), { ownersAdd: ['miprod'] })).status).toBe(403);
    expect(ownersOf(db, a(2))).toEqual(['mitv']);
  });

  it('the platform admin may, and an association can remove ITSELF while another remains', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(3), ['mitv']);
    expect((await patch('o-admin', a(3), { ownersAdd: ['miprod', 'third'] })).status).toBe(200);
    expect(ownersOf(db, a(3))).toEqual(['miprod', 'mitv', 'third']);
    expect((await patch('o-tv', a(3), { ownersRemove: ['mitv'] })).status).toBe(200);
    expect(ownersOf(db, a(3))).toEqual(['miprod', 'third']);
  });
});

describe('an album always keeps at least one owner', () => {
  it('refuses removing the last one with a typed 409, writing nothing at all', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(10), ['miprod']);
    expect(await patch('o-prod', a(10), { ownersRemove: ['miprod'], name: 'renamed' })).toEqual({
      status: 409,
      error: 'owner_last',
    });
    expect(ownersOf(db, a(10))).toEqual(['miprod']);
    // the rest of the same edit was not applied either
    expect(nameOf(db, a(10))).toBe('start');
    expect(auditRows(db, a(10))).toEqual([]);
    // the platform admin is held to it too
    expect((await patch('o-admin', a(10), { ownersRemove: ['miprod'] })).status).toBe(409);
  });

  it('refuses removing every owner in one request, even when a new one is added in the same breath only if none remains', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(11), ['mitv', 'miprod']);
    expect((await patch('o-admin', a(11), { ownersRemove: ['mitv', 'miprod'] })).error).toBe(
      'owner_last'
    );
    expect(ownersOf(db, a(11))).toEqual(['miprod', 'mitv']);
    // swapping the whole set at once is fine: the guard reads the rows AFTER the delta
    expect(
      (await patch('o-admin', a(11), { ownersRemove: ['mitv', 'miprod'], ownersAdd: ['third'] }))
        .status
    ).toBe(200);
    expect(ownersOf(db, a(11))).toEqual(['third']);
  });

  // Not interleaved on purpose: the server is ONE process with ONE SQLite connection and every handler
  // here is synchronous between its read and its write (`BEGIN IMMEDIATE` also takes the write lock
  // before the guard reads), so two requests cannot interleave inside a change. What can happen is
  // the order below: the second request sees the rows the first one left.
  it('two owners removing each other cannot leave it ownerless: the second sees the live rows', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(12), ['mitv', 'miprod']);
    expect((await patch('o-tv', a(12), { ownersRemove: ['miprod'] })).status).toBe(200);
    // MiProd's own request, sent from a stale editor, now finds it is no owner: refused, and the
    // admin's removal of the remaining owner is the typed 409
    expect((await patch('o-prod', a(12), { ownersRemove: ['mitv'] })).status).toBe(403);
    expect((await patch('o-admin', a(12), { ownersRemove: ['mitv'] })).error).toBe('owner_last');
    expect(ownersOf(db, a(12))).toEqual(['mitv']);
  });

  it('is enforced by the module too, not only the route', async () => {
    const db = database.getDatabase();
    const { changeAlbumOwners, AlbumOwnerError } = await import('#lib/server/album-owners.ts');
    newAlbum(db, a(13), ['mitv']);
    expect(() => changeAlbumOwners(db, a(13), [], ['mitv'])).toThrow(AlbumOwnerError);
    expect(ownersOf(db, a(13))).toEqual(['mitv']);
  });
});

describe('what the route refuses, with a code', () => {
  it('an unknown association: 400 owner_unknown, nothing written (the edit included)', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(20), ['mitv']);
    expect(await patch('o-tv', a(20), { ownersAdd: ['nope'], name: 'renamed' })).toEqual({
      status: 400,
      error: 'owner_unknown',
    });
    expect(ownersOf(db, a(20))).toEqual(['mitv']);
    expect(nameOf(db, a(20))).toBe('start');
  });

  it('the same association added and removed, or a body that is no list of ids: 400 owner_invalid', async () => {
    const db = database.getDatabase();
    expect(await patch('o-tv', a(20), { ownersAdd: ['miprod'], ownersRemove: ['miprod'] })).toEqual(
      { status: 400, error: 'owner_invalid' }
    );
    for (const bad of ['miprod', [1], [''], { 0: 'x' }]) {
      expect(await patch('o-tv', a(20), { ownersAdd: bad })).toEqual({
        status: 400,
        error: 'owner_invalid',
      });
    }
    expect(ownersOf(db, a(20))).toEqual(['mitv']);
  });

  it('adding an owner already there, or removing a non-owner, changes and logs nothing', async () => {
    const db = database.getDatabase();
    expect(
      (await patch('o-tv', a(20), { ownersAdd: ['mitv'], ownersRemove: ['third'] })).status
    ).toBe(200);
    expect(ownersOf(db, a(20))).toEqual(['mitv']);
    expect(auditRows(db, a(20))).toEqual([]);
  });
});

describe('every change is journaled', () => {
  it('writes one album_owner_added / album_owner_removed row per association, naming it', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(30), ['mitv']);
    await patch('o-tv', a(30), { ownersAdd: ['miprod', 'third'] });
    await patch('o-prod', a(30), { ownersRemove: ['mitv'] });
    const rows = auditRows(db, a(30)).map((r) => [r.event_type, JSON.parse(r.details)]);
    expect(rows).toEqual([
      ['album_owner_added', { associationId: 'miprod', name: 'miprod' }],
      ['album_owner_added', { associationId: 'third', name: 'third' }],
      ['album_owner_removed', { associationId: 'mitv', name: 'MiTV' }],
    ]);
  });
});

describe('the rights of each owner are its own members', () => {
  it('publish_outside: ONE owner holding it is enough, and only for as long as it owns the album', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(40), ['mitv']);
    // MiTV's manager may not publish beyond the association
    expect((await patch('o-tv', a(40), { visibility: 'authenticated' })).status).toBe(403);
    await patch('o-tv', a(40), { ownersAdd: ['miprod'] });
    // MiProd's members publish; MiTV's still cannot
    expect(memberships.mayActOnAlbum({ id_user: 'o-prod' }, a(40), 'publish_outside')).toBe(true);
    expect(memberships.mayActOnAlbum({ id_user: 'o-tv' }, a(40), 'publish_outside')).toBe(false);
    expect((await patch('o-prod', a(40), { visibility: 'authenticated' })).status).toBe(200);
    // adding an owner in the SAME request does not unlock the visibility change
    newAlbum(db, a(41), ['mitv']);
    expect(
      (await patch('o-tv', a(41), { ownersAdd: ['miprod'], visibility: 'unlisted' })).status
    ).toBe(403);
    expect(ownersOf(db, a(41))).toEqual(['mitv']);
  });

  it('moderate and see_all follow the owners: the album gains and loses them with the association', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(42), ['mitv'], 'private');
    const prod = { id_user: 'o-prod', role: 'user' };
    expect(memberships.mayActOnAlbum(prod, a(42), 'moderate')).toBe(false);
    expect(albums.checkAlbumAccess(prod as never, { id: a(42), visibility: 'private' })).toBe(
      false
    );
    await patch('o-tv', a(42), { ownersAdd: ['miprod'] });
    expect(memberships.mayActOnAlbum(prod, a(42), 'moderate')).toBe(true);
    expect(albums.checkAlbumAccess(prod as never, { id: a(42), visibility: 'private' })).toBe(true);
    // MiProd's members lose see_all (and every other right) the moment it is removed
    await patch('o-tv', a(42), { ownersRemove: ['miprod'] });
    expect(memberships.albumRightsOf(prod, a(42))).toEqual([]);
    expect(albums.checkAlbumAccess(prod as never, { id: a(42), visibility: 'private' })).toBe(
      false
    );
  });

  it('removing a co-owner from a PUBLIC album leaves it public: the visibility is not an owner matter', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(43), ['mitv', 'miprod'], 'authenticated');
    await patch('o-tv', a(43), { ownersRemove: ['miprod'] });
    const row = db.prepare('SELECT visibility FROM albums WHERE id = ?').get(a(43)) as {
      visibility: string;
    };
    expect(row.visibility).toBe('authenticated');
    // and an unlisted album's share link survives the removal
    newAlbum(db, a(44), ['mitv', 'miprod'], 'unlisted');
    const { createShareToken } = await import('#lib/db/share-tokens.ts');
    createShareToken({ albumId: a(44), createdBy: null });
    await patch('o-tv', a(44), { ownersRemove: ['miprod'] });
    const live = db
      .prepare(
        'SELECT COUNT(*) AS n FROM album_share_tokens WHERE album_id = ? AND revoked_at IS NULL'
      )
      .get(a(44)) as { n: number };
    expect(live.n).toBe(1);
  });
});

describe('each association sees the albums it owns', () => {
  it('"Mon association" lists a co-owned album under every owner, and not after removal', async () => {
    const db = database.getDatabase();
    db.prepare(
      "UPDATE association_members SET can_manage_members = 1 WHERE id_user IN ('o-tv', 'o-prod')"
    ).run();
    newAlbum(db, a(50), ['mitv', 'miprod'], 'authenticated');
    const read = async (user: string, assoc: string) => {
      state.user = { id_user: user, role: 'user' };
      const data = (await mine.load({
        locals: {},
        cookies: { get: () => undefined },
        url: new URL(`http://gallery.test/mon-association?a=${assoc}`),
      } as never)) as unknown as { albums: Array<{ id: string }> };
      return data.albums.map((x) => x.id);
    };
    expect(await read('o-tv', 'mitv')).toContain(a(50));
    expect(await read('o-prod', 'miprod')).toContain(a(50));
    await patch('o-tv', a(50), { ownersRemove: ['miprod'] });
    expect(await read('o-prod', 'miprod')).not.toContain(a(50));
    expect(await read('o-tv', 'mitv')).toContain(a(50));
  });
});

describe('the editor reads the owners and every association', () => {
  it('info answers who owns the album and what may be added', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(60), ['mitv', 'miprod']);
    state.user = { id_user: 'o-tv', role: 'user' };
    const res = await infoRoute.GET({
      params: { id: a(60) },
      url: new URL(`http://gallery.test/api/albums/${a(60)}/info`),
      locals: {},
      cookies: { get: () => undefined },
      request: new Request(`http://gallery.test/api/albums/${a(60)}/info`),
    } as never);
    const body = (await res.json()) as {
      owners: Array<{ id: string }>;
      associations: Array<{ id: string }>;
    };
    expect(body.owners.map((o) => o.id)).toEqual(['miprod', 'mitv']);
    expect(body.associations.map((o) => o.id)).toEqual(
      expect.arrayContaining(['mitv', 'miprod', 'third'])
    );
  });

  it('the field never unticks the last owner and posts a delta against what it loaded', () => {
    expect(toggleOwner(['mitv'], 'mitv')).toEqual(['mitv']);
    expect(toggleOwner(['mitv', 'miprod'], 'mitv')).toEqual(['miprod']);
    expect(toggleOwner(['mitv'], 'miprod')).toEqual(['mitv', 'miprod']);
    expect(ownerDelta(['mitv'], ['mitv', 'miprod'])).toEqual({
      ownersAdd: ['miprod'],
      ownersRemove: [],
    });
    expect(ownerDelta(['mitv', 'miprod'], ['miprod'])).toEqual({
      ownersAdd: [],
      ownersRemove: ['mitv'],
    });
    expect(ownerDelta(['mitv'], ['mitv'])).toEqual({ ownersAdd: [], ownersRemove: [] });
    expect(
      ownerNames(
        [
          { id: 'mitv', name: 'MiTV' },
          { id: 'miprod', name: 'MiProd' },
        ],
        ['miprod', 'ghost', 'mitv']
      )
    ).toEqual(['MiProd', 'MiTV']);
  });
});

describe('review fixes: publishing needs BOTH rights in ONE owning association', () => {
  it('the two-request bypass is refused: manage_albums in A + publish_outside only in B', async () => {
    const db = database.getDatabase();
    // A: manages albums, may not publish. B: may publish, manages NO album.
    addMember(db, 'o-split', { can_publish_outside: 0 }, 'split-a');
    addMember(db, 'o-split', { can_manage_albums: 0 }, 'split-b');
    newAlbum(db, a(70), ['split-a']);
    // request 1: adding B as an owner is allowed (the adder's association acts)
    expect((await patch('o-split', a(70), { ownersAdd: ['split-b'] })).status).toBe(200);
    expect(ownersOf(db, a(70))).toEqual(['split-a', 'split-b']);
    // request 2: B's publish_outside is not enough, since o-split does not manage albums in B
    expect(memberships.mayPublishOnAlbum({ id_user: 'o-split' }, a(70))).toBe(false);
    expect((await patch('o-split', a(70), { visibility: 'authenticated' })).status).toBe(403);
    expect((await patch('o-split', a(70), { campusAccess: ['gardanne'] })).error).toBe(
      'campus_needs_publish'
    );
    const row = db.prepare('SELECT visibility FROM albums WHERE id = ?').get(a(70)) as {
      visibility: string;
    };
    expect(row.visibility).toBe('private');
    // and the sanity case: both rights in the SAME association still publish
    expect(memberships.mayPublishOnAlbum({ id_user: 'o-prod' }, a(40))).toBe(true);
  });
});

describe('review fixes: API keys', () => {
  async function patchWithKey(raw: string, id: string, body: Record<string, unknown>) {
    state.user = null;
    const url = new URL(`http://gallery.test/api/albums/${id}`);
    try {
      const res = await patchRoute.PATCH({
        request: new Request(url, {
          method: 'PATCH',
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json', 'x-api-key': raw },
        }),
        url,
        params: { id },
        locals: {},
        cookies: { get: () => undefined },
        fetch: () => Promise.resolve(Response.json({})),
        getClientAddress: () => '203.0.113.1',
      } as never);
      return {
        status: res.status,
        error: ((await res.json()) as { error?: string }).error ?? null,
      };
    } catch (thrown) {
      return { status: (thrown as { status?: number }).status ?? 500, error: null };
    }
  }

  it('a key limited to other albums cannot change the owners of this one', async () => {
    const db = database.getDatabase();
    const keys = await import('#lib/db/api-keys.ts');
    newAlbum(db, a(80), ['mitv', 'miprod']);
    newAlbum(db, a(81), ['mitv', 'miprod']);
    const scoped = keys.createApiKey('scoped', ['write'], {
      albumScope: 'list',
      albumIds: [a(81)],
    });
    expect((await patchWithKey(scoped.rawKey, a(80), { ownersAdd: ['third'] })).status).toBe(403);
    expect(ownersOf(db, a(80))).toEqual(['miprod', 'mitv']);
    const open = keys.createApiKey('open', ['write'], { albumScope: 'open' });
    expect((await patchWithKey(open.rawKey, a(80), { ownersAdd: ['third'] })).status).toBe(403);
    expect(ownersOf(db, a(80))).toEqual(['miprod', 'mitv']);
  });

  it('a key may remove MiTV while another owner remains (an ISMIN album belongs to MiProd alone)', async () => {
    const db = database.getDatabase();
    const keys = await import('#lib/db/api-keys.ts');
    const full = keys.createApiKey('full', ['write']);
    // removing every owner in one call is refused and writes nothing
    expect(await patchWithKey(full.rawKey, a(80), { ownersRemove: ['miprod', 'mitv'] })).toEqual({
      status: 409,
      error: 'owner_last',
    });
    expect(ownersOf(db, a(80))).toEqual(['miprod', 'mitv']);
    expect((await patchWithKey(full.rawKey, a(80), { ownersRemove: ['mitv'] })).status).toBe(200);
    expect(ownersOf(db, a(80))).toEqual(['miprod']);
    // the last owner is still never removed, by a key as by anyone
    expect(await patchWithKey(full.rawKey, a(80), { ownersRemove: ['miprod'] })).toEqual({
      status: 409,
      error: 'owner_last',
    });
    expect(ownersOf(db, a(80))).toEqual(['miprod']);
    expect((await patchWithKey(full.rawKey, a(80), { ownersAdd: ['mitv', 'third'] })).status).toBe(
      200
    );
    expect(ownersOf(db, a(80))).toEqual(['miprod', 'mitv', 'third']);
  });
});

describe('review fixes: the audit rows commit with the change', () => {
  it('a failure after the owner change rolls the journal rows back with it', async () => {
    const db = database.getDatabase();
    newAlbum(db, a(90), ['mitv']);
    db.exec(
      "CREATE TRIGGER boom_owner BEFORE UPDATE ON albums WHEN NEW.name = 'boom' BEGIN SELECT RAISE(ABORT, 'boom'); END"
    );
    try {
      expect((await patch('o-tv', a(90), { ownersAdd: ['miprod'], name: 'boom' })).status).toBe(
        500
      );
    } finally {
      db.exec('DROP TRIGGER boom_owner');
    }
    expect(ownersOf(db, a(90))).toEqual(['mitv']);
    expect(auditRows(db, a(90))).toEqual([]);
  });
});
