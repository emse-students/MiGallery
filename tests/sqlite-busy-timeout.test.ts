/**
 * Two connections to one SQLite file (the server's and a test's, a backup's, a second process's)
 * made a write that met the other's lock fail AT ONCE with "database is locked" - the flake of
 * tests/impersonation.test.ts. The cause is a connection opened with no busy timeout, so the fix is
 * on the connection: `openSqliteFile` and the test helper's handle both wait for the lock.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';

const dir = mkdtempSync(join(tmpdir(), 'migallery-busy-'));
afterAll(() => removeTempDir(dir));

describe('the SQLite connections wait for a lock instead of failing', () => {
  it('openSqliteFile sets a busy timeout', async () => {
    const database = await import('#lib/db/database.ts');
    const db = database.openSqliteFile(join(dir, 'a.db'));
    const row = db.prepare('PRAGMA busy_timeout').get() as { timeout: number };
    db.close?.(true);
    expect(row.timeout).toBe(database.SQLITE_BUSY_TIMEOUT_MS);
    expect(row.timeout).toBeGreaterThan(0);
  });

  it('a second connection with the timeout waits, and one without it fails at once', async () => {
    const database = await import('#lib/db/database.ts');
    const file = join(dir, 'b.db');
    const holder = database.openSqliteFile(file);
    holder.exec('CREATE TABLE t (a)');
    const { Database } = (await import('bun:sqlite')) as unknown as {
      Database: new (p: string) => { exec: (s: string) => void; close: () => void };
    };
    const bare = new Database(file); // what the test helper used to hand out
    holder.exec('BEGIN IMMEDIATE');
    const started = Date.now();
    expect(() => bare.exec('INSERT INTO t VALUES (1)')).toThrow(/locked/);
    expect(Date.now() - started).toBeLessThan(200);
    const waiting = new Database(file);
    waiting.exec('PRAGMA busy_timeout = 300');
    const waitStart = Date.now();
    expect(() => waiting.exec('INSERT INTO t VALUES (1)')).toThrow(/locked/);
    // it WAITED for the lock (the holder never released it here), instead of failing at once
    expect(Date.now() - waitStart).toBeGreaterThanOrEqual(250);
    holder.exec('ROLLBACK');
    bare.close();
    waiting.close();
    holder.close?.(true);
  });

  it('the test helper opens its handle with the same wait', () => {
    const helper = readFileSync(join(__dirname, 'test-helpers.ts'), 'utf8');
    expect(helper).toContain("handle.exec('PRAGMA busy_timeout = 5000')");
  });
});
