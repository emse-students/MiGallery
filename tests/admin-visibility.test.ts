/**
 * S1 `/admin/visibilite` and S2 `/admin/voir-en-tant-que` (slice F of the admin rework), both
 * READ ONLY. Against a throwaway SQLite file and the REAL album rule: the visibility report counts
 * what each album shows, the view-as simulation asks `explainAlbumAccess` per member (the listing
 * answer a member would get) and writes nothing - no log row, no session. The pages, with no DOM
 * environment here, are read as source: no form that posts, no fetch.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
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
let viewAs: typeof import('../src/routes/admin/voir-en-tant-que/+page.server');
let page: typeof import('../src/routes/admin/visibilite/+page.server');

const ctx = (u?: string) =>
  ({
    locals: {},
    cookies: { get: () => undefined },
    url: new URL(`http://gallery.test/admin/voir-en-tant-que${u ? `?u=${u}` : ''}`),
  }) as never;

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-admin-vis-'));
  process.env.DATABASE_PATH = join(dbDir, 'vis.db');
  db = (await import('#lib/db/database.ts')).getDatabase();
  report = await import('#lib/server/admin-visibility.ts');
  viewAs = await import('../src/routes/admin/voir-en-tant-que/+page.server');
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
  permission.run(PAIR, 'formation', 'InfoCom');
  permission.run(PAIR, 'promo', '2027');
  const user = db.prepare(
    'INSERT INTO users (id_user, name, role, formation, promo) VALUES (?, ?, ?, ?, ?)'
  );
  user.run('member-plain', 'Plain', 'user', null, null);
  user.run('member-named', 'Named', 'user', null, null);
  user.run('member-pair', 'Pair', 'user', 'InfoCom', 2027);
  user.run('member-halfpair', 'Half', 'user', 'InfoCom', 2026);
  user.run('staff', 'Staff', 'mitviste', null, null);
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
    expect(rows.get(PAIR)).toMatchObject({ namedFormations: 1, namedPromos: 1 });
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

  it('the page load hands the rows and the summary over', () => {
    const out = page.load(ctx() as never) as { rows: unknown[]; summary: { total: number } };
    expect(out.rows).toHaveLength(9);
    expect(out.summary.total).toBe(9);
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
    expect(describeAlbumReach({ ...base, visibility: 'private' }, 'fr').who).toContain("l'équipe");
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
    result: {
      unknown: boolean;
      rows?: Array<{ id: string; allowed: boolean; rule: string }>;
    } | null;
  };
  const run = (u?: string) => viewAs.load(ctx(u) as never) as unknown as Result;
  const allowed = (u: string) =>
    new Set(
      run(u)
        .result!.rows!.filter((r) => r.allowed)
        .map((r) => r.id)
    );

  it('lists the members to choose from and asks for nothing without a choice', () => {
    const out = run() as Result & { members: Array<{ id_user: string }> };
    expect(out.result).toBeNull();
    expect(out.members.map((m) => m.id_user)).toContain('member-plain');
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
    expect(run('visitor').result!.rows!.every((r) => r.rule.startsWith('denied'))).toBe(true);
    // an unlisted album with an old link still open is listed to every signed-in viewer first
    expect(
      run('staff').result!.rows!.every((r) => ['staff', 'legacy_listed'].includes(r.rule))
    ).toBe(true);
  });

  it('applies the visible flag of the real listing: an open album hidden from the lists says so', () => {
    type Row = { id: string; allowed: boolean; listed: boolean };
    const rows = (u: string) => run(u).result!.rows as unknown as Row[];
    const hidden = (u: string) => rows(u).find((r) => r.id === HIDDEN)!;
    expect(hidden('member-plain')).toMatchObject({ allowed: true, listed: false });
    expect(rows('member-plain').find((r) => r.id === OPEN)).toMatchObject({ listed: true });
    // the team sees every album in the real listing, hidden ones included
    expect(hidden('staff')).toMatchObject({ allowed: true, listed: true });
    expect(rows('visitor').every((r) => !r.listed)).toBe(true);
  });

  it('an unknown member is said to be unknown', () => {
    expect(run('nobody').result).toEqual({ unknown: true });
  });

  it('writes nothing: no log row, however many members are viewed', () => {
    const before = (db.prepare('SELECT COUNT(*) AS n FROM logs').get() as { n: number }).n;
    for (const u of ['member-plain', 'staff', 'visitor', 'nobody']) {
      run(u);
    }
    const after = (db.prepare('SELECT COUNT(*) AS n FROM logs').get() as { n: number }).n;
    expect(after).toBe(before);
  });
});

describe('both pages are read only', () => {
  const src = (dir: string) =>
    readFileSync(join(__dirname, `../src/routes/admin/${dir}/+page.svelte`), 'utf8');

  it('neither posts, fetches nor enhances a form', () => {
    for (const dir of ['visibilite', 'voir-en-tant-que']) {
      const text = src(dir);
      expect(text).not.toMatch(/fetch\(/);
      expect(text).not.toMatch(/method=["']post["']/i);
      expect(text).not.toContain('use:enhance');
    }
  });

  it('the picker is a GET form, and the page states that it is a simulation', () => {
    const text = src('voir-en-tant-que');
    expect(text).toContain('method="GET"');
    expect(text).toContain('data-testid="vet-readonly"');
    expect(text).toContain('/admin/login-as?u=');
    expect(text).toContain('data-testid="vet-hidden"');
  });

  it('the visibility page has no form at all', () => {
    expect(src('visibilite')).not.toContain('<form');
  });
});
