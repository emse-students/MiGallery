/**
 * S6: the "Mon association" page and its route. A member holding `manage_members` manages THEIR
 * association: the grant ceiling (only rights they hold), the last-manager guard, a non-manager
 * refused (route and page, 403), a manager of A unable to touch B, and one journal row per change,
 * shaped like the admin route's. Real handlers, a throwaway SQLite file, the session mocked.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser } from './membership-helpers';

const state = vi.hoisted(() => ({
  user: null as null | { id_user: string; role: string },
}));
vi.mock('#lib/server/auth.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/auth.ts')>()),
  getCurrentUser: () => state.user,
}));

let dbDir: string;
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let route: typeof import('../src/routes/api/associations/[id]/members/+server');
let page: typeof import('../src/routes/mon-association/+page.server');
let managers: typeof import('#lib/server/association-managers.ts');
let layout: typeof import('../src/routes/+layout.server');

function as(id: string | null, role = 'user') {
  state.user = id ? { id_user: id, role } : null;
}

function event(method: string, id: string, body: unknown, headers: Record<string, string> = {}) {
  const url = new URL(`http://gallery.test/api/associations/${id}/members`);
  return {
    request: new Request(url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    url,
    params: { id },
    locals: {},
    cookies: { get: () => undefined },
    fetch,
    getClientAddress: () => '203.0.113.1',
  } as unknown as never;
}

async function statusOf(run: Response | Promise<Response>): Promise<number> {
  try {
    return (await run).status;
  } catch (thrown) {
    return (thrown as { status?: number }).status ?? 500;
  }
}

const member = (assoc: string, user: string) =>
  db
    .prepare('SELECT * FROM association_members WHERE association_id = ? AND id_user = ?')
    .get(assoc, user) as Record<string, number> | null;

function pageEvent(search = '') {
  const url = new URL(`http://gallery.test/mon-association${search}`);
  return { locals: {}, cookies: { get: () => undefined }, url } as never;
}

async function pageStatus(search = ''): Promise<number | 'ok'> {
  try {
    await page.load(pageEvent(search));
    return 'ok';
  } catch (thrown) {
    return (thrown as { status?: number }).status ?? 500;
  }
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-assoc-managers-'));
  process.env.DATABASE_PATH = join(dbDir, 'managers.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  db = (await import('#lib/db/database.ts')).getDatabase();
  route = await import('../src/routes/api/associations/[id]/members/+server');
  page = await import('../src/routes/mon-association/+page.server');
  managers = await import('#lib/server/association-managers.ts');
  layout = await import('../src/routes/+layout.server');
  // Association A (mitv): a manager holding upload + manage_albums + manage_members, a second
  // manager, a plain member. Association B: its sole manager holding everything.
  const none = {
    can_upload: 0,
    can_manage_albums: 0,
    can_publish_outside: 0,
    can_moderate: 0,
    can_manage_members: 0,
    can_see_all: 0,
  };
  addMember(db, 'mgr-a', { ...none, can_upload: 1, can_manage_albums: 1, can_manage_members: 1 });
  addMember(db, 'mgr-a2', { ...none, can_upload: 1, can_manage_members: 1 });
  addMember(db, 'mgr-noup', { ...none, can_manage_members: 1 });
  addMember(db, 'member-a', { ...none, can_upload: 1 });
  addMember(
    db,
    'mgr-b',
    { ...none, can_upload: 1, can_moderate: 1, can_manage_members: 1 },
    'miprod'
  );
  addMember(db, 'mgr-both', { ...none, can_manage_members: 1 }, 'mitv');
  addMember(db, 'mgr-both', { ...none, can_manage_members: 1 }, 'miprod');
  addMember(db, 'mgr-see', { ...none, can_manage_members: 1, can_see_all: 1 });
  addUser(db, 'plain');
  addUser(db, 'Bruno Dupont');
  addUser(db, 'Alice Martin');
  db.prepare("UPDATE users SET name = 'Alice Martin' WHERE id_user = 'Alice Martin'").run();
  addUser(db, 'admin', 'admin');
  db.prepare(
    "INSERT INTO albums (id, name, date, visibility, visible) VALUES ('alb-a', 'Gala', '2026-05-01', 'authenticated', 1), ('alb-b', 'Studio', '2026-06-01', 'authenticated', 1), ('alb-priv', 'Bureau', '2026-05-02', 'private', 1), ('alb-hid', 'Brouillon', '2026-05-03', 'authenticated', 0)"
  ).run();
  db.prepare(
    "INSERT INTO album_owners (album_id, association_id, created_at) VALUES ('alb-a', 'mitv', 1), ('alb-b', 'miprod', 1), ('alb-priv', 'mitv', 1), ('alb-hid', 'mitv', 1)"
  ).run();
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('who may use the route', () => {
  it('refuses a non-manager member (403) and writes nothing', async () => {
    as('member-a');
    expect(await statusOf(route.POST(event('POST', 'mitv', { userId: 'plain' })))).toBe(403);
    expect(member('mitv', 'plain')).toBeNull();
    expect(await statusOf(route.DELETE(event('DELETE', 'mitv', { userId: 'mgr-a2' })))).toBe(403);
    expect(member('mitv', 'mgr-a2')).not.toBeNull();
  });

  it('refuses a signed-out caller (401) and a bare account (403)', async () => {
    as(null);
    expect(await statusOf(route.POST(event('POST', 'mitv', { userId: 'plain' })))).toBe(401);
    as('plain');
    expect(await statusOf(route.POST(event('POST', 'mitv', { userId: 'plain' })))).toBe(403);
  });

  it('refuses an API key even one with the admin scope: a key is no member', async () => {
    as(null);
    const keys = await import('#lib/db/api-keys.ts');
    const { rawKey } = keys.createApiKey('admin for tests', ['admin']);
    expect(
      await statusOf(
        route.POST(event('POST', 'mitv', { userId: 'plain' }, { 'x-api-key': rawKey }))
      )
    ).toBe(403);
    expect(member('mitv', 'plain')).toBeNull();
  });

  it('a manager of A cannot touch B, whatever the body says', async () => {
    as('mgr-a');
    expect(await statusOf(route.POST(event('POST', 'miprod', { userId: 'plain' })))).toBe(403);
    expect(await statusOf(route.DELETE(event('DELETE', 'miprod', { userId: 'mgr-b' })))).toBe(403);
    expect(member('miprod', 'plain')).toBeNull();
    expect(member('miprod', 'mgr-b')).not.toBeNull();
  });

  it('answers 400 for a missing userId and for rights that are not booleans', async () => {
    as('mgr-a');
    expect(await statusOf(route.POST(event('POST', 'mitv', {})))).toBe(400);
    expect(await statusOf(route.POST(event('POST', 'mitv', 'not json')))).toBe(400);
    expect(
      await statusOf(
        route.POST(event('POST', 'mitv', { userId: 'plain', rights: { can_upload: 'yes' } }))
      )
    ).toBe(400);
  });
});

describe('the grant ceiling', () => {
  it('adds a member with upload only by default and journals it like the admin route', async () => {
    as('mgr-a');
    const res = await route.POST(event('POST', 'mitv', { userId: 'plain' }));
    expect(await res.json()).toMatchObject({ success: true, created: true });
    expect(member('mitv', 'plain')).toMatchObject({
      can_upload: 1,
      can_manage_albums: 0,
      can_moderate: 0,
      can_manage_members: 0,
    });
    const row = db
      .prepare(
        "SELECT target_type, target_id, details FROM logs WHERE event_type = 'association_member_set' ORDER BY id DESC LIMIT 1"
      )
      .get() as { target_type: string; target_id: string; details: string };
    expect(row).toMatchObject({ target_type: 'association', target_id: 'mitv' });
    expect(JSON.parse(row.details)).toMatchObject({ userId: 'plain', created: true });
  });

  it('grants a right the manager holds and refuses one they do not (403, nothing written)', async () => {
    as('mgr-a');
    expect(
      (
        await route.POST(
          event('POST', 'mitv', { userId: 'plain', rights: { can_manage_albums: true } })
        )
      ).status
    ).toBe(200);
    expect(member('mitv', 'plain')?.can_manage_albums).toBe(1);
    for (const right of ['can_moderate', 'can_see_all', 'can_publish_outside']) {
      const res = await route.POST(
        event('POST', 'mitv', { userId: 'plain', rights: { [right]: true } })
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'ceiling' });
      expect(member('mitv', 'plain')?.[right]).toBe(0);
    }
  });

  it('refuses to REMOVE a right the manager does not hold, and keeps the ones the member already had', async () => {
    db.prepare(
      "UPDATE association_members SET can_moderate = 1 WHERE association_id = 'mitv' AND id_user = 'member-a'"
    ).run();
    as('mgr-a');
    expect(
      await statusOf(
        route.POST(event('POST', 'mitv', { userId: 'member-a', rights: { can_moderate: false } }))
      )
    ).toBe(403);
    // changing a right they DO hold leaves the moderate right that is above their ceiling alone
    expect(
      (
        await route.POST(
          event('POST', 'mitv', { userId: 'member-a', rights: { can_manage_albums: true } })
        )
      ).status
    ).toBe(200);
    expect(member('mitv', 'member-a')).toMatchObject({ can_moderate: 1, can_manage_albums: 1 });
  });

  it('cuts the default of a new member down to the ceiling (a manager without upload gives none)', async () => {
    as('mgr-noup');
    expect((await route.POST(event('POST', 'mitv', { userId: 'Alice Martin' }))).status).toBe(200);
    expect(member('mitv', 'Alice Martin')).toMatchObject({ can_upload: 0, can_manage_members: 0 });
    expect(
      await statusOf(
        route.POST(event('POST', 'mitv', { userId: 'Alice Martin', rights: { can_upload: true } }))
      )
    ).toBe(403);
  });

  it('answers one code for an unknown account, a non-member and an unknown association (no id oracle)', async () => {
    as('mgr-a');
    const answer = async (run: Response | Promise<Response>) => {
      const res = await run;
      return [res.status, await res.json()];
    };
    const invalid = [404, { error: 'invalid-target' }];
    expect(await answer(route.POST(event('POST', 'mitv', { userId: 'ghost' })))).toEqual(invalid);
    // DELETE: an account that does not exist and one that exists but is no member look the same
    expect(await answer(route.DELETE(event('DELETE', 'mitv', { userId: 'ghost' })))).toEqual(
      invalid
    );
    expect(await answer(route.DELETE(event('DELETE', 'mitv', { userId: 'Bruno Dupont' })))).toEqual(
      invalid
    );
    // an association the actor does not manage is refused BEFORE its existence is told
    expect(await statusOf(route.POST(event('POST', 'nowhere', { userId: 'plain' })))).toBe(403);
    expect(await statusOf(route.POST(event('POST', 'miprod', { userId: 'plain' })))).toBe(403);
  });

  it('refuses to REMOVE a member who holds a right above the ceiling (403), and removes one within it', async () => {
    // member-a holds moderate (set above), which mgr-a does not hold
    as('mgr-a');
    const res = await route.DELETE(event('DELETE', 'mitv', { userId: 'member-a' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'ceiling' });
    expect(member('mitv', 'member-a')).not.toBeNull();
    // a manager holding moderate too may remove them
    db.prepare(
      "UPDATE association_members SET can_moderate = 1 WHERE association_id = 'mitv' AND id_user = 'mgr-a2'"
    ).run();
    as('mgr-a2');
    expect(await statusOf(route.DELETE(event('DELETE', 'mitv', { userId: 'member-a' })))).toBe(403); // mgr-a2 lacks manage_albums
    db.prepare(
      "UPDATE association_members SET can_manage_albums = 1 WHERE association_id = 'mitv' AND id_user = 'mgr-a2'"
    ).run();
    expect((await route.DELETE(event('DELETE', 'mitv', { userId: 'member-a' }))).status).toBe(200);
    expect(member('mitv', 'member-a')).toBeNull();
    addMember(db, 'member-a', {
      can_upload: 1,
      can_manage_albums: 0,
      can_publish_outside: 0,
      can_moderate: 0,
      can_manage_members: 0,
      can_see_all: 0,
    });
  });
});

describe('the last-manager guard', () => {
  it('refuses to remove, or take manage_members from, the only manager (409), and lets a second one go', async () => {
    addMember(db, 'solo', { can_upload: 1, can_manage_members: 1 }, 'solo-assoc');
    addMember(db, 'solo-two', { can_upload: 1, can_manage_members: 0 }, 'solo-assoc');
    as('solo');
    const removed = await route.DELETE(event('DELETE', 'solo-assoc', { userId: 'solo' }));
    expect(removed.status).toBe(409);
    expect(await removed.json()).toEqual({ error: 'last-manager' });
    const demoted = await route.POST(
      event('POST', 'solo-assoc', { userId: 'solo', rights: { can_manage_members: false } })
    );
    expect(demoted.status).toBe(409);
    expect(member('solo-assoc', 'solo')?.can_manage_members).toBe(1);
    // a second manager makes both moves legal
    expect(
      (
        await route.POST(
          event('POST', 'solo-assoc', { userId: 'solo-two', rights: { can_manage_members: true } })
        )
      ).status
    ).toBe(200);
    expect(
      (
        await route.POST(
          event('POST', 'solo-assoc', { userId: 'solo', rights: { can_manage_members: false } })
        )
      ).status
    ).toBe(200);
    // ...and now solo-two is the last one: removing them is refused, from either side
    as('solo-two');
    expect(
      await statusOf(route.DELETE(event('DELETE', 'solo-assoc', { userId: 'solo-two' })))
    ).toBe(409);
    expect(member('solo-assoc', 'solo-two')?.can_manage_members).toBe(1);
  });

  it('removes a non-manager member and journals the removal', async () => {
    as('mgr-a');
    expect((await route.DELETE(event('DELETE', 'mitv', { userId: 'plain' }))).status).toBe(200);
    expect(member('mitv', 'plain')).toBeNull();
    expect(
      db
        .prepare(
          "SELECT 1 FROM logs WHERE event_type = 'association_member_removed' AND target_id = 'mitv'"
        )
        .get()
    ).toBeTruthy();
    expect(db.prepare("SELECT 1 FROM users WHERE id_user = 'plain'").get()).toBeTruthy();
  });
});

describe('the "Mon association" page', () => {
  it('sends a signed-out visitor to the login and refuses an account that manages none (403)', async () => {
    as(null);
    expect(await pageStatus()).toBe(303);
    as('member-a');
    expect(await pageStatus()).toBe(403);
    as('admin', 'admin');
    expect(await pageStatus()).toBe(403);
  });

  it('shows a manager their association only: its members, its albums, the ceiling', async () => {
    as('mgr-a');
    const data = (await page.load(pageEvent())) as unknown as {
      managed: Array<{ id: string }>;
      current: { id: string };
      members: Array<{ id_user: string }>;
      albums: Array<{ id: string }>;
      ceiling: Record<string, number>;
    };
    expect(data.managed.map((a) => a.id)).toEqual(['mitv']);
    expect(data.current.id).toBe('mitv');
    expect(data.members.map((m) => m.id_user)).toContain('member-a');
    expect(data.members.map((m) => m.id_user)).not.toContain('mgr-b');
    // private and hidden albums the manager cannot open are not even named
    expect(data.albums.map((a) => a.id)).toEqual(['alb-a']);
    expect(data.ceiling).toMatchObject({ can_upload: 1, can_manage_albums: 1, can_moderate: 0 });
  });

  it('a manager holding see_all gets the private and hidden albums too', async () => {
    as('mgr-see');
    const data = (await page.load(pageEvent())) as unknown as { albums: Array<{ id: string }> };
    expect(data.albums.map((a) => a.id).sort()).toEqual(['alb-a', 'alb-hid', 'alb-priv']);
  });

  it('never shows association B to a manager of A, even when asked for it by name', async () => {
    as('mgr-a');
    const data = (await page.load(pageEvent('?a=miprod'))) as unknown as {
      current: { id: string };
      albums: Array<{ id: string }>;
    };
    expect(data.current.id).toBe('mitv');
    expect(data.albums.map((a) => a.id)).toEqual(['alb-a']);
  });

  it('offers a switch between the associations of a manager of two', async () => {
    as('mgr-both');
    const mitv = (await page.load(pageEvent())) as unknown as {
      managed: unknown[];
      current: { id: string };
    };
    expect(mitv.managed).toHaveLength(2);
    const prod = (await page.load(pageEvent('?a=miprod'))) as unknown as {
      current: { id: string };
      albums: Array<{ id: string }>;
    };
    expect(prod.current.id).toBe('miprod');
    expect(prod.albums.map((a) => a.id)).toEqual(['alb-b']);
  });

  it('filters the members of the association by name and pages them; the load carries no account list', async () => {
    as('mgr-a');
    const load = async (search: string) =>
      (await page.load(pageEvent(search))) as unknown as {
        members: Array<{ id_user: string }>;
        memberTotal: number;
        paging: { total: number; page: number };
        candidates?: unknown;
        users?: unknown;
      };
    const all = await load('');
    expect(all.memberTotal).toBeGreaterThan(1);
    expect(all.paging.total).toBe(all.memberTotal);
    // the accounts to add come from the picker's endpoint, never from this load
    expect(all.candidates).toBeUndefined();
    expect(all.users).toBeUndefined();
    const some = await load('?q=member-a');
    expect(some.members.map((m) => m.id_user)).toEqual(['member-a']);
    expect(some.paging.total).toBe(1);
    expect(some.memberTotal).toBe(all.memberTotal);
    expect((await load('?q=zzzzzz')).members).toEqual([]);
  });
});

describe('the navigation entry', () => {
  it('is flagged for a member managing an association, and for nobody else', async () => {
    const flag = (id: string, role = 'user') => {
      state.user = { id_user: id, role };
      return Boolean(managers.managedAssociations(db, state.user).length);
    };
    expect(flag('mgr-a')).toBe(true);
    expect(flag('member-a')).toBe(false);
    expect(flag('admin', 'admin')).toBe(false);
    expect(layout.load).toBeTypeOf('function');
  });
});
