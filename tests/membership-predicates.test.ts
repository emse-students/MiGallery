/**
 * S5: the access predicates read association memberships, not the `mitviste` role.
 *
 * Part 1 is THE GATE: no access answer changes for today's data. A file shaped like production
 * (admins, former mitvistes holding MiTV memberships, members with a formation and a promo, user
 * grants, private / authenticated / unlisted albums, a hidden album) is put back to its pre-S5 state
 * (user_version 4, the `mitviste` role on the staff), the OLD answer is computed from it by an oracle
 * that states the old rule (a mitviste is answered like an admin), then the file is started again
 * and S1's report plus every S2 per-member listing answer are compared, deep-equal.
 * Part 2 is the migration itself (backup, catch-up, rollback, once). Part 3 pins each right: a
 * member without the right is refused, by the helper and by the real route.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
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
/** id, name, visibility, visible, legacy_link_open */
const ALBUMS: Array<[string, string, string, number, number]> = [
  [a(1), 'private', 'private', 1, 0],
  [a(2), 'open', 'authenticated', 1, 0],
  [a(3), 'legacy', 'unlisted', 1, 1],
  [a(4), 'hidden', 'authenticated', 0, 0],
  [a(5), 'pair', 'private', 1, 0],
  [a(6), 'named', 'private', 1, 0],
  [a(7), 'hidden-private', 'private', 0, 0],
  [a(8), 'unlisted-no-link', 'unlisted', 1, 0],
];
const MITVISTES = ['mv-1', 'mv-2', 'mv-3', 'mv-4', 'mv-5', 'mv-6'];
/** Made a mitviste after the S3 seed: no membership yet when S5 runs (the catch-up case). */
const LATE = 'mv-late';

let dbDir: string;
let file: string;
let database: typeof import('#lib/db/database.ts');
let report: typeof import('#lib/server/admin-visibility.ts');
let albumsLib: typeof import('#lib/albums.ts');
let mem: typeof import('#lib/db/memberships.ts');
let aggregates: typeof import('../scripts/access-aggregates.ts');

