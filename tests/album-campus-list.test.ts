/**
 * The campus labels on the album list: cards carry them and chips (`?campus=`) appear ONLY when the
 * albums listed to the viewer span two or more campuses. The label opens nothing: a hidden or
 * private album stays out of the list whatever it is labelled.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addUser } from './membership-helpers';

let dbDir: string;
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let load: typeof import('../src/routes/albums/+page.server').load;

type Data = {
  albums: Array<{ id: string; campuses?: string[] }>;
  campuses: string[];
  campusFilter: string | null;
};

async function list(userId: string, search = ''): Promise<Data> {
  const user = { id_user: userId, role: 'user', rights: [] };
  return (await load({
    parent: async () => ({ session: { user } }),
    url: new URL(`http://gallery.test/albums${search}`),
  } as never)) as unknown as Data;
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-campus-list-'));
  process.env.DATABASE_PATH = join(dbDir, 'list.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  db = (await import('#lib/db/database.ts')).getDatabase();
  load = (await import('../src/routes/albums/+page.server')).load;
  db.prepare(
    "INSERT OR REPLACE INTO associations (id, name, created_at) VALUES ('mitv', 'MiTV', 1)"
  ).run();
  addUser(db, 'viewer');
  const album = db.prepare(
    'INSERT INTO albums (id, name, date, visibility, visible) VALUES (?, ?, ?, ?, ?)'
  );
  album.run('c1', 'Gala', '2026-05-01', 'authenticated', 1);
  album.run('c2', 'Gardanne day', '2026-06-01', 'authenticated', 1);
  album.run('c3', 'Both', '2026-07-01', 'authenticated', 1);
  album.run('c4', 'Hidden Gardanne', '2026-08-01', 'private', 1);
  const label = db.prepare('INSERT INTO album_campuses (album_id, campus) VALUES (?, ?)');
  label.run('c1', 'saint-etienne');
  label.run('c2', 'gardanne');
  label.run('c3', 'saint-etienne');
  label.run('c3', 'gardanne');
  label.run('c4', 'gardanne');
  const own = db.prepare(
    'INSERT INTO album_owners (album_id, association_id, created_at) VALUES (?, ?, 1)'
  );
  for (const id of ['c1', 'c2', 'c3', 'c4']) own.run(id, 'mitv');
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('the campus filter of /albums', () => {
  it('offers chips and labels the cards when the listed albums span two campuses', async () => {
    const data = await list('viewer');
    expect(data.campuses).toEqual(['saint-etienne', 'gardanne']);
    expect(data.albums.map((a) => a.id).sort()).toEqual(['c1', 'c2', 'c3']);
    expect(data.albums.find((a) => a.id === 'c3')?.campuses).toEqual(['saint-etienne', 'gardanne']);
  });

  it('filters by a campus, an album with both labels answering to each', async () => {
    expect((await list('viewer', '?campus=gardanne')).albums.map((a) => a.id).sort()).toEqual([
      'c2',
      'c3',
    ]);
    const se = await list('viewer', '?campus=saint-etienne');
    expect(se.albums.map((a) => a.id).sort()).toEqual(['c1', 'c3']);
    expect(se.campusFilter).toBe('saint-etienne');
  });

  it('ignores an unknown campus: the whole list shows', async () => {
    const data = await list('viewer', '?campus=lyon');
    expect(data.campusFilter).toBeNull();
    expect(data.albums).toHaveLength(3);
  });

  it('no chips and no labels when the listed albums are all one campus', async () => {
    db.prepare(
      "DELETE FROM album_campuses WHERE album_id IN ('c2', 'c3') AND campus = 'gardanne'"
    ).run();
    const data = await list('viewer');
    expect(data.campuses).toEqual([]);
    expect(data.albums.every((a) => a.campuses === undefined)).toBe(true);
    // ...and a campus filter in the address is ignored, not an empty list
    const filtered = await list('viewer', '?campus=gardanne');
    expect(filtered.campusFilter).toBeNull();
    expect(filtered.albums).toHaveLength(3);
  });

  it('the hidden album (private, labelled Gardanne) does not make the viewer see two campuses', async () => {
    // c4 is private: not listed, so it must not count toward the span either
    const data = await list('viewer');
    expect(data.albums.map((a) => a.id)).not.toContain('c4');
    expect(data.campuses).toEqual([]);
  });
});
