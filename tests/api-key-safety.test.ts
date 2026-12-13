/**
 * The safety of the admin keys API (slice A of the admin rework): a rescope without a number of
 * days keeps the key's expiry (only an explicit null clears it), deleting a key leaves an audit
 * row, the list hides revoked keys and names each owner in words, and `create-api-key.cjs` bounds
 * an admin key to one day. Against a throwaway SQLite file and the REAL route handlers.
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

let dbDir: string;
let keys: typeof import('#lib/db/api-keys.ts');
let patchRoute: typeof import('../src/routes/api/admin/api-keys/[id]/+server');
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let adminKey: string;

function event(path: string, id: number, body?: unknown, method = 'PATCH') {
  const url = new URL(`http://gallery.test${path}`);
  return {
    request: new Request(url, {
      method,
      headers: { 'x-api-key': adminKey, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    url,
    params: { id: String(id) },
    locals: {},
    cookies: { get: () => undefined },
    fetch,
    getClientAddress: () => '203.0.113.1',
  } as unknown as RequestEvent;
}

const expiryOfKey = (id: number) =>
  (
    db.prepare('SELECT expires_at FROM api_keys WHERE id = ?').get(id) as {
      expires_at: number | null;
    }
  ).expires_at;

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-key-safety-'));
  process.env.DATABASE_PATH = join(dbDir, 'keys.db');
  db = (await import('#lib/db/database.ts')).getDatabase();
  keys = await import('#lib/db/api-keys.ts');
  patchRoute = await import('../src/routes/api/admin/api-keys/[id]/+server');
  adminKey = keys.createApiKey('admin for tests', ['admin']).rawKey;
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('PATCH keeps the expiry unless told otherwise', () => {
  it('keeps expires_at when no days are given, sets it for a number, clears it for null', async () => {
    const at = Date.now() + 5 * 86_400_000;
    const { id } = keys.createApiKey('kept', ['read'], { expiresAt: at });
    const patch = (body: unknown) =>
      patchRoute.PATCH(event(`/api/admin/api-keys/${id}`, id, body) as never);

    expect((await patch({ albumScope: 'open' })).status).toBe(200);
    expect(expiryOfKey(id)).toBe(at);

    expect((await patch({ albumScope: 'open', expiresInDays: 30 })).status).toBe(200);
    expect(expiryOfKey(id)).toBeGreaterThan(at);

    expect((await patch({ albumScope: 'open', expiresInDays: null })).status).toBe(200);
    expect(expiryOfKey(id)).toBeNull();
  });
});

describe('DELETE leaves an audit row', () => {
  it('writes a delete row naming the label and no secret, and 404s an unknown key', async () => {
    const { id, rawKey } = keys.createApiKey('to delete', ['read'], { albumScope: 'preview' });
    const res = await patchRoute.DELETE(
      event(`/api/admin/api-keys/${id}`, id, undefined, 'DELETE') as never
    );
    expect(res.status).toBe(200);
    const row = db
      .prepare(
        "SELECT details FROM logs WHERE event_type = 'delete' AND target_type = 'api_key' AND target_id = ?"
      )
      .get(String(id)) as { details: string } | undefined;
    expect(row).toBeDefined();
    expect(row!.details).toContain('to delete');
    expect(row!.details).not.toContain(rawKey);
    const again = await patchRoute.DELETE(
      event(`/api/admin/api-keys/${id}`, id, undefined, 'DELETE') as never
    );
    expect(again.status).toBe(404);
  });
});

describe('a revoked key', () => {
  it('can still be deleted, though the list hides it', async () => {
    const { id } = keys.createApiKey('revoked then deleted', ['read']);
    db.prepare('UPDATE api_keys SET revoked = 1 WHERE id = ?').run(id);
    expect(keys.listApiKeys().some((k) => k.id === id)).toBe(false);
    expect(keys.getApiKeyRow(id)?.id).toBe(id);
    const res = await patchRoute.DELETE(
      event(`/api/admin/api-keys/${id}`, id, undefined, 'DELETE') as never
    );
    expect(res.status).toBe(200);
    expect(keys.getApiKeyRow(id)).toBeUndefined();
  });
});

describe('the list', () => {
  it('hides revoked keys', () => {
    const { id } = keys.createApiKey('revoked soon', ['read']);
    expect(keys.listApiKeys().some((k) => k.id === id)).toBe(true);
    db.prepare('UPDATE api_keys SET revoked = 1 WHERE id = ?').run(id);
    expect(keys.listApiKeys().some((k) => k.id === id)).toBe(false);
  });

  it('names the owner in words: an account, a script, a key, a deleted account', () => {
    db.prepare('INSERT INTO users (id_user, name, first_name, last_name) VALUES (?, ?, ?, ?)').run(
      'owner-1',
      'login',
      'Ada',
      'Lovelace'
    );
    const named = keys.createApiKey('named', ['read'], { ownerId: 'owner-1' }).id;
    const script = keys.createApiKey('script', ['read']).id;
    const viaKey = keys.createApiKey('via key', ['read'], { ownerId: 'key:7' }).id;
    const gone = keys.createApiKey('gone', ['read'], { ownerId: 'nobody' }).id;
    const byId = new Map(keys.listApiKeys().map((k) => [k.id, k.owner_name]));
    expect(byId.get(named)).toBe('Ada Lovelace');
    expect(byId.get(script)).toBe('script, sans propriétaire');
    expect(byId.get(viaKey)).toBe('clé n°7');
    expect(byId.get(gone)).toBe('compte supprimé');
  });
});

describe('create-api-key.cjs arguments', () => {
  const cjs = () => import('../scripts/api-key-args.cjs').then((m) => m.default ?? m);
  const NOW = 1_000_000;

  it('bounds an admin key to one day by default, and leaves another key unbounded', async () => {
    const { parseKeyArgs } = await cjs();
    expect(parseKeyArgs(['ops', 'admin'], NOW).expiresAt).toBe(NOW + 86_400_000);
    expect(parseKeyArgs(['ops', 'read'], NOW).expiresAt).toBeNull();
  });

  it('takes a label and scopes by flag, a number of days, or "never"', async () => {
    const { parseKeyArgs } = await cjs();
    const a = parseKeyArgs(['--label', 'x', '--scopes', 'admin', '--expires-days', '7'], NOW);
    expect(a).toMatchObject({ label: 'x', scopes: 'admin', days: 7 });
    expect(parseKeyArgs(['x', 'read', '--expires-days=never'], NOW).expiresAt).toBeNull();
    expect(() => parseKeyArgs(['x', '--expires-days', '0'], NOW)).toThrow();
    expect(() => parseKeyArgs(['x', '--bogus', '1'], NOW)).toThrow();
  });

  it('refuses "never" and more than 30 days for an admin key', async () => {
    const { parseKeyArgs } = await cjs();
    expect(() => parseKeyArgs(['x', 'admin', '--expires-days', 'never'], NOW)).toThrow(/admin/);
    expect(() => parseKeyArgs(['x', 'admin', '--expires-days', '31'], NOW)).toThrow(/30 days/);
    expect(parseKeyArgs(['x', 'admin', '--expires-days', '30'], NOW).days).toBe(30);
    expect(parseKeyArgs(['x', 'read', '--expires-days', 'never'], NOW).expiresAt).toBeNull();
  });

  it('splits a flag on the first = only, and refuses a bad value, scope or extra word', async () => {
    const { parseKeyArgs } = await cjs();
    expect(parseKeyArgs(['--label=a=b'], NOW).label).toBe('a=b');
    expect(() => parseKeyArgs(['--label', '--scopes', 'read'], NOW)).toThrow();
    expect(() => parseKeyArgs(['x', 'reed'], NOW)).toThrow(/Unknown scope/);
    expect(() => parseKeyArgs(['x', 'read', 'stray'], NOW)).toThrow(/extra/);
  });
});
