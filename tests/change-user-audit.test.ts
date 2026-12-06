/**
 * Starting and stopping an impersonation each write an audit row: the REAL account as the actor,
 * the account acted as as the target, and the caller's address. The handler is called as a function
 * against a throwaway SQLite file (the rules of who may start one are in tests/impersonation.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';

let dbDir: string;
let route: typeof import('../src/routes/api/change-user/+server');
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;

const SITE = 'https://gallery.test';

/** A POST of this site's own page, as the session `token` makes it. */
function post(token: string, body: unknown, headers: Record<string, string> = {}): RequestEvent {
  const url = new URL(`${SITE}/api/change-user`);
  return {
    request: new Request(url, {
      method: 'POST',
      headers: { origin: SITE, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
    url,
    cookies: { get: (name: string) => (name === 'migallery_session' ? token : undefined) },
    locals: {},
    getClientAddress: () => '203.0.113.9',
  } as unknown as RequestEvent;
}

const auditRows = () =>
  db
    .prepare(
      "SELECT actor, event_type, target_type, target_id, ip FROM logs WHERE event_type LIKE 'impersonation_%' ORDER BY id"
    )
    .all();

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-change-user-'));
  process.env.DATABASE_PATH = join(dbDir, 'change-user.db');
  db = (await import('#lib/db/database.ts')).getDatabase();
  route = await import('../src/routes/api/change-user/+server');
  db.prepare("INSERT INTO users (id_user, name, role) VALUES ('adm', 'adm', 'admin')").run();
  db.prepare("INSERT INTO users (id_user, name, role) VALUES ('tgt', 'tgt', 'user')").run();
  const now = Math.floor(Date.now() / 1000);
  db.prepare(
    'INSERT INTO sessions (token, id_user, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run('tok', 'adm', now, now + 3600);
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('login-as leaves a trace', () => {
  it('writes nothing for a refused start', async () => {
    const res = await route.POST(post('tok', { userId: 'nobody' }));
    expect(res.status).toBe(404);
    expect(auditRows()).toEqual([]);
  });

  it('writes a start row: the real account, the account acted as, and the address', async () => {
    const res = await route.POST(post('tok', { userId: 'tgt' }));
    expect(res.status).toBe(200);
    expect(auditRows()).toEqual([
      {
        actor: 'adm',
        event_type: 'impersonation_start',
        target_type: 'user',
        target_id: 'tgt',
        ip: '203.0.113.9',
      },
    ]);
  });

  it('writes a stop row naming the account that was acted as', async () => {
    const res = await route.POST(post('tok', { userId: null }));
    expect(res.status).toBe(200);
    expect(auditRows().at(-1)).toEqual({
      actor: 'adm',
      event_type: 'impersonation_stop',
      target_type: 'user',
      target_id: 'tgt',
      ip: '203.0.113.9',
    });
    expect(auditRows()).toHaveLength(2);
  });
});

describe('every end of an impersonation is audited', () => {
  const rows = () =>
    db
      .prepare(
        "SELECT actor, target_id, details FROM logs WHERE event_type = 'impersonation_stop' ORDER BY id"
      )
      .all() as Array<{ actor: string; target_id: string; details: string }>;
  const reasons = () => rows().map((r) => JSON.parse(r.details).reason);
  const session = (token: string, target: string | null, expires = 3600) => {
    const now = Math.floor(Date.now() / 1000);
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    db.prepare(
      'INSERT INTO sessions (token, id_user, impersonated_id_user, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
    ).run(token, 'adm', target, now - 10, now + expires);
  };

  it('a logout while impersonating writes the stop row, with the caller address', async () => {
    const before = rows().length;
    session('t-logout', 'tgt');
    const logout = await import('../src/routes/api/auth/logout/+server');
    try {
      logout.POST({
        cookies: {
          get: () => 't-logout',
          delete: () => undefined,
        },
        getClientAddress: () => '203.0.113.9',
      } as never);
    } catch {
      /* the redirect */
    }
    expect(rows().length).toBe(before + 1);
    expect(reasons().at(-1)).toBe('logout');
    expect(rows().at(-1)).toMatchObject({ actor: 'adm', target_id: 'tgt' });
    // A logout that was not impersonating writes none.
    session('t-plain', null);
    try {
      logout.POST({
        cookies: { get: () => 't-plain', delete: () => undefined },
        getClientAddress: () => '203.0.113.9',
      } as never);
    } catch {
      /* the redirect */
    }
    expect(rows().length).toBe(before + 1);
  });

  it('an impersonation still on when its session expires writes the stop row when the purge sees it', async () => {
    const { deleteExpiredSessions } = await import('#lib/db/sessions.ts');
    session('t-expired', 'tgt', -5);
    const before = rows().length;
    deleteExpiredSessions();
    expect(rows().length).toBe(before + 1);
    expect(reasons().at(-1)).toBe('session_expired');
  });

  it('the clearing by resolveSession writes it: target gone, actor demoted', async () => {
    const { resolveSession } = await import('#lib/db/sessions.ts');
    db.prepare("INSERT INTO users (id_user, name, role) VALUES ('ghost', 'ghost', 'user')").run();
    session('t-gone', 'ghost');
    db.prepare('PRAGMA foreign_keys = OFF').run();
    db.prepare("DELETE FROM users WHERE id_user = 'ghost'").run();
    db.prepare('PRAGMA foreign_keys = ON').run();
    const before = rows().length;
    resolveSession('t-gone');
    expect(reasons().at(-1)).toBe('target_gone');
    expect(rows().length).toBe(before + 1);

    db.prepare(
      "INSERT INTO users (id_user, name, role) VALUES ('lapsed', 'lapsed', 'admin')"
    ).run();
    const now = Math.floor(Date.now() / 1000);
    db.prepare(
      "INSERT INTO sessions (token, id_user, impersonated_id_user, created_at, expires_at) VALUES ('t-demoted', 'lapsed', 'tgt', ?, ?)"
    ).run(now, now + 3600);
    db.prepare("UPDATE users SET role = 'user' WHERE id_user = 'lapsed'").run();
    resolveSession('t-demoted');
    expect(reasons().at(-1)).toBe('actor_demoted');
    expect(rows().at(-1)).toMatchObject({ actor: 'lapsed', target_id: 'tgt' });
  });

  it('refuses a start whose audit row cannot be written, and changes no session', async () => {
    session('t-start', null);
    db.prepare('ALTER TABLE logs RENAME TO logs_away').run();
    try {
      const res = await route.POST(post('t-start', { userId: 'tgt' }));
      expect(res.status).toBe(500);
    } finally {
      db.prepare('ALTER TABLE logs_away RENAME TO logs').run();
    }
    const row = db
      .prepare("SELECT impersonated_id_user AS i FROM sessions WHERE token = 't-start'")
      .get() as { i: string | null };
    expect(row.i).toBeNull();
  });
});
