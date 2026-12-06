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
