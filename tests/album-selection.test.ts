/**
 * The one visibility question (docs/wiki/albums-and-permissions.md, "One question"): the selection
 * rows, THE access rule over them (each row opens on its own, a pair is the one AND), and the
 * routes the editor and the wizard talk to (info -> PATCH round trip, POST, legacy fields).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser, ownAlbum } from './membership-helpers';
import { grantRule } from '#lib/album-rule.ts';
import {
  crossProductPairs,
  emptySelection,
  grantsToSelection,
  pairValue,
  parsePairValue,
  parseSelection,
  selectionRows,
  selectionToGrants,
  withCampusToggled,
  withPopulationRow,
  withoutRow,
  rowKey,
} from '#lib/album-selection.ts';

const state = vi.hoisted(() => ({ user: null as null | { id_user: string; role: string } }));
vi.mock('#lib/server/auth.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/auth.ts')>()),
  getCurrentUser: () => state.user,
}));
vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));

describe('the pure selection', () => {
  it('a pair value splits on the LAST bar: the promo is the tail', () => {
    expect(parsePairValue(pairValue('ISMIN', 2027))).toEqual({ formation: 'ISMIN', promo: '2027' });
    expect(parsePairValue('a|b|2027')).toEqual({ formation: 'a|b', promo: '2027' });
    expect(parsePairValue('nobar')).toBeNull();
    expect(parsePairValue('|2027')).toBeNull();
    expect(parsePairValue('ICM|')).toBeNull();
    // a promo is digits: text after the last bar is no pair
    expect(parsePairValue('ICM|abc')).toBeNull();
  });

  it('formations x promos is the cross product, as the API fields always meant', () => {
    expect(crossProductPairs(['ICM', 'ISMIN'], [2026, 2027])).toEqual([
      { formation: 'ICM', promo: 2026 },
      { formation: 'ICM', promo: 2027 },
      { formation: 'ISMIN', promo: 2026 },
      { formation: 'ISMIN', promo: 2027 },
    ]);
    expect(crossProductPairs(['ICM'], [])).toEqual([]);
  });

  it('rows round-trip through the stored rows, ordered and without duplicates', () => {
    const sel = {
      campuses: ['gardanne' as const, 'saint-etienne' as const],
      formations: ['ISMIN', 'ICM', 'ICM'],
      promos: [2027, 2024],
      pairs: [
        { formation: 'ISMIN', promo: 2027 },
        { formation: 'ICM', promo: 2026 },
      ],
      users: ['u1', 'u1'],
    };
    const back = grantsToSelection(selectionToGrants(sel));
    expect(back).toEqual({
      campuses: ['saint-etienne', 'gardanne'],
      formations: ['ICM', 'ISMIN'],
      promos: [2024, 2027],
      pairs: [
        { formation: 'ICM', promo: 2026 },
        { formation: 'ISMIN', promo: 2027 },
      ],
      users: ['u1'],
    });
    // tags and unknown kinds are never a row
    expect(
      grantsToSelection([
        { kind: 'tag', value: 'x' },
        { kind: 'zzz', value: 'y' },
      ])
    ).toEqual(emptySelection());
  });

  it('the add-a-row form: both = a pair, one alone = the whole formation or promo, none = nothing', () => {
    const none = emptySelection();
    expect(withPopulationRow(none, 'ISMIN', 2027).pairs).toEqual([
      { formation: 'ISMIN', promo: 2027 },
    ]);
    expect(withPopulationRow(none, 'ICM', null).formations).toEqual(['ICM']);
    expect(withPopulationRow(none, null, 2024).promos).toEqual([2024]);
    expect(withPopulationRow(none, ' ', null)).toBe(none);
    expect(withPopulationRow(none, null, null)).toBe(none);
  });

  it('rows can be listed, keyed and removed one by one', () => {
    let sel = withPopulationRow(emptySelection(), 'ISMIN', 2027);
    sel = withPopulationRow(sel, 'ICM', null);
    sel = withCampusToggled(sel, 'gardanne');
    const rows = selectionRows(sel);
    expect(rows.map(rowKey)).toEqual(['campus:gardanne', 'formation:ICM', 'pair:ISMIN|2027']);
    expect(selectionRows(withoutRow(sel, rows[1])).map(rowKey)).toEqual([
      'campus:gardanne',
      'pair:ISMIN|2027',
    ]);
    expect(withCampusToggled(sel, 'gardanne').campuses).toEqual([]);
  });

  it('parseSelection refuses a malformed body and repairs nothing silently', () => {
    expect(parseSelection({})).toEqual(emptySelection());
    expect(parseSelection(null)).toBeNull();
    expect(parseSelection([])).toBeNull();
    expect(parseSelection({ campuses: ['paris'] })).toBeNull();
    expect(parseSelection({ formations: [''] })).toBeNull();
    expect(parseSelection({ promos: ['abc'] })).toBeNull();
    expect(parseSelection({ pairs: [{ formation: 'ICM' }] })).toBeNull();
    expect(parseSelection({ users: [' '] })).toBeNull();
    expect(parseSelection({ promos: 2027 })).toBeNull();
    expect(
      parseSelection({
        formations: ['ICM '],
        promos: ['2027'],
        pairs: [{ formation: 'ISMIN', promo: 2027 }],
      })
    ).toMatchObject({
      formations: ['ICM'],
      promos: [2027],
      pairs: [{ formation: 'ISMIN', promo: 2027 }],
    });
  });
});

describe('the access rule over rows: each row opens on its own, a pair is the one AND', () => {
  const ismin27 = { id_user: 'a', formation: 'ISMIN', promo: 2027 };
  const ismin26 = { id_user: 'b', formation: 'ISMIN', promo: 2026 };
  const icm27 = { id_user: 'c', formation: 'ICM', promo: 2027 };
  const gardanne = { id_user: 'd', formation: 'FISA', promo: 2020, campus: 'gardanne' };
  const nobody = { id_user: 'e' };
  const ask = (viewer: object, rows: Array<[string, string]>) =>
    grantRule(
      viewer as never,
      'private',
      false,
      rows.map(([kind, value]) => ({ kind, value }))
    );

  it('a pair needs the formation AND the promo', () => {
    const rows: Array<[string, string]> = [['pair', 'ISMIN|2027']];
    expect(ask(ismin27, rows)).toEqual({ allowed: true, rule: 'formation_and_promo' });
    expect(ask(ismin26, rows).allowed).toBe(false);
    expect(ask(icm27, rows).allowed).toBe(false);
    expect(ask(nobody, rows).allowed).toBe(false);
  });

  it('a formation alone opens the whole formation, a promo alone the whole promo', () => {
    expect(ask(ismin26, [['formation_all', 'ISMIN']])).toEqual({
      allowed: true,
      rule: 'formation_grant',
    });
    expect(ask(icm27, [['formation_all', 'ISMIN']]).allowed).toBe(false);
    expect(ask(icm27, [['promo_all', '2027']])).toEqual({ allowed: true, rule: 'promo_grant' });
    expect(ask(ismin26, [['promo_all', '2027']]).allowed).toBe(false);
  });

  it('rows are OR-ed: a person matching ANY one row opens it', () => {
    const rows: Array<[string, string]> = [
      ['pair', 'ISMIN|2027'],
      ['formation_all', 'ICM'],
      ['campus', 'gardanne'],
      ['user', 'e'],
    ];
    expect(ask(ismin27, rows).allowed).toBe(true);
    expect(ask(icm27, rows).rule).toBe('formation_grant');
    expect(ask(gardanne, rows).rule).toBe('campus_grant');
    expect(ask(nobody, rows).rule).toBe('user_grant');
    expect(ask(ismin26, rows).allowed).toBe(false);
  });

  it('an empty selection opens nobody: the album is private to its owners', () => {
    for (const v of [ismin27, icm27, gardanne, nobody]) {
      expect(ask(v, [])).toEqual({ allowed: false, rule: 'denied_no_grant' });
    }
  });

  it('a stored formation is compared lower-cased and ASCII-only, in whole and in pairs', () => {
    expect(
      ask({ id_user: 'x', formation: 'icm', promo: 2026 }, [['pair', 'ICM|2026']]).allowed
    ).toBe(true);
    expect(
      ask({ id_user: 'x', formation: 'icm', promo: 2026 }, [['formation_all', 'ICM']]).allowed
    ).toBe(true);
    expect(
      ask({ id_user: 'x', formation: 'école', promo: 2026 }, [['formation_all', 'École']]).allowed
    ).toBe(false);
  });

  it('a person with no formation or no promo matches no formation, promo or pair row', () => {
    expect(
      ask({ id_user: 'x', formation: null, promo: 2027 }, [['formation_all', 'ICM']]).allowed
    ).toBe(false);
    expect(
      ask({ id_user: 'x', formation: 'ICM', promo: null }, [['promo_all', '2027']]).allowed
    ).toBe(false);
    expect(
      ask({ id_user: 'x', formation: 'ICM', promo: null }, [['pair', 'ICM|2027']]).allowed
    ).toBe(false);
  });

  it('authenticated still opens to everyone signed in, rows or not', () => {
    expect(grantRule(nobody as never, 'authenticated', false, []).rule).toBe('authenticated');
  });
});

describe('the routes the editor and the wizard talk to', () => {
  let dbDir: string;
  let database: typeof import('#lib/db/database.ts');
  let albumRoute: typeof import('../src/routes/api/albums/[id]/+server');
  let infoRoute: typeof import('../src/routes/api/albums/[id]/info/+server');
  let listRoute: typeof import('../src/routes/api/albums/+server');
  const a = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let next = 900;

  function event(method: string, path: string, id: string | null, body?: unknown): never {
    const url = new URL(`http://gallery.test${path}`);
    const newId = a(next++);
    return {
      request: new Request(url, {
        method,
        ...(body === undefined
          ? {}
          : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
      }),
      url,
      params: id ? { id } : {},
      locals: {},
      cookies: { get: () => undefined },
      fetch: () => Promise.resolve(Response.json({ id: newId })),
      getClientAddress: () => '203.0.113.1',
    } as never;
  }
  async function call<T>(fn: () => Response | Promise<Response>) {
    try {
      const res = await fn();
      return { status: res.status, body: (await res.json()) as T };
    } catch (thrown) {
      return { status: (thrown as { status?: number }).status ?? 500, body: null as T };
    }
  }
  const info = (id: string) =>
    call<{ selection: ReturnType<typeof emptySelection>; visibility?: string }>(() =>
      infoRoute.GET(event('GET', `/api/albums/${id}/info`, id))
    );
  const patch = (id: string, body: unknown) =>
    call<{ error?: string }>(() => albumRoute.PATCH(event('PATCH', `/api/albums/${id}`, id, body)));
  const post = (body: unknown) =>
    call<{ id?: string; error?: string }>(() =>
      listRoute.POST(event('POST', '/api/albums', null, body))
    );
  const as = (id: string, role = 'user') => (state.user = { id_user: id, role });
  const rowsOf = (id: string) =>
    database
      .getDatabase()
      .prepare('SELECT kind, value FROM album_permissions WHERE album_id = ? ORDER BY kind, value')
      .all(id);

  beforeAll(async () => {
    dbDir = mkdtempSync(join(tmpdir(), 'migallery-selection-'));
    process.env.DATABASE_PATH = join(dbDir, 'selection.db');
    process.env.BACKUP_DIR = join(dbDir, 'backups');
    database = await import('#lib/db/database.ts');
    albumRoute = await import('../src/routes/api/albums/[id]/+server');
    infoRoute = await import('../src/routes/api/albums/[id]/info/+server');
    listRoute = await import('../src/routes/api/albums/+server');
    const db = database.getDatabase();
    addUser(db, 'admin', 'admin');
    addMember(db, 'pub', {}, 'asso-p');
    addMember(db, 'nopub', { can_publish_outside: 0 }, 'asso-n');
    for (const [id, owner] of [
      [a(1), 'asso-p'],
      [a(2), 'asso-n'],
    ] as const) {
      db.prepare(
        "INSERT INTO albums (id, name, visibility, visible) VALUES (?, 'x', 'private', 1)"
      ).run(id);
      ownAlbum(db, id, owner);
    }
  });
  afterAll(() => {
    state.user = null;
    database.resetDatabase();
    removeTempDir(dbDir);
  });

  it('a NEW album with no selection is private to its owners: no row at all', async () => {
    as('pub');
    const r = await post({ albumName: 'Gala', visibility: 'private' });
    expect(r.status).toBe(200);
    expect(rowsOf(r.body.id!)).toEqual([]);
    const sel = await info(r.body.id!);
    expect(sel.body.selection).toEqual(emptySelection());
  });

  it('the editor round trip: info -> PATCH the same selection -> info is unchanged', async () => {
    as('pub');
    const body = {
      selection: {
        campuses: ['gardanne'],
        formations: ['ICM'],
        promos: [2024],
        pairs: [{ formation: 'ISMIN', promo: 2027 }],
        users: ['someone'],
      },
    };
    expect((await patch(a(1), body)).status).toBe(200);
    const first = await info(a(1));
    expect(first.body.selection).toEqual({
      campuses: ['gardanne'],
      formations: ['ICM'],
      promos: [2024],
      pairs: [{ formation: 'ISMIN', promo: 2027 }],
      users: ['someone'],
    });
    expect((await patch(a(1), { selection: first.body.selection })).status).toBe(200);
    expect((await info(a(1))).body.selection).toEqual(first.body.selection);
    // one row removed in the editor is one row removed in the file
    const fewer = { ...first.body.selection, formations: [] };
    expect((await patch(a(1), { selection: fewer })).status).toBe(200);
    expect(rowsOf(a(1))).not.toContainEqual({ kind: 'formation_all', value: 'ICM' });
    expect(rowsOf(a(1))).toContainEqual({ kind: 'pair', value: 'ISMIN|2027' });
  });

  it('PATCH without a selection or legacy field leaves every row alone', async () => {
    as('pub');
    const before = rowsOf(a(1));
    expect((await patch(a(1), { name: 'renamed' })).status).toBe(200);
    expect(rowsOf(a(1))).toEqual(before);
  });

  it('an empty selection closes the album to everyone but its owners (and keeps the tags)', async () => {
    as('pub');
    database
      .getDatabase()
      .prepare("INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'tag', 'Gala')")
      .run(a(1));
    expect((await patch(a(1), { selection: {} })).status).toBe(200);
    expect(rowsOf(a(1))).toEqual([{ kind: 'tag', value: 'Gala' }]);
  });

  it('refuses a malformed selection with a code, and writes nothing', async () => {
    as('pub');
    const before = rowsOf(a(1));
    expect(await patch(a(1), { selection: { promos: ['x'] } })).toMatchObject({
      status: 400,
      body: { error: 'selection_invalid' },
    });
    expect(await patch(a(1), { selection: { campuses: ['paris'] } })).toMatchObject({
      status: 400,
      body: { error: 'campus_invalid' },
    });
    expect(rowsOf(a(1))).toEqual(before);
  });

  it('a campus row needs publish_outside to be ADDED; the other rows do not', async () => {
    as('nopub');
    expect(await patch(a(2), { selection: { campuses: ['gardanne'] } })).toMatchObject({
      status: 403,
      body: { error: 'campus_needs_publish' },
    });
    expect(rowsOf(a(2))).toEqual([]);
    expect(
      (
        await patch(a(2), {
          selection: { pairs: [{ formation: 'ICM', promo: 2026 }], promos: [2027] },
        })
      ).status
    ).toBe(200);
    expect(rowsOf(a(2))).toEqual([
      { kind: 'pair', value: 'ICM|2026' },
      { kind: 'promo_all', value: '2027' },
    ]);
  });

  it('POST: rows only on a private album; a campus row needs the right', async () => {
    as('pub');
    expect(
      await post({ albumName: 'x', visibility: 'unlisted', selection: { formations: ['ICM'] } })
    ).toMatchObject({ status: 400, body: { error: 'grants_need_private' } });
    const ok = await post({
      albumName: 'x',
      selection: { pairs: [{ formation: 'ISMIN', promo: 2027 }], users: ['u'] },
    });
    expect(ok.status).toBe(200);
    expect(rowsOf(ok.body.id!)).toEqual([
      { kind: 'pair', value: 'ISMIN|2027' },
      { kind: 'user', value: 'u' },
    ]);
    as('nopub');
    expect(await post({ albumName: 'x', selection: { campuses: ['gardanne'] } })).toMatchObject({
      status: 403,
      body: { error: 'campus_needs_publish' },
    });
  });

  it('the legacy fields keep their meaning: formations x promos become pair rows', async () => {
    as('admin', 'admin');
    expect(
      (
        await patch(a(1), {
          formations: ['ICM', 'ISMIN'],
          promos: [2026, 2027],
          allowedUsers: ['u'],
        })
      ).status
    ).toBe(200);
    expect(rowsOf(a(1))).toEqual([
      { kind: 'pair', value: 'ICM|2026' },
      { kind: 'pair', value: 'ICM|2027' },
      { kind: 'pair', value: 'ISMIN|2026' },
      { kind: 'pair', value: 'ISMIN|2027' },
      { kind: 'tag', value: 'Gala' },
      { kind: 'user', value: 'u' },
    ]);
    // half a pair is refused on CREATION (it used to open nobody)
    expect(await post({ albumName: 'x', formations: ['ICM'] })).toMatchObject({
      status: 400,
      body: { error: 'grants_half_pair' },
    });
    // ... but promo TAGS alone still create the album, with no grant from them (old API tools)
    const tagged = await post({ albumName: 'x', tags: ['Promo 2027'] });
    expect(tagged.status).toBe(200);
    expect(rowsOf(tagged.body.id!).filter((r) => (r as { kind: string }).kind !== 'tag')).toEqual(
      []
    );
    // a legacy field that is absent leaves its rows alone
    expect((await patch(a(1), { allowedUsers: [] })).status).toBe(200);
    expect(rowsOf(a(1)).filter((r) => (r as { kind: string }).kind === 'pair')).toHaveLength(4);
    expect(rowsOf(a(1))).not.toContainEqual({ kind: 'user', value: 'u' });
    // a half pair on an EDIT keeps its old meaning: it opened nobody, so the 4 pairs CLOSE
    expect((await patch(a(1), { formations: ['ICM'], promos: [] })).status).toBe(200);
    expect(rowsOf(a(1)).filter((r) => (r as { kind: string }).kind === 'pair')).toEqual([]);
  });

  it('a stored promo that is not canonical text matched nobody and is not read as a year', () => {
    const rows = [
      { kind: 'pair', value: 'ICM|2026 ' },
      { kind: 'pair', value: 'ICM|02026' },
      { kind: 'promo_all', value: '2026 ' },
      { kind: 'formation', value: 'ICM' },
      { kind: 'promo', value: '02026' },
      { kind: 'pair', value: 'ICM|2027' },
    ];
    expect(grantsToSelection(rows)).toMatchObject({
      pairs: [{ formation: 'ICM', promo: 2027 }],
      promos: [],
    });
  });

  describe('an editor of before the one-question model writes over pairs it cannot describe', () => {
    const pairs = (id: string) =>
      rowsOf(id)
        .filter((r) => (r as { kind: string }).kind === 'pair')
        .map((r) => (r as { value: string }).value);
    const seed = (id: string, values: string[]) => {
      const db = database.getDatabase();
      db.prepare("DELETE FROM album_permissions WHERE album_id = ? AND kind != 'tag'").run(id);
      for (const v of values) {
        db.prepare(
          "INSERT INTO album_permissions (album_id, kind, value) VALUES (?, 'pair', ?)"
        ).run(id, v);
      }
    };

    it('info sends the legacy lists only when the pairs are exactly a cross product', async () => {
      as('admin', 'admin');
      seed(a(1), ['ICM|2026', 'ICM|2027', 'ISMIN|2026', 'ISMIN|2027']);
      expect((await info(a(1))).body).toMatchObject({
        formations: ['ICM', 'ISMIN'],
        promos: [2026, 2027],
      });
      seed(a(1), ['ICM|2026', 'ISMIN|2027']);
      expect((await info(a(1))).body).toMatchObject({ formations: [], promos: [] });
    });

    it('an old editor sending back what it was shown changes nothing, even on custom pairs', async () => {
      as('admin', 'admin');
      seed(a(1), ['ICM|2026', 'ISMIN|2027']);
      const shown = (await info(a(1))).body as unknown as {
        formations: string[];
        promos: number[];
      };
      const before = pairs(a(1));
      expect(
        (await patch(a(1), { name: 'renamed', formations: shown.formations, promos: shown.promos }))
          .status
      ).toBe(200);
      expect(pairs(a(1))).toEqual(before);
    });

    it('a legacy write that differs over custom pairs is refused with 409 and writes nothing', async () => {
      as('admin', 'admin');
      seed(a(1), ['ICM|2026', 'ISMIN|2027']);
      expect(await patch(a(1), { formations: ['ICM'], promos: [2026] })).toMatchObject({
        status: 409,
        body: { error: 'selection_inexpressible' },
      });
      expect(pairs(a(1))).toEqual(['ICM|2026', 'ISMIN|2027']);
    });

    it('over an exact cross product a legacy write replaces the pairs; empty lists clear them', async () => {
      as('admin', 'admin');
      seed(a(1), ['ICM|2026']);
      expect((await patch(a(1), { formations: ['ISMIN'], promos: [2027] })).status).toBe(200);
      expect(pairs(a(1))).toEqual(['ISMIN|2027']);
      expect((await patch(a(1), { formations: [], promos: [] })).status).toBe(200);
      expect(pairs(a(1))).toEqual([]);
    });

    it('a non-empty legacy write over custom pairs is a 409 even when it is a half pair; empty echo is a no-op', async () => {
      as('admin', 'admin');
      seed(a(1), ['ICM|2026', 'ISMIN|2027']);
      expect(await patch(a(1), { formations: ['ICM'], promos: [] })).toMatchObject({
        status: 409,
        body: { error: 'selection_inexpressible' },
      });
      expect((await patch(a(1), { formations: [], promos: [] })).status).toBe(200);
      expect(pairs(a(1))).toEqual(['ICM|2026', 'ISMIN|2027']);
    });

    it('an echo that differs only by trim or ASCII case never rewrites a stored value into one that matches more', async () => {
      as('admin', 'admin');
      seed(a(1), ['ICM |2026']); // matched nobody: the stored formation has a trailing space
      expect(await patch(a(1), { formations: ['ICM'], promos: [2026] })).toMatchObject({
        status: 200,
      });
      expect(pairs(a(1))).toEqual(['ICM |2026']);
      seed(a(1), ['ICM|2026']);
      expect((await patch(a(1), { formations: ['icm'], promos: [2026] })).status).toBe(200);
      expect(pairs(a(1))).toEqual(['ICM|2026']);
    });

    it('a promo that is no year of 1800-2200 is refused with selection_invalid, on an edit and on creation, and nothing is erased', async () => {
      as('admin', 'admin');
      seed(a(1), ['ICM|2026']);
      for (const bad of [2026.7, 'abc', 1799, 2201]) {
        expect(await patch(a(1), { formations: ['ICM'], promos: [bad] })).toMatchObject({
          status: 400,
          body: { error: 'selection_invalid' },
        });
        expect(await post({ albumName: 'x', formations: ['ICM'], promos: [bad] })).toMatchObject({
          status: 400,
          body: { error: 'selection_invalid' },
        });
      }
      expect(pairs(a(1))).toEqual(['ICM|2026']);
    });

    it('a tags-only or whole-formation edit never fails and never erases pairs', async () => {
      as('admin', 'admin');
      seed(a(1), ['ICM|2026']);
      expect((await patch(a(1), { tags: ['Promo 2027'] })).status).toBe(200);
      expect(pairs(a(1))).toEqual(['ICM|2026']);
    });
  });
});
