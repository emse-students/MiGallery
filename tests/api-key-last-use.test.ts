/**
 * A key's last use (slice B of the admin rework): `requireScope`'s key branch writes
 * `last_used_at` and `last_used_kind`, at most once an hour, the throttle read from the STORED
 * value (so it survives a restart and needs no timer); a refused call records nothing; and the
 * `api_usage` journal row targets the key's id, never a piece of its secret, for admin calls too.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));

const HOUR = 60 * 60 * 1000;
let dbDir: string;
let keys: typeof import('#lib/db/api-keys.ts');
let perms: typeof import('#lib/server/permissions.ts');
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;

function eventWith(key: string, method = 'GET', path = '/api/x') {
  const url = new URL(`http://gallery.test${path}`);
  return {
    request: new Request(url, { method, headers: { 'x-api-key': key } }),
    url,
    params: {},
    locals: {},
    cookies: { get: () => undefined },
    fetch,
    getClientAddress: () => '203.0.113.1',
  } as unknown as RequestEvent;
}

const use = (id: number) =>
  db.prepare('SELECT last_used_at, last_used_kind FROM api_keys WHERE id = ?').get(id) as {
    last_used_at: number | null;
    last_used_kind: string | null;
  };

async function statusOf(run: () => unknown): Promise<number> {
  try {
    await run();
    return 200;
  } catch (thrown) {
    return (thrown as { status?: number }).status ?? 500;
  }
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-key-use-'));
  process.env.DATABASE_PATH = join(dbDir, 'keys.db');
  db = (await import('#lib/db/database.ts')).getDatabase();
  keys = await import('#lib/db/api-keys.ts');
  perms = await import('#lib/server/permissions.ts');
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('recordKeyUse', () => {
  it('writes once, then nothing for an hour judged on the stored value, then writes again', () => {
    const { id } = keys.createApiKey('throttle', ['read']);
    expect(use(id)).toEqual({ last_used_at: null, last_used_kind: null });
    const t0 = 1_000_000_000_000;
    expect(keys.recordKeyUse(id, 'read', t0)).toBe(true);
    expect(keys.recordKeyUse(id, 'admin', t0 + HOUR - 1)).toBe(false);
    expect(use(id)).toEqual({ last_used_at: t0, last_used_kind: 'read' });
    expect(keys.recordKeyUse(id, 'admin', t0 + HOUR)).toBe(true);
    expect(use(id)).toEqual({ last_used_at: t0 + HOUR, last_used_kind: 'admin' });
  });

  it('is listed with the key', () => {
    const { id } = keys.createApiKey('listed', ['read']);
    keys.recordKeyUse(id, 'read', 5);
    const row = keys.listApiKeys().find((k) => k.id === id)!;
    expect(row.last_used_at).toBe(5);
    expect(row.last_used_kind).toBe('read');
  });
});

describe('requireScope', () => {
  it('records the use with the album scope as the kind, else the scope the route asked for', async () => {
    const preview = keys.createApiKey('p', ['read'], { albumScope: 'preview' });
    const plain = keys.createApiKey('r', ['read']);
    await perms.requireScope(eventWith(preview.rawKey), 'read', { allowScopedKey: true });
    await perms.requireScope(eventWith(plain.rawKey), 'read');
    expect(use(preview.id).last_used_kind).toBe('preview');
    expect(use(plain.id).last_used_kind).toBe('read');
    expect(use(plain.id).last_used_at).toBeGreaterThan(0);
  });

  it('writes nothing on the hot path inside the hour (read from the stored value)', async () => {
    const { id, rawKey } = keys.createApiKey('hot', ['read']);
    await perms.requireScope(eventWith(rawKey), 'read');
    const first = use(id).last_used_at;
    expect(first).toBeGreaterThan(0);
    // The statement itself is never even prepared: the decision is read from the stored value.
    const prepare = vi.spyOn(db, 'prepare');
    await perms.requireScope(eventWith(rawKey), 'read');
    const writes = prepare.mock.calls.filter(([sql]) => String(sql).includes('SET last_used_at'));
    prepare.mockRestore();
    expect(writes).toHaveLength(0);
    expect(use(id).last_used_at).toBe(first);
    // an hour later it is due again
    expect(keys.keyUseIsDue(first, first! + HOUR)).toBe(true);
    expect(keys.keyUseIsDue(first, first! + HOUR - 1)).toBe(false);
    expect(keys.keyUseIsDue(null)).toBe(true);
  });

  it('records nothing for a call it refuses', async () => {
    const scoped = keys.createApiKey('refused', ['read'], { albumScope: 'open' });
    expect(await statusOf(() => perms.requireScope(eventWith(scoped.rawKey), 'read'))).toBe(403);
    expect(use(scoped.id).last_used_at).toBeNull();
    const reader = keys.createApiKey('lacks', ['read']);
    expect(await statusOf(() => perms.requireScope(eventWith(reader.rawKey), 'admin'))).toBe(403);
    expect(use(reader.id).last_used_at).toBeNull();
  });

  it('journals an admin call and a write under the key id, never the secret prefix', async () => {
    const admin = keys.createApiKey('adm', ['admin']);
    await perms.requireScope(eventWith(admin.rawKey, 'GET', '/api/admin/thing'), 'admin');
    await perms.requireScope(eventWith(admin.rawKey, 'POST', '/api/thing'), 'write');
    await new Promise((r) => setTimeout(r, 20));
    const rows = db
      .prepare(
        "SELECT target_id, details FROM logs WHERE event_type = 'api_usage' AND target_id = ?"
      )
      .all(String(admin.id)) as Array<{ target_id: string; details: string }>;
    expect(rows).toHaveLength(2);
    const all = JSON.stringify(rows);
    expect(all).not.toContain(admin.rawKey.slice(0, 8));
    expect(all).toContain('/api/admin/thing');
  });

  it('does not journal a HEAD by a read key either', async () => {
    const reader = keys.createApiKey('head', ['read']);
    await perms.requireScope(eventWith(reader.rawKey, 'HEAD'), 'read');
    await new Promise((r) => setTimeout(r, 20));
    const n = db
      .prepare("SELECT COUNT(*) AS n FROM logs WHERE event_type = 'api_usage' AND target_id = ?")
      .get(String(reader.id)) as { n: number };
    expect(n.n).toBe(0);
  });

  it('does not journal a plain read by a read key', async () => {
    const reader = keys.createApiKey('quiet', ['read']);
    await perms.requireScope(eventWith(reader.rawKey), 'read');
    await new Promise((r) => setTimeout(r, 20));
    const n = db
      .prepare("SELECT COUNT(*) AS n FROM logs WHERE event_type = 'api_usage' AND target_id = ?")
      .get(String(reader.id)) as { n: number };
    expect(n.n).toBe(0);
  });
});
