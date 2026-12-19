/**
 * The admin Logs page keys its rows by something unique.
 *
 * What it pins: `timestamp` has one-second resolution (`datetime('now')`), so two events logged in
 * the same second share it and Svelte throws `each_key_duplicate` when it is the `{#each}` key.
 * The load must hand the page a distinct `id` per row even when timestamps collide, and the page
 * must key on that id. There is no DOM environment here, so the template half is read as source.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';

vi.mock('#lib/server/auth.ts', () => ({ requireAdminPage: () => ({}) }));

let database: typeof import('#lib/db/database.ts');
let load: typeof import('../src/routes/admin/logs/+page.server').load;
let dbDir: string;

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-admin-logs-'));
  process.env.DATABASE_PATH = join(dbDir, 'logs.db');
  database = await import('#lib/db/database.ts');
  ({ load } = await import('../src/routes/admin/logs/+page.server'));
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

type LoadResult = {
  entries: { id: number; kind: string; actor: string | null; oldestId: number }[];
  nextCursor: number | null;
  trail: number[];
  page: number;
  actorName: string | null;
  people: Record<string, { name: string; role: string | null }>;
  albums: Record<string, string>;
};

const loadAt = async (query = '') =>
  (await load({
    locals: {},
    cookies: {},
    url: new URL(`http://localhost/admin/logs${query}`),
  } as never)) as unknown as LoadResult;

describe('admin logs page', () => {
  it('returns a distinct id per entry when several rows share a timestamp', async () => {
    const db = database.getDatabase();
    const add = db.prepare(
      "INSERT INTO logs (timestamp, event_type, details) VALUES ('2026-01-01 10:00:00', 'login', ?)"
    );
    add.run('a');
    add.run('b');
    add.run('c');

    const result = await loadAt();

    expect(result.entries.length).toBe(3);
    expect(new Set(result.entries.map((e) => e.id)).size).toBe(result.entries.length);
  });

  it('keys the entry loop on the id, never the timestamp', () => {
    const source = readFileSync(join(__dirname, '../src/routes/admin/logs/+page.svelte'), 'utf8');
    expect(source).toContain('{#each day.entries as entry (entry.id)}');
    expect(source).not.toMatch(/\{#each [^}]*\((entry|log)\.(timestamp|start|end)\)\}/);
  });

  it('names the actor and the album, and the covers filter keeps only cover changes', async () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO users (id_user, name, first_name, last_name, role) VALUES ('u-cover', 'vk', 'Victor', 'K', 'mitviste')"
    ).run();
    db.prepare("INSERT INTO albums (id, name) VALUES ('alb-cover', 'Perm Nauti')").run();
    const add = db.prepare(
      "INSERT INTO logs (timestamp, actor, event_type, target_type, target_id, details) VALUES ('2026-11-26 10:41:48', 'u-cover', 'update', 'album', 'alb-cover', ?)"
    );
    add.run(JSON.stringify({ action: 'set_cover', from: 'old', to: 'new' }));
    add.run(JSON.stringify({ changes: { name: ['Nauti', 'Perm Nauti'] } }));

    const result = await loadAt('?category=covers');

    expect(result.entries.map((e) => e.kind)).toEqual(['album_cover']);
    expect(result.people['u-cover']).toEqual({ name: 'Victor K', role: 'mitviste' });
    expect(result.albums['alb-cover']).toBe('Perm Nauti');
  });

  it('shows 50 entries a page and walks every older one through the cursor, none twice, none lost', async () => {
    const db = database.getDatabase();
    db.exec('DELETE FROM logs');
    const add = db.prepare(
      "INSERT INTO logs (timestamp, event_type, details) VALUES ('2026-02-01 10:00:00', 'login', ?)"
    );
    for (let i = 0; i < 120; i++) add.run(`n${i}`);

    const first = await loadAt();
    expect(first.entries).toHaveLength(50);
    expect(first.page).toBe(1);
    expect(first.nextCursor).not.toBeNull();

    const seen = new Set(first.entries.map((e) => e.id));
    let cursor = first.nextCursor;
    let trail = [0];
    let pages = 1;
    while (cursor !== null) {
      const next: LoadResult = await loadAt(`?before=${cursor}&trail=${trail.join(',')}`);
      expect(next.page).toBe(pages + 1);
      for (const e of next.entries) {
        expect(seen.has(e.id)).toBe(false);
        seen.add(e.id);
      }
      trail = [...trail, cursor];
      cursor = next.nextCursor;
      pages++;
    }
    expect(seen.size).toBe(120);
    expect(pages).toBe(3);
  });

  it('keeps a big upload whole as ONE entry on the page, however many rows it spans', async () => {
    const db = database.getDatabase();
    db.exec('DELETE FROM logs');
    db.prepare("INSERT INTO albums (id, name) VALUES ('alb-big', 'Gros upload')").run();
    const add = db.prepare(
      "INSERT INTO logs (timestamp, actor, event_type, target_type, target_id, details) VALUES ('2026-03-01 10:00:00', 'u-big', 'import', 'asset', ?, ?)"
    );
    for (let i = 0; i < 1500; i++) {
      add.run(`asset-${i}`, JSON.stringify({ albumId: 'alb-big', fileName: `p${i}.jpg` }));
    }
    const result = await loadAt();
    expect(result.entries.length).toBeLessThan(5);
    expect(result.entries.filter((e) => e.kind === 'upload')).toHaveLength(1);
  });

  it('names the actor of the filter, and a filter on nobody known is a warning, not a crash', async () => {
    const db = database.getDatabase();
    db.prepare(
      "INSERT OR IGNORE INTO users (id_user, name, first_name, last_name, role) VALUES ('u-pick', 'pk', 'Pia', 'K', 'user')"
    ).run();
    expect((await loadAt('?actor=u-pick')).actorName).toBe('Pia K');
    expect((await loadAt('?actor=ghost-actor-id')).actorName).toBe('ghost-ac');
  });

  it('filters the actor with the shared picker and pages with the shared cursor pager', () => {
    const source = readFileSync(join(__dirname, '../src/routes/admin/logs/+page.svelte'), 'utf8');
    expect(source).toContain('<PersonPicker');
    expect(source).toContain('<CursorPager');
    expect(source).toContain('<AdminSearch');
    expect(source).not.toContain('<select');
  });
});
