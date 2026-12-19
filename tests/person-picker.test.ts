/**
 * The person picker: its shared rules (two letters, eight results, the grey line), the server search
 * behind it (`GET /api/admin/users/search`: who may call it, minimum length, limit, exclusions, the
 * fields returned) and the lists the admin sections build for it (association members, user tiles).
 * Real route handlers and loads against a throwaway SQLite file; only the session is faked.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser, TEAM_RIGHTS } from './membership-helpers';
import {
  PERSON_SEARCH_LIMIT,
  isSearchable,
  personLabel,
  personMeta,
  searchPeopleLocal,
} from '#lib/person-search.ts';
import { filterByUserFilter, parseUserFilter, userFilterCounts } from '#lib/admin/user-filter.ts';

const state = vi.hoisted(() => ({
  user: null as null | { id_user: string; role: string },
}));
vi.mock('#lib/server/auth.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/auth.ts')>()),
  getCurrentUser: () => state.user,
  requireAdminPage: () => ({ id_user: 'admin', role: 'admin' }),
}));

let dbDir: string;
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let route: typeof import('../src/routes/api/admin/users/search/+server');
let assocPage: typeof import('../src/routes/admin/associations/+page.server');
let usersPage: typeof import('../src/routes/admin/users/+page.server');
let adminKey: string;
let writeKey: string;

const as = (id: string | null, role = 'user') => {
  state.user = id ? { id_user: id, role } : null;
};

function search(query: string, headers: Record<string, string> = {}) {
  const url = new URL(`http://gallery.test/api/admin/users/search${query}`);
  return {
    request: new Request(url, { headers }),
    url,
    params: {},
    locals: {},
    cookies: { get: () => undefined },
    fetch,
    getClientAddress: () => '203.0.113.1',
  } as unknown as never;
}

async function call(
  query: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; users: Array<Record<string, unknown>> }> {
  try {
    const res = await route.GET(search(query, headers));
    const body = (await res.json()) as { users: Array<Record<string, unknown>> };
    return { status: res.status, users: body.users };
  } catch (thrown) {
    return { status: (thrown as { status?: number }).status ?? 500, users: [] };
  }
}

const ids = (r: { users: Array<Record<string, unknown>> }) => r.users.map((u) => u.id_user);

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-person-picker-'));
  process.env.DATABASE_PATH = join(dbDir, 'picker.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  db = (await import('#lib/db/database.ts')).getDatabase();
  route = await import('../src/routes/api/admin/users/search/+server');
  assocPage = await import('../src/routes/admin/associations/+page.server');
  usersPage = await import('../src/routes/admin/users/+page.server');
  const keys = await import('#lib/db/api-keys.ts');
  adminKey = keys.createApiKey('admin for tests', ['admin']).rawKey;
  writeKey = keys.createApiKey('writer for tests', ['write']).rawKey;
  addMember(db, 'mgr-a', { ...TEAM_RIGHTS, can_manage_members: 1 }, 'mitv');
  addMember(db, 'mgr-b', { ...TEAM_RIGHTS, can_manage_members: 1 }, 'miprod');
  addUser(db, 'plain');
  addUser(db, 'admin', 'admin');
  db.prepare(
    `INSERT INTO users (id_user, name, first_name, last_name, role, promo, formation, campus)
     VALUES ('jd', 'Jean Dupont', 'Jean', 'Dupont', 'user', 2027, 'ISMIN', 'gardanne')`
  ).run();
  db.prepare(
    "INSERT INTO users (id_user, name, role) VALUES ('pc', '100% Pure_Name', 'user')"
  ).run();
  for (let i = 0; i < 12; i++) {
    db.prepare("INSERT INTO users (id_user, name, role) VALUES (?, ?, 'user')").run(
      `zed-${String(i).padStart(2, '0')}`,
      `Zed ${String(i).padStart(2, '0')}`
    );
  }
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('the picker rules', () => {
  it('starts at two characters and shows the grey line promo, formation, campus', () => {
    expect(isSearchable('a')).toBe(false);
    expect(isSearchable(' a ')).toBe(false);
    expect(isSearchable('ab')).toBe(true);
    expect(
      personMeta({
        id_user: 'x',
        name: 'X',
        promo: 2027,
        formation: 'ISMIN',
        campus: 'gardanne',
      })
    ).toBe('2027 \u00b7 ISMIN \u00b7 Gardanne');
    expect(personMeta({ id_user: 'x', name: 'X' })).toBe('');
    expect(personLabel({ id_user: 'x', name: ' ', first_name: 'A', last_name: 'B' })).toBe('A B');
    expect(personLabel({ id_user: 'x', name: '' })).toBe('x');
  });

  it('searches a roster in memory: best match first, capped at 8, chosen people hidden', () => {
    const roster = Array.from({ length: 20 }, (_, i) => ({
      id_user: `u${i}`,
      name: `Martin ${i}`,
    }));
    expect(searchPeopleLocal(roster, 'm')).toEqual([]);
    expect(searchPeopleLocal(roster, 'martin')).toHaveLength(PERSON_SEARCH_LIMIT);
    const hidden = searchPeopleLocal(roster, 'martin', ['u0', 'u1']);
    expect(hidden.map((p) => p.id_user)).not.toContain('u0');
    expect(searchPeopleLocal(roster, 'martin 7')[0].id_user).toBe('u7');
  });
});

describe('GET /api/admin/users/search: who may call it', () => {
  it('refuses an anonymous caller (401) and a plain member (403)', async () => {
    as(null);
    expect((await call('?q=jean')).status).toBe(401);
    as('plain');
    expect((await call('?q=jean')).status).toBe(403);
  });

  it('lets the platform admin and an association manager in', async () => {
    as('admin', 'admin');
    expect(ids(await call('?q=jean'))).toEqual(['jd']);
    as('mgr-a');
    expect(ids(await call('?q=jean'))).toEqual(['jd']);
  });

  it('refuses a write key, accepts an admin key', async () => {
    as(null);
    expect((await call('?q=jean', { 'x-api-key': writeKey })).status).toBe(403);
    expect(ids(await call('?q=jean', { 'x-api-key': adminKey }))).toEqual(['jd']);
  });

  it('a manager may only ask for the members-to-add of an association they manage', async () => {
    as('mgr-a');
    expect((await call('?q=mgr&notInAssociation=miprod')).status).toBe(403);
    const own = await call('?q=mgr&notInAssociation=mitv');
    expect(own.status).toBe(200);
    expect(ids(own)).not.toContain('mgr-a');
    expect(ids(own)).toContain('mgr-b');
    as('admin', 'admin');
    expect(ids(await call('?q=mgr&notInAssociation=miprod'))).toEqual(['mgr-a']);
  });
});

describe('GET /api/admin/users/search: what it returns', () => {
  it('wants two characters and answers an empty list under that', async () => {
    as('admin', 'admin');
    expect((await call('?q=z')).users).toEqual([]);
    expect((await call('')).users).toEqual([]);
    expect((await call('?q=%20%20')).users).toEqual([]);
  });

  it('caps the list: 8 by default, the asked limit, never more than 20', async () => {
    as('admin', 'admin');
    expect((await call('?q=zed')).users).toHaveLength(8);
    expect((await call('?q=zed&limit=3')).users).toHaveLength(3);
    expect((await call('?q=zed&limit=500')).users).toHaveLength(12);
    expect((await call('?q=zed&limit=nope')).users).toHaveLength(8);
  });

  it('hides excluded ids', async () => {
    as('admin', 'admin');
    const r = await call('?q=zed&exclude=zed-00,zed-01&limit=20');
    expect(ids(r)).not.toContain('zed-00');
    expect(ids(r)).not.toContain('zed-01');
    expect(r.users).toHaveLength(10);
  });

  it('matches every word across first and last name, and treats wildcards as text', async () => {
    as('admin', 'admin');
    expect(ids(await call('?q=jean%20dup'))).toEqual(['jd']);
    expect(ids(await call('?q=dupont%20jean'))).toEqual(['jd']);
    expect(ids(await call('?q=%25%25'))).toEqual([]);
    expect(ids(await call('?q=100%25'))).toEqual(['pc']);
    expect(ids(await call('?q=pure_'))).toEqual(['pc']);
  });

  it('returns only the picker fields: no email, role or photo reference', async () => {
    as('admin', 'admin');
    const [hit] = (await call('?q=jean')).users;
    expect(Object.keys(hit).sort()).toEqual([
      'campus',
      'first_name',
      'formation',
      'id_user',
      'last_name',
      'name',
      'promo',
    ]);
  });
});

describe('the lists the admin sections feed the picker with', () => {
  it('association members: filtered, paged 50 a page, with the rights', async () => {
    const { listAssociationMembers } = await import('#lib/server/association-member-list.ts');
    for (let i = 0; i < 60; i++) {
      addMember(db, `bulk-${String(i).padStart(2, '0')}`, { can_upload: 1 }, 'big');
    }
    const first = listAssociationMembers(db, 'big', { q: '', page: 1 });
    expect(first.total).toBe(60);
    expect(first.rows).toHaveLength(50);
    expect(first.paging).toMatchObject({ page: 1, pages: 2, total: 60 });
    expect(listAssociationMembers(db, 'big', { q: '', page: 2 }).rows).toHaveLength(10);
    const some = listAssociationMembers(db, 'big', { q: 'bulk-07', page: 1 });
    // the search is typo-tolerant, so near names follow: the exact one comes first
    expect(some.rows[0].id_user).toBe('bulk-07');
    expect(some.rows.length).toBeLessThan(60);
    expect(some.total).toBe(60);
    expect(some.rows[0].can_upload).toBe(1);
  });

  it('the admin associations load carries tabs and one association, never the list of accounts', async () => {
    const load = (search: string) =>
      assocPage.load({
        locals: {},
        cookies: { get: () => undefined },
        url: new URL(`http://gallery.test/admin/associations${search}`),
      } as never) as unknown as {
        associations: Array<{ id: string; members: number; albums: number }>;
        current: { id: string } | null;
        members: unknown[];
        memberTotal: number;
        users?: unknown;
      };
    const big = load('?a=big');
    expect(big.users).toBeUndefined();
    expect(big.current?.id).toBe('big');
    expect(big.members).toHaveLength(50);
    expect(big.memberTotal).toBe(60);
    expect(big.associations.find((a) => a.id === 'big')).toMatchObject({ members: 60, albums: 0 });
    // an unknown association falls back to the first tab instead of an empty page
    expect(load('?a=nope').current?.id).toBe(big.associations[0].id);
  });

  it('user tiles: one predicate for the count and the rows', () => {
    const rows = [
      { id_user: 'a', role: 'admin' },
      { id_user: 'b', role: 'user' },
      { id_user: 'c', role: 'user' },
    ];
    const memberships = new Map([
      ['a', ['x']],
      ['b', ['x', 'y']],
    ]);
    expect(parseUserFilter('assoc:x')).toBe('assoc:x');
    expect(parseUserFilter('assoc:')).toBe('all');
    expect(parseUserFilter('nope')).toBe('all');
    const counts = userFilterCounts(rows, ['x', 'y'], memberships);
    expect(counts).toEqual({ all: 3, admin: 1, none: 1, byAssociation: { x: 2, y: 1 } });
    expect(filterByUserFilter(rows, 'none', memberships).map((r) => r.id_user)).toEqual(['c']);
    expect(filterByUserFilter(rows, 'assoc:x', memberships)).toHaveLength(counts.byAssociation.x);
  });

  it('the users load filters by tile, pages and counts the tiles', async () => {
    const load = (search: string) =>
      usersPage.load({
        locals: {},
        cookies: { get: () => undefined },
        url: new URL(`http://gallery.test/admin/users${search}`),
      } as never) as unknown as {
        users: Array<{ id_user: string }>;
        paging: { total: number };
        counts: { all: number; admin: number; none: number; byAssociation: Record<string, number> };
        associations: Array<{ id: string; count: number }>;
      };
    const everyone = load('');
    expect(everyone.counts.byAssociation.big).toBe(60);
    expect(everyone.associations.find((a) => a.id === 'big')?.count).toBe(60);
    expect(load('?f=assoc:big').paging.total).toBe(60);
    expect(load('?f=admin').users.map((u) => u.id_user)).toEqual(['admin']);
    const none = load('?f=none');
    expect(none.paging.total).toBe(everyone.counts.none);
    expect(none.users.map((u) => u.id_user)).not.toContain('mgr-a');
  });
});
