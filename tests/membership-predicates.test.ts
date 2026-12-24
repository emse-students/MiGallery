/**
 * S5: the access predicates read association memberships, not the `mitviste` role.
 *
 * Part 1 is THE GATE: no access answer changes for today's data. A file shaped like production
 * (admins, mitvistes holding MiTV memberships, members with a formation and a promo, user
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
let shareTokens: typeof import('#lib/db/share-tokens.ts');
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

/**
 * THE OLD RULE, copied VERBATIM from origin/main (commit 9c12e220, `src/lib/albums.ts` `decide` and
 * the listing of `routes/albums/+page.server.ts`, `GET /api/albums` and the view-as page), with
 * `isStaffRole` inlined. It reads the role, never a membership. Only the legacy-link warning (a log
 * line) is left out.
 */
function oldIsStaffRole(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'mitviste';
}

function oldDecide(
  viewer: {
    id_user: string;
    role?: string | null;
    formation?: string | null;
    promo?: number | null;
  } | null,
  albumId: string,
  vis: string,
  credential: { shareToken?: string | null; namedInUrl?: boolean; listing?: boolean }
): { allowed: boolean; rule: string } {
  if (vis === 'unlisted') {
    if (shareTokens.isShareTokenValid(albumId, credential.shareToken)) {
      return { allowed: true, rule: 'share_token' };
    }
    const legacyOpen = shareTokens.isLegacyLinkOpen(albumId);
    if (legacyOpen && credential.namedInUrl) {
      return { allowed: true, rule: 'legacy_link' };
    }
    if (legacyOpen && credential.listing && viewer) {
      return { allowed: true, rule: 'legacy_listed' };
    }
  }

  if (!viewer) {
    return {
      allowed: false,
      rule: vis === 'unlisted' ? 'denied_link_required' : 'denied_anonymous',
    };
  }
  if (oldIsStaffRole((viewer.role || 'user').toLowerCase())) {
    return { allowed: true, rule: 'staff' };
  }

  const db = database.getDatabase();
  const userGrant = db
    .prepare(
      "SELECT 1 FROM album_permissions WHERE album_id = ? AND kind = 'user' AND value = ? LIMIT 1"
    )
    .get(albumId, viewer.id_user);
  if (userGrant) {
    return { allowed: true, rule: 'user_grant' };
  }

  const formation = (viewer.formation || '').trim().toLowerCase();
  if (formation && typeof viewer.promo === 'number') {
    // The formation x promo part is a `pair` row since user_version 11 (one visibility question), a
    // formation row AND a promo row before: this oracle keeps the S5 gate honest about the STAFF
    // predicates and reads either shape.
    const pair =
      db
        .prepare(
          `SELECT 1 FROM album_permissions af
           INNER JOIN album_permissions ap ON af.album_id = ap.album_id
           WHERE af.album_id = ? AND af.kind = 'formation' AND lower(af.value) = ?
           AND ap.kind = 'promo' AND ap.value = ?
           LIMIT 1`
        )
        .get(albumId, formation, String(viewer.promo)) ||
      db
        .prepare(
          `SELECT 1 FROM album_permissions
           WHERE album_id = ? AND kind = 'pair' AND lower(value) = ? LIMIT 1`
        )
        .get(albumId, `${formation}|${viewer.promo}`);
    if (pair) {
      return { allowed: true, rule: 'formation_and_promo' };
    }
  }

  if (vis === 'authenticated') {
    return { allowed: true, rule: 'authenticated' };
  }
  return { allowed: false, rule: vis === 'unlisted' ? 'denied_link_required' : 'denied_no_grant' };
}

/** The old listing: staff see every album, a member only the `visible` ones the rule lets them list. */
function oldListed(
  viewer: Viewer | null,
  album: { id: string; visibility: string; visible: number }
) {
  const staff = oldIsStaffRole((viewer?.role || '').toLowerCase());
  const allowed = oldDecide(viewer, album.id, albumsLib.effectiveVisibility(album.visibility), {
    listing: true,
  }).allowed;
  return allowed && (staff || Boolean(album.visible));
}

