/**
 * S4: the platform admin adds and removes association members (`/api/admin/associations/[id]/members`).
 * Against a throwaway SQLite file and the REAL route handlers: admin only (an association member, even a
 * manager, is refused), a rights upsert, refusals typed 404/400, every change audited,
 * and the admin page registered with its words in both languages.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';

let dbDir: string;
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let route: typeof import('../src/routes/api/admin/associations/[id]/members/+server');
let adminKey: string;
let writeKey: string;

function event(method: string, id: string, body: unknown, key = adminKey) {
  const url = new URL(`http://gallery.test/api/admin/associations/${id}/members`);
  return {
    request: new Request(url, {
      method,
      headers: { 'x-api-key': key, 'content-type': 'application/json' },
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

const member = (user: string) =>
  db
    .prepare("SELECT * FROM association_members WHERE association_id = 'mitv' AND id_user = ?")
    .get(user) as Record<string, number> | null;

async function statusOf(run: Response | Promise<Response>): Promise<number> {
  try {
    return (await run).status;
  } catch (thrown) {
    return (thrown as { status?: number }).status ?? 500;
  }
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-assoc-members-'));
  process.env.DATABASE_PATH = join(dbDir, 'members.db');
  db = (await import('#lib/db/database.ts')).getDatabase();
  const keys = await import('#lib/db/api-keys.ts');
  route = await import('../src/routes/api/admin/associations/[id]/members/+server');
  adminKey = keys.createApiKey('admin for tests', ['admin']).rawKey;
  writeKey = keys.createApiKey('writer for tests', ['write']).rawKey;
  db.prepare('INSERT INTO users (id_user, name, role) VALUES (?, ?, ?)').run(
    'u-a',
    'Alice',
    'user'
  );
  db.prepare('INSERT INTO users (id_user, name, role) VALUES (?, ?, ?)').run('u-b', 'Bob', 'user');
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('S4 platform admin manages association members', () => {
  it('refuses anything but the admin scope, and writes nothing', async () => {
    expect(await statusOf(route.POST(event('POST', 'mitv', { userId: 'u-a' }, writeKey)))).toBe(
      403
    );
    expect(member('u-a')).toBeNull();
  });

  it('adds a member with upload only by default, and can_manage_members stays off', async () => {
    const res = await route.POST(event('POST', 'mitv', { userId: 'u-a' }));
    expect(res.status).toBe(200);
    expect(member('u-a')).toMatchObject({
      can_upload: 1,
      can_manage_albums: 0,
      can_publish_outside: 0,
      can_moderate: 0,
      can_manage_members: 0,
      can_see_all: 0,
    });
  });

  it('changes the rights of an existing member and keeps the ones not stated', async () => {
    const res = await route.POST(
      event('POST', 'mitv', { userId: 'u-a', rights: { can_moderate: true, can_upload: false } })
    );
    expect(await res.json()).toMatchObject({ success: true, created: false });
    expect(member('u-a')).toMatchObject({ can_upload: 0, can_moderate: 1, can_see_all: 0 });
  });

  it('refuses an unknown association, an unknown user, a missing userId and bad rights', async () => {
    expect(await statusOf(route.POST(event('POST', 'nope', { userId: 'u-a' })))).toBe(404);
    expect(await statusOf(route.POST(event('POST', 'mitv', { userId: 'ghost' })))).toBe(404);
    expect(await statusOf(route.POST(event('POST', 'mitv', {})))).toBe(400);
    expect(await statusOf(route.POST(event('POST', 'mitv', 'not json')))).toBe(400);
    expect(
      await statusOf(
        route.POST(event('POST', 'mitv', { userId: 'u-b', rights: { can_upload: 'yes' } }))
      )
    ).toBe(400);
    expect(member('u-b')).toBeNull();
  });

  it('removes a member, refuses to remove a non-member, and the account survives', async () => {
    expect((await route.DELETE(event('DELETE', 'mitv', { userId: 'u-a' }))).status).toBe(200);
    expect(member('u-a')).toBeNull();
    expect(await statusOf(route.DELETE(event('DELETE', 'mitv', { userId: 'u-a' })))).toBe(404);
    expect(db.prepare("SELECT id_user FROM users WHERE id_user = 'u-a'").get()).toBeTruthy();
    expect(await statusOf(route.DELETE(event('DELETE', 'mitv', {})))).toBe(400);
  });

  it('audits every change', () => {
    const kinds = (
      db
        .prepare(
          "SELECT event_type FROM logs WHERE event_type LIKE 'association_member_%' ORDER BY id"
        )
        .all() as Array<{ event_type: string }>
    ).map((r) => r.event_type);
    expect(kinds).toEqual([
      'association_member_set',
      'association_member_set',
      'association_member_removed',
    ]);
  });
});

describe('S4 the associations admin page', () => {
  it('is registered under access, loads behind requireAdminPage, and has words in both languages', async () => {
    const { adminEntry } = await import('#lib/admin/admin-sections.ts');
    expect(adminEntry('associations').group).toBe('members');
    const server = readFileSync(
      join(import.meta.dirname, '../src/routes/admin/associations/+page.server.ts'),
      'utf-8'
    );
    expect(server).toContain('requireAdminPage');
    for (const lang of ['fr', 'en']) {
      const messages = JSON.parse(
        readFileSync(join(import.meta.dirname, `../messages/${lang}.json`), 'utf-8')
      ) as Record<string, string>;
      for (const key of ['adms_assoc_label', 'assoc_note', 'assoc_add', 'assoc_remove']) {
        expect(messages[key]).toBeTruthy();
      }
    }
  });
});

describe('creating an association (POST /api/admin/associations)', () => {
  let create: typeof import('../src/routes/api/admin/associations/+server');
  const post = (body: unknown, key = adminKey) => {
    const url = new URL('http://gallery.test/api/admin/associations');
    return create.POST({
      request: new Request(url, {
        method: 'POST',
        headers: { 'x-api-key': key, 'content-type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
      url,
      params: {},
      locals: {},
      cookies: { get: () => undefined },
      fetch,
      getClientAddress: () => '203.0.113.1',
    } as unknown as never);
  };
  const row = (id: string) =>
    db.prepare('SELECT id, name, city FROM associations WHERE id = ?').get(id) as {
      id: string;
      name: string;
      city: string;
    } | null;
  const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

  beforeAll(async () => {
    create = await import('../src/routes/api/admin/associations/+server');
  });

  it('refuses anything but the admin scope, and creates nothing', async () => {
    expect(await statusOf(post({ name: 'MiProd', campus: 'gardanne' }, writeKey))).toBe(403);
    expect(row('miprod')).toBeNull();
  });

  it('creates it with no member, its id from its name and its campus as the city', async () => {
    const res = await post({ name: '  MiProd ', campus: 'gardanne' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, id: 'miprod' });
    expect(row('miprod')).toEqual({ id: 'miprod', name: 'MiProd', city: 'gardanne' });
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM association_members WHERE association_id = 'miprod'")
        .get()
    ).toEqual({ n: 0 });
    // the campus the album code reads from it
    const { normaliseCampus } = await import('#lib/campus.ts');
    expect(normaliseCampus(row('miprod')?.city)).toBe('gardanne');
  });

  it('refuses a name already taken, by id or by name with another case, with 409', async () => {
    for (const name of ['MiProd', 'miprod', 'MIPROD', 'Mi-Prod', 'Mi  Prod', 'Mi TV']) {
      const res = await post({ name, campus: 'saint-etienne' });
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toBe('association-exists');
    }
    const res = await post({ name: 'MiTV', campus: 'saint-etienne' });
    expect(res.status).toBe(409);
  });

  it('refuses an empty, symbol-only or too long name, a bad campus and a non-JSON body', async () => {
    for (const name of ['', '   ', '!!!', 'x'.repeat(61), 42]) {
      const res = await post({ name, campus: 'gardanne' });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toBe('name-invalid');
    }
    const campus = await post({ name: 'BDE', campus: 'paris' });
    expect(campus.status).toBe(400);
    expect(await errorOf(campus)).toBe('campus-invalid');
    expect((await post('not json')).status).toBe(400);
    expect(row('bde')).toBeNull();
  });

  it('audits the creation, and the page has its words in both languages', () => {
    const audit = db
      .prepare("SELECT target_id, details FROM logs WHERE event_type = 'association_created'")
      .all() as Array<{ target_id: string; details: string }>;
    expect(audit).toHaveLength(1);
    expect(audit[0].target_id).toBe('miprod');
    expect(JSON.parse(audit[0].details)).toEqual({ name: 'MiProd', campus: 'gardanne' });
    for (const lang of ['fr', 'en']) {
      const messages = JSON.parse(
        readFileSync(join(import.meta.dirname, `../messages/${lang}.json`), 'utf-8')
      ) as Record<string, string>;
      for (const key of [
        'assoc_create_title',
        'assoc_create',
        'assoc_created',
        'assoc_create_exists',
        'assoc_create_name_invalid',
      ]) {
        expect(messages[key]).toBeTruthy();
      }
      expect(messages.assoc_create_name_invalid).toContain('{max}');
    }
  });
});
