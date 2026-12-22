/**
 * S6: the album list stays ONE list by school year; with two or more associations owning albums
 * the cards name their association and a filter (`?asso=`) appears. With ONE association (today's
 * production) the list is exactly what it was: no names, no chips, an `?asso=` ignored.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser } from './membership-helpers';

let dbDir: string;
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let load: typeof import('../src/routes/albums/+page.server').load;
let lib: typeof import('#lib/album-associations.ts');

type Data = {
  albums: Array<{ id: string; associations?: string[] }>;
  associations: Array<{ id: string; name: string }>;
  filter: string | null;
};

async function list(userId: string, search = '', role = 'user'): Promise<Data> {
  const user = { id_user: userId, role, rights: [] };
  const url = new URL(`http://gallery.test/albums${search}`);
  return (await load({
    parent: async () => ({ session: { user } }),
    url,
  } as never)) as unknown as Data;
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-album-filter-'));
  process.env.DATABASE_PATH = join(dbDir, 'filter.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  db = (await import('#lib/db/database.ts')).getDatabase();
  load = (await import('../src/routes/albums/+page.server')).load;
  lib = await import('#lib/album-associations.ts');
  db.prepare(
    "INSERT OR REPLACE INTO associations (id, name, created_at) VALUES ('mitv', 'MiTV', 1)"
  ).run();
  addUser(db, 'viewer');
  addMember(db, 'mitv-staff', {}, 'mitv');
  const album = db.prepare(
    'INSERT INTO albums (id, name, date, visibility, visible) VALUES (?, ?, ?, ?, ?)'
  );
  album.run('m1', 'Gala', '2026-05-01', 'authenticated', 1);
  album.run('m2', 'Rentree', '2026-09-20', 'authenticated', 1);
  const own = db.prepare(
    'INSERT INTO album_owners (album_id, association_id, created_at) VALUES (?, ?, 1)'
  );
  own.run('m1', 'mitv');
  own.run('m2', 'mitv');
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('one association: the list is unchanged', () => {
  it('sends no names, no chips, and ignores the filter in the address', async () => {
    for (const search of ['', '?asso=mitv', '?asso=nope']) {
      const data = await list('viewer', search);
      expect(data.albums.map((a) => a.id).sort()).toEqual(['m1', 'm2']);
      expect(data.associations).toEqual([]);
      expect(data.filter).toBeNull();
      expect(data.albums.every((a) => !('associations' in a))).toBe(true);
    }
  });
});

describe('two associations own albums', () => {
  beforeAll(() => {
    db.prepare(
      "INSERT INTO associations (id, name, created_at) VALUES ('miprod', 'MiProd', 1)"
    ).run();
    db.prepare(
      "INSERT INTO albums (id, name, date, visibility, visible) VALUES ('p1', 'Studio', '2026-10-01', 'authenticated', 1), ('p2', 'Hidden', '2026-10-02', 'authenticated', 0)"
    ).run();
    db.prepare(
      "INSERT INTO album_owners (album_id, association_id, created_at) VALUES ('p1', 'miprod', 1), ('p2', 'miprod', 1)"
    ).run();
  });

  it('keeps ONE list, names each card, and offers the two associations', async () => {
    const data = await list('viewer');
    expect(data.albums.map((a) => a.id).sort()).toEqual(['m1', 'm2', 'p1']);
    // by name: MiProd, then MiTV
    expect(data.associations.map((a) => a.id)).toEqual(['miprod', 'mitv']);
    expect(data.albums.find((a) => a.id === 'p1')?.associations).toEqual(['MiProd']);
    expect(data.albums.find((a) => a.id === 'm1')?.associations).toEqual(['MiTV']);
    expect(data.filter).toBeNull();
  });

  it('filters by association from the address, and ignores an unknown one', async () => {
    const prod = await list('viewer', '?asso=miprod');
    expect(prod.albums.map((a) => a.id)).toEqual(['p1']);
    expect(prod.filter).toBe('miprod');
    // the chips stay, so the member can switch back
    expect(prod.associations).toHaveLength(2);
    const unknown = await list('viewer', '?asso=nope');
    expect(unknown.albums).toHaveLength(3);
    expect(unknown.filter).toBeNull();
  });

  it('counts an association only through albums the viewer can see (hidden ones do not make a chip)', async () => {
    // a third association whose only album is hidden: a plain member sees no chip for it, its manager does
    db.prepare(
      "INSERT INTO associations (id, name, created_at) VALUES ('ghost', 'Ghost', 1)"
    ).run();
    db.prepare(
      "INSERT INTO albums (id, name, visibility, visible) VALUES ('g1', 'Secret', 'authenticated', 0)"
    ).run();
    db.prepare(
      "INSERT INTO album_owners (album_id, association_id, created_at) VALUES ('g1', 'ghost', 1)"
    ).run();
    const plain = await list('viewer');
    expect(plain.associations.map((a) => a.id)).not.toContain('ghost');
    addMember(db, 'ghost-staff', {}, 'ghost');
    const staff = await list('ghost-staff');
    expect(staff.associations.map((a) => a.id)).toContain('ghost');
    expect(staff.albums.map((a) => a.id)).toContain('g1');
  });
});

describe('the filter parser', () => {
  const two = [
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B' },
  ];
  it('accepts a known id only when there are two or more associations', () => {
    expect(lib.parseAssociationFilter('b', two)).toBe('b');
    expect(lib.parseAssociationFilter('c', two)).toBeNull();
    expect(lib.parseAssociationFilter(null, two)).toBeNull();
    expect(lib.parseAssociationFilter('a', [two[0]])).toBeNull();
  });
});

describe('the ONE chip row (S7): the association filter replaced the campus chips', () => {
  it('a co-owned album answers to each of its owners and names them all', async () => {
    db.prepare(
      "INSERT INTO albums (id, name, date, visibility, visible) VALUES ('co1', 'Joint', '2026-11-01', 'authenticated', 1)"
    ).run();
    db.prepare(
      "INSERT INTO album_owners (album_id, association_id, created_at) VALUES ('co1', 'mitv', 1), ('co1', 'miprod', 1)"
    ).run();
    const prod = await list('viewer', '?asso=miprod');
    expect(prod.albums.map((a) => a.id).sort()).toEqual(['co1', 'p1']);
    const tv = await list('viewer', '?asso=mitv');
    expect(tv.albums.map((a) => a.id)).toContain('co1');
    expect(tv.albums.find((a) => a.id === 'co1')?.associations).toEqual(['MiProd', 'MiTV']);
  });

  it('carries no campus data any more: no chips, no label, a ?campus= in the address is inert', async () => {
    const data = await list('viewer', '?campus=gardanne');
    expect(data).not.toHaveProperty('campuses');
    expect(data).not.toHaveProperty('campusFilter');
    expect(data.albums.every((a) => !('campuses' in a))).toBe(true);
    expect(data.albums.length).toBeGreaterThan(2);
  });
});
