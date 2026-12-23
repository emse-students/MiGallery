/**
 * The album access matrix: every kind of viewer against every visibility and every grant, answered
 * by the ONE rule (`explainAlbumAccess`, `#lib/albums.ts`) with the reason it gives.
 *
 * It was written BEFORE the rule was refactored, against the old `checkAlbumAccess`, and pinned
 * what the pages, the listing and the photo routes answered (commit "pin today's album access
 * matrix"). The only cells that moved are the unlisted ones for a viewer who holds neither a grant
 * nor the link: before, an unlisted album opened to everyone, a bare photo id included; now the
 * link is what opens it (the `oracle` below, its first branch).
 *
 * Pure DB assertions against a throwaway SQLite file: no server, no network.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, ownAlbum } from './membership-helpers';

let albums: typeof import('#lib/albums.ts');
let tokens: typeof import('#lib/db/share-tokens.ts');
let database: typeof import('#lib/db/database.ts');
let dbDir: string;

type Viewer = { id_user: string; role?: string; formation?: string; promo?: number } | null;
type Visibility = 'private' | 'authenticated' | 'unlisted';

const VIEWERS: Record<string, Viewer> = {
  anonymous: null,
  member: { id_user: 'm-plain', role: 'user', formation: 'ISMIN', promo: 2027 },
  named: { id_user: 'm-named', role: 'user', formation: 'ISMIN', promo: 2027 },
  icm2026: { id_user: 'm-icm', role: 'user', formation: 'ICM', promo: 2026 },
  // A former mitviste: an ordinary account holding the rights of the MiTV membership (S5).
  mitviste: { id_user: 'm-staff', role: 'user' },
  admin: { id_user: 'm-admin', role: 'admin' },
};

/** Which `album_permissions` rows the album carries. */
const GRANTS: Record<string, Array<[string, string]>> = {
  none: [],
  user: [['user', 'm-named']],
  // WHOLE formation / WHOLE promo rows: each opens on its own (one visibility question, v11)
  formation: [['formation_all', 'ICM']],
  promo: [['promo_all', '2026']],
  // a formation AND promo ROW: the one AND
  formationAndPromo: [['pair', 'ICM|2026']],
  pairOtherPromo: [['pair', 'ICM|2027']],
  // two rows are an OR: the ISMIN of any promo, or any formation of promo 2026
  rowsAreOr: [
    ['formation_all', 'ISMIN'],
    ['promo_all', '2026'],
  ],
  tagOnly: [['tag', 'Promo 2026']],
};

const VISIBILITIES: Visibility[] = ['private', 'authenticated', 'unlisted'];

/**
 * The oracle, written from the documented rules and not from the implementation. Staff, a grant by
 * name, a whole formation, a whole promo and a formation-AND-promo pair row open any album, each on its own; `authenticated` opens it to any signed-in
 * viewer; otherwise nothing does. `unlisted` is an album like `private` for a viewer who presents
 * no link (the link itself is covered below and in tests/album-share-links.test.ts).
 */