type Db = ReturnType<typeof database.getDatabase>;
const version = (db: Db) =>
  (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const count = (db: Db, sql: string) => (db.prepare(sql).get() as { n: number }).n;

interface Viewer {
  id_user: string;
  role: string;
  formation: string | null;
  promo: number | null;
}

/**
 * Everything an admin sees about access: S1's report and, per viewer and visitor, S2's answers
 * (the rule's verdict AND whether the album is listed). `asRole` picks the role the rule is asked
 * with: the oracle of the old rule answers the staff as `admin`.
 */
function snapshot(asRole: (v: Viewer) => string = (v) => v.role) {
  const db = database.getDatabase();
  const viewers = (
    db
      .prepare('SELECT id_user, role, formation, promo FROM users ORDER BY id_user')
      .all() as Viewer[]
  ).map((v) => ({ ...v, role: asRole(v) }));
  const albums = db
    .prepare('SELECT id, visibility, visible FROM albums ORDER BY id')
    .all() as Array<{ id: string; visibility: string; visible: number }>;
  const answers = [null, ...viewers].map((v) =>
    albums.map((al) => ({
      ...albumsLib.explainAlbumAccess(v, al, { listing: true }),
      listed: albumsLib.isAlbumListed(v, al),
      opened: albumsLib.explainAlbumAccess(v, al, { namedInUrl: true }),
    }))
  );
  return { report: report.visibilityReport(1), answers };
}

function reopen(mutate?: (db: Db) => void) {
  database.resetDatabase();
  if (mutate) {
    const raw = database.openSqliteFile(file);
    mutate(raw);
    raw.close?.(true);
  }
  return database.getDatabase();
}

/** The file as it was before S5: version 4, the staff holding the role, the late one memberless. */
const preS5 = (raw: Db) => {
  const ids = [...MITVISTES, LATE].map((id) => `'${id}'`).join(',');
  raw.exec(
    `UPDATE users SET role = 'mitviste' WHERE id_user IN (${ids});
     DELETE FROM association_members WHERE id_user = '${LATE}';
     PRAGMA user_version = 4;`
  );
};

const backupFiles = () =>
  readdirSync(join(dbDir, 'backups')).filter((f) => f.startsWith('migallery_pre_role_retired_'));

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-role-retired-'));
  file = join(dbDir, 'role.db');
  process.env.DATABASE_PATH = file;
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  report = await import('#lib/server/admin-visibility.ts');
  albumsLib = await import('#lib/albums.ts');
  mem = await import('#lib/db/memberships.ts');
  aggregates = await import('../scripts/access-aggregates.ts');
  const db = database.getDatabase();
  const album = db.prepare(
    'INSERT INTO albums (id, name, visibility, visible, legacy_link_open) VALUES (?, ?, ?, ?, ?)'
  );
  for (const row of ALBUMS) {
    album.run(...row);
    ownAlbum(db, row[0]);
  }
  const grant = db.prepare(
    'INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)'
  );
  grant.run(a(5), 'formation', 'InfoCom');
  grant.run(a(5), 'promo', '2027');
  grant.run(a(6), 'user', 'u-named');
  const user = db.prepare(
    'INSERT INTO users (id_user, name, role, formation, promo) VALUES (?, ?, ?, ?, ?)'
  );
  user.run('u-plain', 'Plain', 'user', null, null);
  user.run('u-named', 'Named', 'user', null, null);
  user.run('u-pair', 'Pair', 'user', 'InfoCom', 2027);
  user.run('u-half', 'Half', 'user', 'InfoCom', 2026);
  user.run('u-admin', 'Admin', 'admin', null, null);
  user.run('u-admin-2', 'Admin two', 'admin', null, null);
  // the staff: ordinary accounts with promo/formation too, holding the MiTV membership
  MITVISTES.forEach((id, i) => {
    user.run(id, id, 'user', i % 2 ? 'ICM' : null, i % 2 ? 2026 : null);
    addMember(db, id);
  });
  user.run(LATE, LATE, 'user', null, null);
  addMember(db, LATE);
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('S5 the gate: no access answer changes', () => {
  it('a fresh start is at user_version 5', () => {
    expect(version(database.getDatabase())).toBe(5);
  });

  it('S1 report and every S2 listing answer equal the OLD rule, before and after the switch', () => {
    // The oracle states the old rule: a staff account (a mitviste then) is answered exactly like an
    // admin; everyone else is answered by the unchanged steps 1-3 and 5-8 of the rule.
    const staff = new Set([...MITVISTES, LATE]);
    const oracle = snapshot((v) => (staff.has(v.id_user) ? 'admin' : v.role));
    const db = reopen(preS5);
    // the file went through the real migration: no mitviste left, the late one has its membership
    expect(version(db)).toBe(5);
    expect(count(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'")).toBe(0);
    expect(
      count(db, `SELECT COUNT(*) AS n FROM association_members WHERE id_user = '${LATE}'`)
    ).toBe(1);
    // and S1 + S2, read by the NEW predicates on the migrated rows, are the old answers
    expect(snapshot()).toEqual(oracle);
    // the proof is not vacuous: both verdicts occur, the staff rule is what opens private albums,
    // and hidden albums are listed
    const flat = oracle.answers.flat();
    expect(flat.some((x) => x.allowed)).toBe(true);
    expect(flat.some((x) => !x.allowed)).toBe(true);
    expect(flat.some((x) => x.rule === 'staff')).toBe(true);
    expect(oracle.report.length).toBe(ALBUMS.length);
    expect(flat.filter((x) => x.listed).length).toBeGreaterThan(0);
  });
});

describe('S5 the migration', () => {
  it('takes ONE backup BEFORE it runs: it holds the role and no catch-up', () => {
    reopen(preS5);
    const files = backupFiles();
    expect(files.length).toBe(1);
    const copy = database.openSqliteFile(join(dbDir, 'backups', files[0]));
    expect(count(copy, "SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'")).toBe(7);
    expect(version(copy)).toBe(4);
    copy.close?.(true);
  });

  it('never keeps a leftover partial file', () => {
    const stray = join(
      dbDir,
      'backups',
      'migallery_pre_role_retired_2000-01-01T00-00-00-000Z.db.tmp'
    );
    writeFileSync(stray, 'truncated');
    reopen(preS5);
    expect(backupFiles().length).toBe(1);
    expect(backupFiles()[0].endsWith('.tmp')).toBe(false);
  });

  it('catches up a mitviste with no membership, and leaves every existing membership as it is', () => {
    const db = reopen((raw) => {
      preS5(raw);
      // an admin narrowed mv-1 after S3 (it takes effect now), and mv-2 sits in ANOTHER association
      raw.exec(`UPDATE association_members SET can_see_all = 0 WHERE id_user = 'mv-1'`);
      raw.exec(
        `INSERT OR IGNORE INTO associations (id, name, created_at) VALUES ('miprod', 'MiProd', 1)`
      );
      raw.exec(`UPDATE association_members SET association_id = 'miprod' WHERE id_user = 'mv-2'`);
    });
    expect(
      db.prepare(`SELECT * FROM association_members WHERE id_user = '${LATE}'`).all()
    ).toMatchObject([
      {
        association_id: 'mitv',
        can_upload: 1,
        can_manage_albums: 1,
        can_publish_outside: 1,
        can_moderate: 1,
        can_manage_members: 0,
        can_see_all: 1,
      },
    ]);
    expect(
      count(db, "SELECT can_see_all AS n FROM association_members WHERE id_user = 'mv-1'")
    ).toBe(0);
    expect(
      db.prepare("SELECT association_id FROM association_members WHERE id_user = 'mv-2'").all()
    ).toEqual([{ association_id: 'miprod' }]);
    expect(count(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'")).toBe(0);
    // put the file back as the other tests expect it
    db.exec(
      "UPDATE association_members SET can_see_all = 1 WHERE id_user = 'mv-1'; UPDATE association_members SET association_id = 'mitv' WHERE id_user = 'mv-2'"
    );
  });

  it('runs once: a later start does not run again or take another backup', () => {
    const db = reopen(preS5);
    db.prepare("UPDATE users SET role = 'mitviste' WHERE id_user = 'u-plain'").run();
    const before = readdirSync(join(dbDir, 'backups')).length;
    const again = reopen();
    // version 5: nothing is touched, the stray role stays (the code no longer reads it)
    expect(count(again, "SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'")).toBe(1);
    expect(readdirSync(join(dbDir, 'backups')).length).toBe(before);
    again.prepare("UPDATE users SET role = 'user' WHERE id_user = 'u-plain'").run();
  });

  it('rolls back, version included, when MiTV is missing', () => {
    const db = reopen((raw) => {
      preS5(raw);
      raw.exec("PRAGMA foreign_keys = OFF; DELETE FROM associations WHERE id = 'mitv'");
    });
    expect(version(db)).toBe(4);
    expect(count(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'")).toBe(7);
    db.prepare("INSERT INTO associations (id, name, created_at) VALUES ('mitv', 'MiTV', 1)").run();
    expect(version(reopen())).toBe(5);
    // the late one had no membership and MiTV was gone: it is caught up now, the rest is intact
    expect(count(database.getDatabase(), 'SELECT COUNT(*) AS n FROM association_members')).toBe(7);
  });

  it('refuses to run when the backup cannot be written: version stays 4, the role stays', () => {
    const blocker = join(dbDir, 'not-a-folder');
    writeFileSync(blocker, 'x');
    const saved = process.env.BACKUP_DIR;
    process.env.BACKUP_DIR = join(blocker, 'backups');
    try {
      const db = reopen(preS5);
      expect(version(db)).toBe(4);
      expect(count(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'")).toBe(7);
    } finally {
      process.env.BACKUP_DIR = saved;
    }
    expect(version(reopen())).toBe(5);
  });

  it('skips while the album owner backfill has not completed (version below 4)', async () => {
    const db = reopen();
    const { retireMitvisteRole } = await import('#lib/db/role-membership-migration.ts');
    const early = {
      ...db,
      prepare: (sql: string) =>
        sql === 'PRAGMA user_version'
          ? ({ get: () => ({ user_version: 3 }) } as never)
          : db.prepare(sql),
    } as typeof db;
    expect(retireMitvisteRole(early).ran).toBe(false);
  });

  it('does nothing when another process finished between the check and the lock', async () => {
    const db = reopen();
    const { retireMitvisteRole } = await import('#lib/db/role-membership-migration.ts');
    let first = true;
    const racing = {
      ...db,
      prepare: (sql: string) => {
        if (first && sql === 'PRAGMA user_version') {
          first = false;
          return { get: () => ({ user_version: 4 }) } as never;
        }
        return db.prepare(sql);
      },
    } as typeof db;
    expect(retireMitvisteRole(racing).ran).toBe(false);
  });
});

describe('S5 the read-only aggregates script', () => {
  it('shows the role and the memberships agree before, and the SAME membership digest after', () => {
    // the late mitviste is caught up by S5: before, the role and the memberships disagree for it
    database.resetDatabase();
    const raw = database.openSqliteFile(file);
    preS5(raw);
    const before = aggregates.computeAggregates(raw);
    raw.close?.(true);
    expect(before).toMatchObject({
      userVersion: 4,
      mitvistes: 7,
      mitvistesWithoutMembership: 1,
      staffAlbumPairsEqual: false,
    });
    const after = aggregates.computeAggregates(reopen());
    expect(after).toMatchObject({
      userVersion: 5,
      mitvistes: 0,
      mitvistesWithoutMembership: 0,
      albumsWithoutOwner: 0,
      albums: ALBUMS.length,
    });
    // the new rule opens the SAME pairs once the late one is caught up
    expect(after.byMembership.pairs).toBe((7 + 2) * ALBUMS.length);
    expect(after.byRole.pairs).toBe(2 * ALBUMS.length); // only the admins hold a role now
    expect(after.rights.see_all).toBe(7);
    // no id, name or number pointing at a person: only counts and digests
    expect(JSON.stringify(after)).not.toMatch(/mv-|u-plain|u-admin/);
    expect(after.byMembership.digest).toMatch(/^[0-9a-f]{64}$/);
  });
});

/** A request as the handler receives it. */
function eventFor(method: string, path: string, body: unknown = {}, id = a(1)): never {
  const url = new URL(`http://gallery.test${path}`);
  return {
    request: new Request(url, {
      method,
      ...(method === 'GET'
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    }),
    url,
    params: { id },
    locals: {},
    cookies: { get: () => undefined },
    fetch: () => Promise.resolve(Response.json({ id: a(950) })),
    getClientAddress: () => '203.0.113.1',
  } as never;
}

const statusOf = async (run: () => Promise<Response> | Response): Promise<number> => {
  try {
    return (await run()).status;
  } catch (thrown) {
    return (thrown as { status?: number }).status ?? 500;
  }
};

describe('S5 each right is checked', () => {
  const OTHERS: Array<[string, Partial<Record<string, number>>]> = [
    ['r-noupload', { can_upload: 0 }],
    ['r-nomanage', { can_manage_albums: 0 }],
    ['r-nopublish', { can_publish_outside: 0 }],
    ['r-nomod', { can_moderate: 0 }],
    ['r-nosee', { can_see_all: 0 }],
  ];

  beforeAll(() => {
    const db = reopen();
    addUser(db, 'r-none');
    for (const [id, rights] of OTHERS) addMember(db, id, rights);
    // full rights, but in ANOTHER association that owns none of the albums above
    addMember(db, 'r-elsewhere', {}, 'miprod');
  });

  it('mayActOnAlbum names the right, and only on an album the member`s association owns', () => {
    const user = (id: string) => ({ id_user: id, role: 'user' });
    expect(mem.mayActOnAlbum(user('mv-1'), a(1), 'upload')).toBe(true);
    expect(mem.mayActOnAlbum({ id_user: 'nobody', role: 'admin' }, a(1), 'moderate')).toBe(true);
    expect(mem.mayActOnAlbum(null, a(1), 'see_all')).toBe(false);
    expect(mem.mayActOnAlbum(user('r-none'), a(1), 'see_all')).toBe(false);
    expect(mem.mayActOnAlbum(user('r-noupload'), a(1), 'upload')).toBe(false);
    expect(mem.mayActOnAlbum(user('r-noupload'), a(1), 'manage_albums')).toBe(true);
    expect(mem.mayActOnAlbum(user('r-nomanage'), a(1), 'manage_albums')).toBe(false);
    expect(mem.mayActOnAlbum(user('r-nopublish'), a(1), 'publish_outside')).toBe(false);
    expect(mem.mayActOnAlbum(user('r-nomod'), a(1), 'moderate')).toBe(false);
    expect(mem.mayActOnAlbum(user('r-nosee'), a(1), 'see_all')).toBe(false);
    // manage_members is held by nobody here: a mitviste never had it
    expect(mem.mayActOnAlbum(user('mv-1'), a(1), 'manage_members')).toBe(false);
    // full rights elsewhere: nothing on an album MiTV owns
    for (const right of ['upload', 'manage_albums', 'see_all', 'moderate'] as const) {
      expect(mem.mayActOnAlbum(user('r-elsewhere'), a(1), right)).toBe(false);
      expect(mem.memberHasRight(user('r-elsewhere'), right)).toBe(true);
    }
    // an album with no owner row is the platform admin's alone
    expect(mem.mayActOnAlbum(user('mv-1'), 'orphan', 'see_all')).toBe(false);
  });

  it('memberHasRight and rightsOf agree, the admin holding all six', () => {
    const user = (id: string) => ({ id_user: id, role: 'user' });
    expect(mem.rightsOf(user('r-none'))).toEqual([]);
    expect(mem.rightsOf(user('r-nomod'))).toEqual([
      'upload',
      'manage_albums',
      'publish_outside',
      'see_all',
    ]);
    expect(mem.rightsOf({ id_user: 'x', role: 'admin' })).toHaveLength(6);
    expect(mem.rightsOf(null)).toEqual([]);
    for (const right of ['upload', 'moderate', 'see_all', 'manage_members'] as const) {
      expect(mem.rightsOf(user('mv-3')).includes(right)).toBe(
        mem.memberHasRight(user('mv-3'), right)
      );
    }
  });

  it('the album rule and the listing: a member without see_all, or elsewhere, sees as a member', () => {
    const al = (id: string) => ({ id, visibility: 'private', visible: 1 });
    const rule = (id: string, album: string) =>
      albumsLib.explainAlbumAccess({ id_user: id, role: 'user' }, al(album), { listing: true });
    expect(rule('mv-1', a(1)).rule).toBe('staff');
    expect(rule('r-nosee', a(1)).allowed).toBe(false);
    expect(rule('r-elsewhere', a(1)).allowed).toBe(false);
    // a hidden album is listed to the owner's see_all members only
    const hidden = { id: a(4), visibility: 'authenticated', visible: 0 };
    expect(albumsLib.isAlbumListed({ id_user: 'mv-1', role: 'user' }, hidden)).toBe(true);
    expect(albumsLib.isAlbumListed({ id_user: 'r-nosee', role: 'user' }, hidden)).toBe(false);
    expect(albumsLib.isAlbumListed({ id_user: 'r-elsewhere', role: 'user' }, hidden)).toBe(false);
  });

  it('a member without can_upload cannot add photos to an album (real route)', async () => {
    const route = await import('../src/routes/api/albums/[id]/assets/+server');
    const put = (id: string) => {
      state.user = { id_user: id, role: id === 'u-admin' ? 'admin' : 'user' };
      return statusOf(() =>
        route.PUT(eventFor('PUT', `/api/albums/${a(1)}/assets`, { ids: [a(900)] }))
      );
    };
    expect(await put('r-noupload')).toBe(403);
    expect(await put('r-none')).toBe(403);
    expect(await put('r-elsewhere')).toBe(403);
    expect(await put('mv-1')).not.toBe(403);
    expect(await put('u-admin')).not.toBe(403);
  });

  it('a member without can_manage_albums cannot edit an album (real route)', async () => {
    const route = await import('../src/routes/api/albums/[id]/metadata/+server');
    const put = (id: string) => {
      state.user = { id_user: id, role: 'user' };
      return statusOf(() =>
        route.PUT(
          eventFor('PUT', `/api/albums/${a(1)}/metadata`, {
            name: 'renamed',
            visibility: 'private',
          })
        )
      );
    };
    expect(await put('r-nomanage')).toBe(403);
    expect(await put('r-elsewhere')).toBe(403);
    expect(await put('mv-1')).toBe(200);
  });

  it('publishing outside the association needs can_publish_outside (visibility and share link)', async () => {
    const meta = await import('../src/routes/api/albums/[id]/metadata/+server');
    const share = await import('../src/routes/api/albums/[id]/share-link/+server');
    const publish = (id: string, visibility: string) => {
      state.user = { id_user: id, role: 'user' };
      return statusOf(() =>
        meta.PUT(eventFor('PUT', `/api/albums/${a(1)}/metadata`, { name: 'private', visibility }))
      );
    };
    // the member keeps editing a private album, but cannot open it beyond the association
    expect(await publish('r-nopublish', 'private')).toBe(200);
    expect(await publish('r-nopublish', 'authenticated')).toBe(403);
    expect(await publish('mv-1', 'authenticated')).toBe(200);
    // an album already authenticated may be re-saved as it is by a member who cannot publish
    expect(await publish('r-nopublish', 'authenticated')).toBe(200);
    expect(await publish('mv-1', 'private')).toBe(200);
    // a share link is publishing too
    database
      .getDatabase()
      .prepare("UPDATE albums SET visibility = 'unlisted' WHERE id = ?")
      .run(a(1));
    state.user = { id_user: 'r-nopublish', role: 'user' };
    expect(
      await statusOf(() => share.POST(eventFor('POST', `/api/albums/${a(1)}/share-link`)))
    ).toBe(403);
    state.user = { id_user: 'mv-1', role: 'user' };
    expect(
      await statusOf(() => share.POST(eventFor('POST', `/api/albums/${a(1)}/share-link`)))
    ).toBe(200);
    database
      .getDatabase()
      .prepare("UPDATE albums SET visibility = 'private' WHERE id = ?")
      .run(a(1));
  });

  it('creating an album needs manage_albums, and the creator`s association owns it', async () => {
    const route = await import('../src/routes/api/albums/+server');
    const create = (id: string, role = 'user') => {
      state.user = { id_user: id, role };
      return statusOf(() =>
        route.POST(
          eventFor('POST', '/api/albums', { albumName: `by ${id}`, visibility: 'private' })
        )
      );
    };
    expect(await create('r-nomanage')).toBe(403);
    expect(await create('r-none')).toBe(403);
    expect(await create('r-elsewhere')).toBeLessThan(300);
    const db = database.getDatabase();
    expect(
      db.prepare('SELECT association_id FROM album_owners WHERE album_id = ?').all(a(950))
    ).toEqual([{ association_id: 'miprod' }]);
    // the platform admin is no member: MiTV
    db.prepare('DELETE FROM albums WHERE id = ?').run(a(950));
    expect(await create('u-admin', 'admin')).toBeLessThan(300);
    expect(
      db.prepare('SELECT association_id FROM album_owners WHERE album_id = ?').all(a(950))
    ).toEqual([{ association_id: 'mitv' }]);
    // and the creator of a miprod album manages it, while a MiTV member does not
    expect(
      mem.mayActOnAlbum({ id_user: 'r-elsewhere', role: 'user' }, a(950), 'manage_albums')
    ).toBe(false);
    state.user = null;
  });

  it('the role `mitviste` can no longer be given: only user and admin are known roles', async () => {
    const roles = await import('#lib/roles.ts');
    expect(roles.USER_ROLES).toEqual(['user', 'admin']);
    expect(roles.isKnownRole('mitviste')).toBe(false);
    expect(roles.normalizeRole('mitviste')).toBe('user');
  });
});
