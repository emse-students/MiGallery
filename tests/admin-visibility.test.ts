/**
 * S1 `/admin/visibilite` and S2 the member page `/admin/users/<id>` ("view as", slice F of the
 * admin rework), both READ ONLY. Against a throwaway SQLite file and the REAL album rule: the visibility report counts
 * what each album shows, the view-as simulation asks `explainAlbumAccess` per member (the listing
 * answer a member would get) and writes nothing - no log row, no session. The pages, with no DOM
 * environment here, are read as source: no form that posts, no fetch.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, ownAllAlbums } from './membership-helpers';
import { describeAlbumReach, ruleText } from '#lib/admin/visibility-text.ts';

vi.mock('#lib/server/auth.ts', () => ({ requireAdminPage: () => ({}) }));

const a = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PRIVATE = a(1);
const OPEN = a(2);
const LINKED = a(3);
const LEGACY = a(4);
const NOLINK = a(5);
const BLANK = a(6);
const NAMED = a(7);
const HIDDEN = a(8);
const PAIR = a(9);

let dbDir: string;
let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
let report: typeof import('#lib/server/admin-visibility.ts');
let viewAs: typeof import('../src/routes/admin/users/[id]/+page.server');
let page: typeof import('../src/routes/admin/visibilite/+page.server');

const ctx = (query = '', id?: string) =>
  ({
    locals: {},
    cookies: { get: () => undefined },
    params: { id },
    url: new URL(`http://gallery.test/admin/${id ? `users/${id}` : 'visibilite'}${query}`),
  }) as never;

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-admin-vis-'));
  process.env.DATABASE_PATH = join(dbDir, 'vis.db');
  db = (await import('#lib/db/database.ts')).getDatabase();
  report = await import('#lib/server/admin-visibility.ts');
  viewAs = await import('../src/routes/admin/users/[id]/+page.server');
  page = await import('../src/routes/admin/visibilite/+page.server');
  const { createShareToken } = await import('#lib/db/share-tokens.ts');
  const album = db.prepare(
    'INSERT INTO albums (id, name, visibility, visible, legacy_link_open) VALUES (?, ?, ?, ?, ?)'
  );
  album.run(PRIVATE, 'private one', 'private', 1, 0);
  album.run(OPEN, 'open one', 'authenticated', 1, 0);
  album.run(LINKED, 'linked one', 'unlisted', 1, 0);
  album.run(LEGACY, 'legacy one', 'unlisted', 1, 1);
  album.run(NOLINK, 'no link one', 'unlisted', 1, 0);
  album.run(BLANK, 'blank one', '', 1, 0);
  album.run(NAMED, 'named one', 'private', 1, 0);
  album.run(HIDDEN, 'hidden one', 'authenticated', 0, 0);
  album.run(PAIR, 'pair one', 'private', 1, 0);
  createShareToken({ albumId: LINKED, createdBy: null });
  // an expired token and a revoked one do not count as links
  createShareToken({ albumId: NOLINK, createdBy: null, expiresAt: Date.now() - 1000 });
  const permission = db.prepare(
    'INSERT INTO album_permissions (album_id, kind, value) VALUES (?, ?, ?)'
  );
  permission.run(NAMED, 'user', 'member-named');
  permission.run(PAIR, 'pair', 'InfoCom|2027');
  const user = db.prepare(
    'INSERT INTO users (id_user, name, role, formation, promo) VALUES (?, ?, ?, ?, ?)'
  );
  user.run('member-plain', 'Plain', 'user', null, null);
  user.run('member-named', 'Named', 'user', null, null);
  user.run('member-pair', 'Pair', 'user', 'InfoCom', 2027);
  user.run('member-halfpair', 'Half', 'user', 'InfoCom', 2026);
  user.run('staff', 'Staff', 'user', null, null);
  // A former mitviste: an ordinary account holding the rights of the MiTV membership (S5).
  addMember(db, 'staff');
  ownAllAlbums(db);
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('S1 the visibility report', () => {
  it('shows each album with its visibility, links, legacy door and named people', () => {
    const rows = new Map(report.visibilityReport().map((r) => [r.id, r]));
    expect(rows.get(PRIVATE)).toMatchObject({ visibility: 'private', liveLinks: 0 });
    expect(rows.get(OPEN)).toMatchObject({ visibility: 'authenticated', listed: true });
    expect(rows.get(LINKED)).toMatchObject({
      visibility: 'unlisted',
      liveLinks: 1,
      legacyLink: false,
    });
    expect(rows.get(LEGACY)).toMatchObject({ legacyLink: true, liveLinks: 0 });
    expect(rows.get(NOLINK)).toMatchObject({ liveLinks: 0, legacyLink: false });
    expect(rows.get(BLANK)?.visibility).toBe('private');
    expect(rows.get(NAMED)).toMatchObject({ namedUsers: 1 });
    expect(rows.get(PAIR)).toMatchObject({ namedPairs: 1, namedFormations: 0, namedPromos: 0 });
    expect(rows.get(HIDDEN)?.listed).toBe(false);
  });

  it('counts the summary, including the old links to renew and the unlisted without a link', () => {
    const s = report.summarize(report.visibilityReport());
    expect(s).toEqual({
      total: 9,
      private: 4,
      authenticated: 2,
      unlisted: 3,
      legacyLinks: 1,
      unlistedWithoutLink: 1,
    });
  });

  type Out = {
    rows: Array<{ id: string }>;
    summary: { total: number; private: number };
    paging: { total: number };
    filter: string;
  };
  const load = (query = '') => page.load(ctx(query) as never) as unknown as Out;

  it('the page load hands one page of rows and the summary of ALL albums over', () => {
    const out = load();
    expect(out.rows).toHaveLength(9);
    expect(out.summary.total).toBe(9);
    expect(out.paging.total).toBe(9);
  });

  it('a tile is a filter: the rows are the ones the tile counts, the summary stays whole', () => {
    const out = load('?f=private');
    expect(out.filter).toBe('private');
    expect(out.rows).toHaveLength(out.summary.private);
    expect(out.summary.total).toBe(9);
    const legacy = load('?f=legacy');
    expect(legacy.rows.map((r) => r.id)).toEqual([LEGACY]);
    expect(load('?f=nolink').rows.map((r) => r.id)).toEqual([NOLINK]);
  });

  it('the search keeps the albums whose name matches, accents and case folded', () => {
    expect(load('?q=NAMED').rows.map((r) => r.id)).toEqual([NAMED]);
    expect(load('?q=zzzz').rows).toHaveLength(0);
    // a search and a tile combine
    expect(
      load('?q=one&f=authenticated')
        .rows.map((r) => r.id)
        .sort()
    ).toEqual([OPEN, HIDDEN].sort());
  });

  it('an unknown filter value shows every album', () => {
    expect(load('?f=bogus').rows).toHaveLength(9);
  });

  it('says who can open an album in plain words, and flags what to check', () => {
    const base = {
      liveLinks: 0,
      legacyLink: false,
      namedUsers: 0,
      namedFormations: 0,
      namedPromos: 0,
    };
    expect(describeAlbumReach({ ...base, visibility: 'authenticated' }, 'fr').who).toContain(
      'membres connectés'
    );
    expect(describeAlbumReach({ ...base, visibility: 'private' }, 'fr').who).toContain(
      'une association'
    );
    const legacy = describeAlbumReach({ ...base, visibility: 'unlisted', legacyLink: true }, 'fr');
    expect(legacy.flags.join('|')).toContain('ancien lien');
    const none = describeAlbumReach({ ...base, visibility: 'unlisted' }, 'fr');
    expect(none.flags.join('|')).toContain('Aucun lien actif');
    expect(
      describeAlbumReach({ ...base, visibility: 'unlisted', liveLinks: 1 }, 'fr').flags
    ).toEqual([]);
    expect(
      describeAlbumReach({ ...base, visibility: 'private', namedUsers: 2 }, 'fr').who
    ).toContain('2 membres nommés');
  });

  it('has a distinct sentence for every rule of the album rule', () => {
    const rules = [
      'share_token',
      'legacy_link',
      'legacy_listed',
      'staff',
      'user_grant',
      'formation_and_promo',
      'authenticated',
      'denied_anonymous',
      'denied_link_required',
      'denied_no_grant',
    ] as const;
    const texts = rules.map((r) => ruleText(r, 'fr'));
    expect(texts.every((t) => t.length > 5)).toBe(true);
    expect(new Set(texts).size).toBe(rules.length);
  });
});

describe('S2 view as, read only', () => {
  type Result = {
    member: { id: string; name: string } | null;
    rows: Array<{ id: string; allowed: boolean; rule: string }>;
    summary: { total: number; open: number };
    paging: { total: number };
  };
  const run = (u: string, query = '') => viewAs.load(ctx(query, u) as never) as unknown as Result;
  const allowed = (u: string) =>
    new Set(
      run(u)
        .rows.filter((r) => r.allowed)
        .map((r) => r.id)
    );

  it('names the member, or nobody for the visitor', () => {
    expect(run('member-plain').member).toMatchObject({ id: 'member-plain', name: 'Plain' });
    expect(run('visitor').member).toBeNull();
  });

  it('a plain member opens the albums open to the signed-in, not the private ones', () => {
    const ids = allowed('member-plain');
    expect(ids.has(OPEN)).toBe(true);
    expect(ids.has(HIDDEN)).toBe(true);
    expect(ids.has(PRIVATE)).toBe(false);
    expect(ids.has(LINKED)).toBe(false);
  });

  it('a named member opens that album, a pair needs both formation and promo', () => {
    expect(allowed('member-named').has(NAMED)).toBe(true);
    expect(allowed('member-pair').has(PAIR)).toBe(true);
    expect(allowed('member-halfpair').has(PAIR)).toBe(false);
    expect(allowed('member-plain').has(NAMED)).toBe(false);
  });

  it('the team opens everything, a visitor nothing; every row carries its rule', () => {
    expect(allowed('staff').size).toBe(9);
    expect(allowed('visitor').size).toBe(0);
    expect(run('visitor').rows.every((r) => r.rule.startsWith('denied'))).toBe(true);
    // an unlisted album with an old link still open is listed to every signed-in viewer first
    expect(run('staff').rows.every((r) => ['staff', 'legacy_listed'].includes(r.rule))).toBe(true);
  });

  it('applies the visible flag of the real listing: an open album hidden from the lists says so', () => {
    type Row = { id: string; allowed: boolean; listed: boolean };
    const rows = (u: string) => run(u).rows as unknown as Row[];
    const hidden = (u: string) => rows(u).find((r) => r.id === HIDDEN)!;
    expect(hidden('member-plain')).toMatchObject({ allowed: true, listed: false });
    expect(rows('member-plain').find((r) => r.id === OPEN)).toMatchObject({ listed: true });
    // the team sees every album in the real listing, hidden ones included
    expect(hidden('staff')).toMatchObject({ allowed: true, listed: true });
    expect(rows('visitor').every((r) => !r.listed)).toBe(true);
  });

  it('an unknown member is a soft "not found" answer, not a bare error nor an empty visitor page', () => {
    const out = run('nobody') as Result & { notFound: boolean };
    expect(out.notFound).toBe(true);
    expect(out.member).toBeNull();
    expect(out.rows).toEqual([]);
    expect((run('member-plain') as Result & { notFound: boolean }).notFound).toBe(false);
    expect((run('visitor') as Result & { notFound: boolean }).notFound).toBe(false);
  });

  it('the member page renders the not-found message with a link back to the list', () => {
    const page = readFileSync(
      join(__dirname, '../src/routes/admin/users/[id]/+page.svelte'),
      'utf8'
    );
    expect(page).toContain('data.notFound');
    expect(page).toContain('m.vet_unknown()');
    expect(page).toMatch(/data-testid="vet-unknown"[\s\S]*href="\/admin\/users"/);
  });

  it('the counts are over every album while the rows are one filtered page', () => {
    const all = run('member-plain');
    expect(all.summary.total).toBe(9);
    const closed = run('member-plain', '?show=closed');
    expect(closed.summary.total).toBe(9);
    expect(closed.rows.every((r) => !r.allowed)).toBe(true);
    expect(closed.rows).toHaveLength(all.summary.total - all.summary.open);
    expect(run('member-plain', '?q=named').rows.map((r) => r.id)).toEqual([NAMED]);
  });

  it('writes nothing: no log row, however many members are viewed', () => {
    const before = (db.prepare('SELECT COUNT(*) AS n FROM logs').get() as { n: number }).n;
    for (const u of ['member-plain', 'staff', 'visitor']) {
      run(u);
    }
    const after = (db.prepare('SELECT COUNT(*) AS n FROM logs').get() as { n: number }).n;
    expect(after).toBe(before);
  });
});

describe('both pages are read only', () => {
  const read = (file: string) => readFileSync(join(__dirname, `../${file}`), 'utf8');
  const src = (dir: string) => read(`src/routes/admin/${dir}/+page.svelte`);

  it('neither posts, fetches nor enhances a form', () => {
    for (const text of [
      src('visibilite'),
      src('users/[id]'),
      read('src/lib/components/AdminSearch.svelte'),
    ]) {
      expect(text).not.toMatch(/fetch\(/);
      expect(text).not.toMatch(/method=["']post["']/i);
      expect(text).not.toContain('use:enhance');
    }
  });

  it('the search box is a GET form, and the member page states that it is a simulation', () => {
    expect(read('src/lib/components/AdminSearch.svelte')).toContain('method="GET"');
    const text = src('users/[id]');
    // The simulation notice is information text: it rides in the page's (i) pill (the subtitle).
    expect(text).toContain('m.vet_readonly()');
    expect(text).toContain('/admin/login-as?u=');
    expect(text).toContain('data-testid="vet-hidden"');
  });

  it('the visibility page has no form of its own', () => {
    expect(src('visibilite')).not.toContain('<form');
  });
});

describe('the old "view as" address moved, for good', () => {
  it('redirects /admin/voir-en-tant-que?u=<id> to the member page, 308', async () => {
    const { GET } = await import('../src/routes/admin/voir-en-tant-que/+server');
    const go = (u: string) => {
      try {
        GET({ url: new URL(`http://gallery.test/admin/voir-en-tant-que${u}`) } as never);
      } catch (e) {
        return e as { status: number; location: string };
      }
      throw new Error('no redirect');
    };
    expect(go('?u=member-plain')).toMatchObject({
      status: 308,
      location: '/admin/users/member-plain',
    });
    expect(go('?u=a%20b').location).toBe('/admin/users/a%20b');
    expect(go('')).toMatchObject({ status: 308, location: '/admin/users' });
    // the trailing-slash address answers the same way
    const slash = (u: string) => {
      try {
        GET({ url: new URL(`http://gallery.test/admin/voir-en-tant-que/${u}`) } as never);
      } catch (e) {
        return e as { status: number; location: string };
      }
      throw new Error('no redirect');
    };
    expect(slash('')).toMatchObject({ status: 308, location: '/admin/users' });
    expect(slash('?u=member-plain')).toMatchObject({
      status: 308,
      location: '/admin/users/member-plain',
    });
  });
});
