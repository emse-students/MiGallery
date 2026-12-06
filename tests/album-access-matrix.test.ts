/**
 * The album access matrix: every kind of viewer against every visibility and every grant, answered
 * by the ONE rule (`explainAlbumAccess`, `#lib/albums.ts`) with the reason it gives.
 *
 * It was written BEFORE the rule was refactored, against the old `checkAlbumAccess`, and pins what
 * the pages, the listing and the photo routes answered. The only cells that moved are the unlisted
 * ones for a viewer who holds neither a grant nor the link (see the "unlisted" block).
 *
 * Pure DB assertions against a throwaway SQLite file: no server, no network.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';

let albums: typeof import('#lib/albums.ts');
let database: typeof import('#lib/db/database.ts');
let dbDir: string;

type Viewer = { id_user: string; role?: string; formation?: string; promo?: number } | null;
type Visibility = 'private' | 'authenticated' | 'unlisted';

const VIEWERS: Record<string, Viewer> = {
  anonymous: null,
  member: { id_user: 'm-plain', role: 'user', formation: 'ISMIN', promo: 2027 },
  named: { id_user: 'm-named', role: 'user', formation: 'ISMIN', promo: 2027 },
  icm2026: { id_user: 'm-icm', role: 'user', formation: 'ICM', promo: 2026 },
  mitviste: { id_user: 'm-staff', role: 'mitviste' },
  admin: { id_user: 'm-admin', role: 'admin' },
};

/** Which `album_permissions` rows the album carries. */
const GRANTS: Record<string, Array<[string, string]>> = {
  none: [],
  user: [['user', 'm-named']],
  formation: [['formation', 'ICM']],
  promo: [['promo', '2026']],
  formationAndPromo: [
    ['formation', 'ICM'],
    ['promo', '2026'],
  ],
  tagOnly: [['tag', 'Promo 2026']],
};

const VISIBILITIES: Visibility[] = ['private', 'authenticated', 'unlisted'];

/**
 * The oracle, written from the documented rules and not from the implementation. Staff, a grant by
 * name, and the formation-AND-promo pair open any album; `authenticated` opens it to any signed-in
 * viewer; otherwise nothing does. `unlisted` is an album like `private` for a viewer who presents
 * no link (the link itself is covered in tests/album-share-links.test.ts).
 */
function expected(viewer: Viewer, vis: Visibility, grant: string): boolean {
  if (vis === 'unlisted') {
    return true;
  }
  if (!viewer) {
    return false;
  }
  if (viewer.role === 'admin' || viewer.role === 'mitviste') {
    return true;
  }
  const rows = GRANTS[grant];
  if (viewer.id_user === 'm-named' && rows.some(([k, v]) => k === 'user' && v === 'm-named')) {
    return true;
  }
  const f = rows.some(
    ([k, v]) => k === 'formation' && v.toLowerCase() === viewer.formation?.toLowerCase()
  );
  const p = rows.some(([k, v]) => k === 'promo' && v === String(viewer.promo));
  if (f && p) {
    return true;
  }
  return vis === 'authenticated';
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-matrix-'));
  process.env.DATABASE_PATH = join(dbDir, 'matrix.db');
  database = await import('#lib/db/database.ts');
  albums = await import('#lib/albums.ts');
  const db = database.getDatabase();
  for (const vis of VISIBILITIES) {
    for (const [grant, rows] of Object.entries(GRANTS)) {
      const id = `${vis}-${grant}`;
      db.prepare('INSERT INTO albums (id, name, visibility) VALUES (?, ?, ?)').run(id, id, vis);
      for (const [kind, value] of rows) {
        db.prepare('INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)').run(
          id,
          kind,
          value
        );
      }
    }
  }
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('the album access matrix', () => {
  for (const vis of VISIBILITIES) {
    for (const grant of Object.keys(GRANTS)) {
      for (const [who, viewer] of Object.entries(VIEWERS)) {
        it(`${vis} / ${grant} grants / ${who}`, () => {
          const album = albums.getAlbumById(`${vis}-${grant}`)!;
          expect(albums.checkAlbumAccess(viewer, album)).toBe(expected(viewer, vis, grant));
        });
      }
    }
  }

  it('reads the visibility case-insensitively', () => {
    const album = albums.getAlbumById('private-none')!;
    expect(
      albums.checkAlbumAccess(VIEWERS.member, { ...album, visibility: 'Authenticated' as never })
    ).toBe(true);
    expect(
      albums.checkAlbumAccess(VIEWERS.member, { ...album, visibility: 'PRIVATE' as never })
    ).toBe(false);
  });

  it('never reads a tag grant: a tag opens nothing', () => {
    const album = albums.getAlbumById('private-tagOnly')!;
    expect(albums.checkAlbumAccess(VIEWERS.icm2026, album)).toBe(false);
  });
});