function expected(viewer: Viewer, vis: Visibility, grant: string): boolean {
  if (!viewer) {
    return false;
  }
  if (viewer.role === 'admin' || viewer.id_user === 'm-staff') {
    return true;
  }
  const rows = GRANTS[grant];
  if (viewer.id_user === 'm-named' && rows.some(([k, v]) => k === 'user' && v === 'm-named')) {
    return true;
  }
  const f = rows.some(
    ([k, v]) => k === 'formation_all' && v.toLowerCase() === viewer.formation?.toLowerCase()
  );
  const p = rows.some(([k, v]) => k === 'promo_all' && v === String(viewer.promo));
  const pair = rows.some(
    ([k, v]) =>
      k === 'pair' && v.toLowerCase() === `${viewer.formation}|${viewer.promo}`.toLowerCase()
  );
  if (f || p || pair) {
    return true;
  }
  return vis === 'authenticated';
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-matrix-'));
  process.env.DATABASE_PATH = join(dbDir, 'matrix.db');
  database = await import('#lib/db/database.ts');
  albums = await import('#lib/albums.ts');
  tokens = await import('#lib/db/share-tokens.ts');
  const db = database.getDatabase();
  addMember(db, 'm-staff');
  for (const vis of VISIBILITIES) {
    for (const [grant, rows] of Object.entries(GRANTS)) {
      const id = `${vis}-${grant}`;
      db.prepare('INSERT INTO albums (id, name, visibility) VALUES (?, ?, ?)').run(id, id, vis);
      ownAlbum(db, id);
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
          const answer = albums.explainAlbumAccess(viewer, album);
          expect(answer.allowed).toBe(expected(viewer, vis, grant));
          expect(albums.checkAlbumAccess(viewer, album)).toBe(answer.allowed);
          // Every answer names its rule, and an allowed answer never names a refusal.
          expect(answer.rule.startsWith('denied_')).toBe(!answer.allowed);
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

describe('the reason of an answer', () => {
  const ruleOf = (viewer: Viewer, id: string, credential = {}) =>
    albums.explainAlbumAccess(viewer, albums.getAlbumById(id)!, credential).rule;

  it('names the rule that opened the album, in order', () => {
    expect(ruleOf(VIEWERS.admin, 'private-none')).toBe('staff');
    expect(ruleOf(VIEWERS.mitviste, 'unlisted-none')).toBe('staff');
    expect(ruleOf(VIEWERS.named, 'private-user')).toBe('user_grant');
    expect(ruleOf(VIEWERS.icm2026, 'private-formationAndPromo')).toBe('formation_and_promo');
    expect(ruleOf(VIEWERS.icm2026, 'private-formation')).toBe('formation_grant');
    expect(ruleOf(VIEWERS.icm2026, 'private-promo')).toBe('promo_grant');
    expect(ruleOf(VIEWERS.member, 'private-rowsAreOr')).toBe('formation_grant');
    expect(ruleOf(VIEWERS.icm2026, 'private-rowsAreOr')).toBe('promo_grant');
    expect(ruleOf(VIEWERS.member, 'private-pairOtherPromo')).toBe('denied_no_grant');
    expect(ruleOf(VIEWERS.icm2026, 'private-pairOtherPromo')).toBe('denied_no_grant');
    expect(ruleOf(VIEWERS.member, 'authenticated-none')).toBe('authenticated');
  });

  it('names the refusal: no session, no grant, or an unlisted album without its link', () => {
    expect(ruleOf(null, 'private-none')).toBe('denied_anonymous');
    expect(ruleOf(VIEWERS.member, 'private-none')).toBe('denied_no_grant');
    expect(ruleOf(null, 'unlisted-none')).toBe('denied_link_required');
    expect(ruleOf(VIEWERS.member, 'unlisted-none')).toBe('denied_link_required');
  });

  it('opens an unlisted album to its live share token, for anyone', () => {
    const { token } = tokens.createShareToken({ albumId: 'unlisted-none', createdBy: null });
    expect(ruleOf(null, 'unlisted-none', { shareToken: token })).toBe('share_token');
    expect(ruleOf(VIEWERS.member, 'unlisted-none', { shareToken: token })).toBe('share_token');
    // The same token on another album is nothing.
    expect(ruleOf(null, 'unlisted-user', { shareToken: token })).toBe('denied_link_required');
    expect(ruleOf(null, 'private-none', { shareToken: token })).toBe('denied_anonymous');
  });

  it('opens an album made before tokens to its bare id until its link is rotated', () => {
    database
      .getDatabase()
      .prepare('UPDATE albums SET legacy_link_open = 1 WHERE id = ?')
      .run('unlisted-promo');
    expect(ruleOf(null, 'unlisted-promo', { namedInUrl: true })).toBe('legacy_link');
    expect(ruleOf(null, 'unlisted-promo')).toBe('denied_link_required');
    // Listed to a signed-in viewer as it always was; an anonymous viewer has no list.
    expect(ruleOf(VIEWERS.member, 'unlisted-promo', { listing: true })).toBe('legacy_listed');
    expect(ruleOf(null, 'unlisted-promo', { listing: true })).toBe('denied_link_required');
    tokens.createShareToken({ albumId: 'unlisted-promo', createdBy: null, rotate: true });
    expect(ruleOf(null, 'unlisted-promo', { namedInUrl: true })).toBe('denied_link_required');
    expect(ruleOf(VIEWERS.member, 'unlisted-promo', { listing: true })).toBe(
      'denied_link_required'
    );
  });
});

describe('the one default for a missing visibility', () => {
  it('reads a missing or blank visibility as private, for every reader', () => {
    expect(albums.DEFAULT_VISIBILITY).toBe('private');
    for (const visibility of [undefined, null, '', '   ']) {
      expect(albums.effectiveVisibility(visibility)).toBe('private');
      const answer = albums.explainAlbumAccess(VIEWERS.member, { id: 'x', visibility });
      expect(answer).toEqual({ allowed: false, rule: 'denied_no_grant' });
    }
  });

  it('a new database defaults an unstated visibility to private', () => {
    const db = database.getDatabase();
    db.prepare('INSERT INTO albums (id, name) VALUES (?, ?)').run('unstated', 'unstated');
    expect(albums.getAlbumById('unstated')!.visibility).toBe('private');
  });
});