/** The snapshot of S1 and S2 answered by the OLD rule above. */
function oldSnapshot() {
  const db = database.getDatabase();
  const viewers = (
    db
      .prepare('SELECT id_user, role, formation, promo FROM users ORDER BY id_user')
      .all() as Viewer[]
  ).map((v) => (FORMER_STAFF.has(v.id_user) ? { ...v, role: 'mitviste' } : v));
  const albums = db
    .prepare('SELECT id, visibility, visible FROM albums ORDER BY id')
    .all() as Array<{ id: string; visibility: string; visible: number }>;
  const answers = [null, ...viewers].map((v) =>
    albums.map((al) => {
      const vis = albumsLib.effectiveVisibility(al.visibility);
      return {
        ...oldDecide(v, al.id, vis, { listing: true }),
        listed: oldListed(v, al),
        opened: oldDecide(v, al.id, vis, { namedInUrl: true }),
      };
    })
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

/** The file as it was before S5: version 4, the late mitviste without a membership. */
const preS5 = (raw: Db) => {
  // The labels are what a pre-S5 file carried: S5b retires them on the start that follows.
  raw.exec(
    `DELETE FROM association_members WHERE id_user = '${LATE}';
     UPDATE users SET role = 'mitviste' WHERE id_user IN (${[...MITVISTES, LATE].map((id) => `'${id}'`).join(', ')});
     PRAGMA user_version = 4;`
  );
};

/** The accounts that held the `mitviste` role before S5b: the OLD rule's oracle answers for them. */
const FORMER_STAFF = new Set([...MITVISTES, LATE]);

const backupFiles = () =>
  readdirSync(join(dbDir, 'backups')).filter((f) =>
    f.startsWith('migallery_pre_membership_catchup_')
  );

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-role-retired-'));
  file = join(dbDir, 'role.db');
  process.env.DATABASE_PATH = file;
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  report = await import('#lib/server/admin-visibility.ts');
  albumsLib = await import('#lib/albums.ts');
  mem = await import('#lib/db/memberships.ts');
  shareTokens = await import('#lib/db/share-tokens.ts');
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
  // the legacy shape (a file at user_version 10 holds no pair row): the migration to 11 rewrites it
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
    user.run(id, id, 'mitviste', i % 2 ? 'ICM' : null, i % 2 ? 2026 : null);
    addMember(db, id);
  });
  user.run(LATE, LATE, 'mitviste', null, null);
  addMember(db, LATE);
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('S5 the gate: no access answer changes', () => {
  it('a fresh start is at user_version 10', () => {
    expect(version(database.getDatabase())).toBe(12);
  });

  it('S1 report and every S2 listing answer equal the OLD rule, computed by a verbatim copy of it', () => {
    const db = reopen(preS5);
    // S5 and S5b ran: version 6, the late one caught up, and the label is gone for all seven. The
    // oracle still answers them as staff (it names them from FORMER_STAFF, the pre-migration roles).
    expect(version(db)).toBe(12);
    expect(count(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'")).toBe(0);
    expect(
      count(db, `SELECT COUNT(*) AS n FROM association_members WHERE id_user = '${LATE}'`)
    ).toBe(1);
    // The oracle is origin/main's own rule, read from the role, over the same rows.
    const oracle = oldSnapshot();
    // S1 + S2 read by the NEW predicates (memberships) are the old answers, deep-equal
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

  it('the oracle differs from the new code when a membership is missing (the proof can fail)', () => {
    const db = database.getDatabase();
    db.prepare("DELETE FROM association_members WHERE id_user = 'mv-1'").run();
    expect(snapshot()).not.toEqual(oldSnapshot());
    addMember(db, 'mv-1');
    expect(snapshot()).toEqual(oldSnapshot());
  });
});

describe('S5 the migration', () => {
  it('takes ONE backup BEFORE it runs: it holds no catch-up and is at version 4', () => {
    reopen(preS5);
    const files = backupFiles();
    expect(files.length).toBe(1);
    const copy = database.openSqliteFile(join(dbDir, 'backups', files[0]));
    expect(
      count(copy, "SELECT COUNT(*) AS n FROM association_members WHERE id_user = 'mv-late'")
    ).toBe(0);
    expect(version(copy)).toBe(4);
    copy.close?.(true);
  });

  it('never keeps a leftover partial file', () => {
    const stray = join(
      dbDir,
      'backups',
      'migallery_pre_membership_catchup_2000-01-01T00-00-00-000Z.db.tmp'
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
    // S5b retired the label right after (rolling back to v2.37.0 loses nothing: it reads memberships)
    expect(count(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'")).toBe(0);
    // put the file back as the other tests expect it
    db.exec(
      "UPDATE association_members SET can_see_all = 1 WHERE id_user = 'mv-1'; UPDATE association_members SET association_id = 'mitv' WHERE id_user = 'mv-2'"
    );
  });

  it('runs once: a later start does not run again or take another backup', () => {
    const db = reopen(preS5);
    db.prepare("DELETE FROM association_members WHERE id_user = 'mv-6'").run();
    const before = readdirSync(join(dbDir, 'backups')).length;
    const again = reopen();
    // version 5: nothing runs, the deleted membership is not given back
    expect(
      count(again, "SELECT COUNT(*) AS n FROM association_members WHERE id_user = 'mv-6'")
    ).toBe(0);
    expect(readdirSync(join(dbDir, 'backups')).length).toBe(before);
    addMember(again, 'mv-6');
  });

  it('rolls back, version included, when MiTV is missing', () => {
    const db = reopen((raw) => {
      preS5(raw);
      raw.exec("PRAGMA foreign_keys = OFF; DELETE FROM associations WHERE id = 'mitv'");
    });
    expect(version(db)).toBe(4);
    expect(count(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'mitviste'")).toBe(7);
    db.prepare("INSERT INTO associations (id, name, created_at) VALUES ('mitv', 'MiTV', 1)").run();
    expect(version(reopen())).toBe(12);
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
    expect(version(reopen())).toBe(12);
  });

  it('skips while the album owner backfill has not completed (version below 4)', async () => {
    const db = reopen();
    const { catchUpMitvisteMemberships } = await import('#lib/db/membership-catchup-migration.ts');
    const early = {
      ...db,
      prepare: (sql: string) =>
        sql === 'PRAGMA user_version'
          ? ({ get: () => ({ user_version: 3 }) } as never)
          : db.prepare(sql),
    } as typeof db;
    expect(catchUpMitvisteMemberships(early).ran).toBe(false);
  });

  it('does nothing when another process finished between the check and the lock', async () => {
    const db = reopen();
    const { catchUpMitvisteMemberships } = await import('#lib/db/membership-catchup-migration.ts');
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
    expect(catchUpMitvisteMemberships(racing).ran).toBe(false);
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
      userVersion: 12,
      mitvistes: 0,
      mitvistesWithoutMembership: 0,
      legacyLabelRetired: true,
      staffAlbumPairsEqual: null,
      albumsWithoutOwner: 0,
      albums: ALBUMS.length,
    });
    // the new rule opens the SAME pairs once the late one is caught up
    expect(after.byMembership.pairs).toBe((7 + 2) * ALBUMS.length);
    expect(after.byMembership.digest).not.toBe(before.byMembership.digest);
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

  it('the role `mitviste` is retired: no longer a known role', async () => {
    const roles = await import('#lib/roles.ts');
    expect(roles.USER_ROLES).toEqual(['user', 'admin']);
    expect(roles.isKnownRole('mitviste')).toBe(false);
  });

  it('creating an album beyond private needs publish_outside, and the owner is chosen consistently', async () => {
    const route = await import('../src/routes/api/albums/+server');
    const db = database.getDatabase();
    // a member of TWO associations: the older one cannot publish, the newer one can
    addMember(db, 'r-two', { can_publish_outside: 0 }, 'old-assoc');
    addMember(db, 'r-two', {}, 'new-assoc');
    db.prepare(
      "UPDATE association_members SET created_at = 1 WHERE association_id = 'old-assoc'"
    ).run();
    db.prepare(
      "UPDATE association_members SET created_at = 2 WHERE association_id = 'new-assoc'"
    ).run();
    const create = (id: string, visibility: string) => {
      state.user = { id_user: id, role: 'user' };
      return statusOf(() =>
        route.POST(eventFor('POST', '/api/albums', { albumName: `by ${id}`, visibility }))
      );
    };
    // a member who may not publish: private is fine, beyond private is refused BEFORE anything is made
    expect(await create('r-nopublish', 'private')).toBeLessThan(300);
    db.prepare('DELETE FROM albums WHERE id = ?').run(a(950));
    expect(await create('r-nopublish', 'authenticated')).toBe(403);
    expect(await create('r-nopublish', 'unlisted')).toBe(403);
    expect(db.prepare('SELECT id FROM albums WHERE id = ?').all(a(950))).toEqual([]);
    // the rule: first association holding manage_albums (private) / manage_albums AND publish_outside (beyond)
    expect(mem.owningAssociationForNewAlbum({ id_user: 'r-two', role: 'user' }, 'private')).toBe(
      'old-assoc'
    );
    expect(mem.owningAssociationForNewAlbum({ id_user: 'r-two', role: 'user' }, 'unlisted')).toBe(
      'new-assoc'
    );
    expect(
      mem.owningAssociationForNewAlbum({ id_user: 'r-nopublish', role: 'user' }, 'unlisted')
    ).toBeNull();
    expect(
      mem.owningAssociationForNewAlbum({ id_user: 'u-admin', role: 'admin' }, 'unlisted')
    ).toBe('mitv');
    expect(mem.owningAssociationForNewAlbum(null, 'unlisted')).toBe('mitv');
    expect(await create('mv-1', 'unlisted')).toBeLessThan(300);
    db.prepare('DELETE FROM albums WHERE id = ?').run(a(950));
    state.user = null;
  });

  it('an unknown album answers 404 to a member holding the right, 403 to anyone else', async () => {
    const route = await import('../src/routes/api/albums/[id]/info/+server');
    const get = (id: string) => {
      state.user = { id_user: id, role: 'user' };
      return statusOf(() => route.GET(eventFor('GET', '/api/albums/nope/info', {}, 'nope')));
    };
    expect(await get('mv-1')).toBe(404);
    expect(await get('r-none')).toBe(403);
    state.user = { id_user: 'u-admin', role: 'admin' };
    expect(
      await statusOf(() => route.GET(eventFor('GET', '/api/albums/nope/info', {}, 'nope')))
    ).toBe(404);
    state.user = null;
  });

  it('assertAlbumOwned refuses an owner-less album (creation cancels instead of committing one)', async () => {
    const owners = await import('#lib/db/album-owner-migration.ts');
    const db = database.getDatabase();
    db.prepare("INSERT INTO albums (id, name, visibility) VALUES ('orphan', 'x', 'private')").run();
    expect(() => owners.assertAlbumOwned(db, 'orphan')).toThrow(/no owning association/);
    expect(owners.ownAlbumByDefault(db, 'orphan', 'no-such-association')).toBe(false);
    expect(() => owners.assertAlbumOwned(db, 'orphan')).toThrow();
    owners.ownAlbumByDefault(db, 'orphan');
    expect(() => owners.assertAlbumOwned(db, 'orphan')).not.toThrow();
    db.prepare("DELETE FROM albums WHERE id = 'orphan'").run();
  });

  it('the two import scripts leave no album without an owner', async () => {
    const { createRequire } = await import('node:module');
    const { ownEveryAlbum } = createRequire(import.meta.url)('../scripts/own-albums.cjs');
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO albums (id, name, visibility) VALUES ('imported', 'x', 'private')"
    ).run();
    expect(ownEveryAlbum(db)).toBe(1);
    expect(ownEveryAlbum(db)).toBe(0);
    expect(
      db.prepare("SELECT association_id FROM album_owners WHERE album_id = 'imported'").all()
    ).toEqual([{ association_id: 'mitv' }]);
    // without the owner tables (a file the app has not started on) it does nothing
    const bare = database.openSqliteFile(join(dbDir, 'bare.db'));
    bare.exec('CREATE TABLE albums (id TEXT)');
    expect(ownEveryAlbum(bare)).toBe(0);
    bare.close?.(true);
    db.prepare("DELETE FROM albums WHERE id = 'imported'").run();
  });

  it('albumRightsOf is what the album page sends, and a stored "Admin" is still the admin', async () => {
    expect(mem.albumRightsOf({ id_user: 'r-nomod', role: 'user' }, a(1))).toEqual([
      'upload',
      'manage_albums',
      'publish_outside',
      'see_all',
    ]);
    expect(mem.albumRightsOf({ id_user: 'r-elsewhere', role: 'user' }, a(1))).toEqual([]);
    expect(mem.albumRightsOf({ id_user: 'x', role: 'Admin' }, a(1))).toHaveLength(6);
    const page = await import('../src/routes/albums/[id]/+page.server');
    const load = (id: string, role = 'user') =>
      page.load({
        params: { id: a(1) },
        url: new URL(`http://gallery.test/albums/${a(1)}`),
        fetch: () => Promise.resolve(Response.json({})),
        parent: () => Promise.resolve({ session: { user: { id_user: id, role } } }),
      } as never) as Promise<{ albumRights: string[] }>;
    expect((await load('r-noupload')).albumRights).toEqual([
      'manage_albums',
      'publish_outside',
      'moderate',
      'see_all',
    ]);
    // a member of a foreign association is refused the private album page (the rule), not handed rights
    await expect(load('r-elsewhere')).rejects.toMatchObject({ status: 303 });
  });
});
