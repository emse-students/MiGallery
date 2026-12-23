/**
 * The album creation wizard (docs/wiki/governance.md, "The album creation wizard"): its defaults,
 * the publish_outside gating, the summary text of every case, and the route it posts to - unchanged
 * for a client that names no association, validated for one that does.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { addMember, addUser } from './membership-helpers';
import {
  audienceOf,
  creationErrorMessage,
  creationPayload,
  creatorMayOpen,
  initialWizardState,
  stepProblem,
  summaryLines,
  uniqueFormations,
  visibilityChoices,
  withOwnerToggled,
  ownerRights,
  ownersLine,
  withCampusAccess,
  withDate,
  wizardSteps,
  type WizardAssociation,
} from '#lib/album-wizard.ts';
import { emptySelection, withPopulationRow, withoutRow } from '#lib/album-selection.ts';

const state = vi.hoisted(() => ({
  user: null as null | { id_user: string; role: string },
}));
vi.mock('#lib/server/auth.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/auth.ts')>()),
  getCurrentUser: () => state.user,
}));
vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));

const PUBLISHER: WizardAssociation = {
  id: 'mitv',
  name: 'MiTV',
  canPublishOutside: true,
  canSeeAll: true,
};
const NO_PUBLISH: WizardAssociation = {
  id: 'miprod',
  name: 'MiProd',
  canPublishOutside: false,
  canSeeAll: false,
};
const TODAY = new Date('2026-12-18T10:00:00');

const fresh = (associations = [PUBLISHER]) => initialWizardState({ today: TODAY, associations });

describe('wizard defaults', () => {
  it('starts private with an EMPTY selection: only the owning association, listed in the gallery', () => {
    const s = fresh();
    expect(s.visibility).toBe('private');
    expect(s.selection).toEqual(emptySelection());
    expect(s.listed).toBe(true);
    expect(s.date).toBe('2026-12-18');
    expect(s.associationIds).toEqual(['mitv']);
    expect(audienceOf(s)).toEqual({ kind: 'association_only' });
  });

  it('the album date is only a date: it never touches who may open the album', () => {
    const picked = withPopulationRow(fresh().selection, 'ICM', 2027);
    const moved = withDate({ ...fresh(), selection: picked }, '2025-10-01');
    expect(moved.date).toBe('2025-10-01');
    expect(moved.selection).toEqual(picked);
  });

  it('skips the associations step when only one association exists', () => {
    expect(wizardSteps([PUBLISHER])).toEqual(['info', 'who', 'summary']);
    expect(wizardSteps([PUBLISHER, NO_PUBLISH])).toEqual(['info', 'owner', 'who', 'summary']);
  });

  it('the formations default is the formations the endpoint offers, case-insensitively unique', () => {
    expect(uniqueFormations([' ICM ', 'icm', '', 'FISA'])).toEqual(['ICM', 'FISA']);
  });
});

describe('publish_outside gating', () => {
  it('offers authenticated and unlisted only with the right, with a reason otherwise', () => {
    expect(visibilityChoices(PUBLISHER).map((c) => [c.value, c.enabled])).toEqual([
      ['authenticated', true],
      ['unlisted', true],
      ['private', true],
    ]);
    const locked = visibilityChoices(NO_PUBLISH);
    expect(locked.map((c) => [c.value, c.enabled, c.disabledReason])).toEqual([
      ['authenticated', false, 'publish_outside'],
      ['unlisted', false, 'publish_outside'],
      ['private', true, null],
    ]);
    expect(visibilityChoices(null).filter((c) => c.enabled).length).toBe(1);
  });

  it('keeps the answer an album ALREADY has selectable (a plain save is never refused)', () => {
    const locked = visibilityChoices(NO_PUBLISH, 'unlisted');
    expect(locked.map((c) => [c.value, c.enabled])).toEqual([
      ['authenticated', false],
      ['unlisted', true],
      ['private', true],
    ]);
  });

  it('leaving only an association that cannot publish falls back to private', () => {
    const offered = [PUBLISHER, NO_PUBLISH];
    const open = { ...fresh(offered), visibility: 'unlisted' as const };
    // MiProd added beside MiTV: MiTV still publishes, so the choice stands (the owners are ORed)
    const both = withOwnerToggled(open, 'miprod', offered);
    expect(both.associationIds).toEqual(['mitv', 'miprod']);
    expect(both.visibility).toBe('unlisted');
    // MiTV unticked: only MiProd is left
    const moved = withOwnerToggled(both, 'mitv', offered);
    expect(moved.associationIds).toEqual(['miprod']);
    expect(moved.visibility).toBe('private');
  });
});

describe('the private default is explicit, never an accident', () => {
  it('"only the association" is the default and says so in words before the creation', () => {
    const s = { ...fresh(), name: 'Gala' };
    expect(audienceOf(s)).toEqual({ kind: 'association_only' });
    expect(stepProblem('who', s)).toBeNull();
    const lines = summaryLines(s, 'MiTV');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe("Personne en dehors de l'association.");
    expect(creationPayload(s)).toMatchObject({
      visibility: 'private',
      selection: emptySelection(),
    });
  });

  it('a name is required', () => {
    expect(stepProblem('info', fresh())).toBe('name_required');
    expect(stepProblem('info', { ...fresh(), name: '  ' })).toBe('name_required');
    expect(stepProblem('info', { ...fresh(), name: 'Gala' })).toBeNull();
  });
});

describe('the summary says who will see the album', () => {
  const fr = (s: ReturnType<typeof fresh>) => summaryLines(s, 'MiTV');
  const withRows = (...rows: Array<[string | null, number | null]>) =>
    rows.reduce(
      (state, [f, p]) => ({ ...state, selection: withPopulationRow(state.selection, f, p) }),
      fresh()
    );

  it('one line per kind of row: pairs, whole formations, whole promos', () => {
    const lines = fr(withRows(['ISMIN', 2027], ['ICM', 2027], ['FISA', null], [null, 2024]));
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe('Les personnes de : ICM · promo 2027, ISMIN · promo 2027.');
    expect(lines[2]).toBe('Toute la formation : FISA.');
    expect(lines[3]).toBe('Toute la promo : 2024.');
  });

  it('named members', () => {
    const lines = fr({ ...fresh(), selection: { ...emptySelection(), users: ['a', 'b'] } });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('2 membres nommés');
    expect(lines.join(' ')).not.toContain('Personne en dehors');
  });

  it('rows and named members add up', () => {
    const base = withRows(['ICM', 2027]);
    const lines = fr({ ...base, selection: { ...base.selection, users: ['a'] } });
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('1 membre nommé');
  });

  it('a row removed leaves the others, and none left reads as the association only', () => {
    const one = withRows(['ICM', 2027]);
    const gone = withoutRow(one.selection, { kind: 'pair', formation: 'ICM', promo: 2027 });
    expect(audienceOf({ ...one, selection: gone })).toEqual({ kind: 'association_only' });
  });

  it('authenticated and unlisted reuse the audit wording', () => {
    expect(fr({ ...fresh(), visibility: 'authenticated' })[1]).toBe('Tous les membres connectés.');
    const unlisted = fr({ ...fresh(), visibility: 'unlisted' });
    expect(unlisted[1]).toBe("Seulement les personnes qui ont le lien, et l'équipe.");
    expect(unlisted).toHaveLength(3);
  });
});

describe('a creator who cannot open what they create', () => {
  const me = { id_user: 'me', formation: 'ICM', promo: 2025 };
  const base = { ...fresh(), name: 'Gala' };
  const rows = (...r: Array<[string | null, number | null]>) => ({
    ...base,
    selection: r.reduce((sel, [f, p]) => withPopulationRow(sel, f, p), emptySelection()),
  });

  it('with see_all they always can', () => {
    expect(creatorMayOpen(base, me, true)).toBe(true);
  });

  it('without see_all it depends on the rows, asked of the ONE album rule', () => {
    // association only (the default): no
    expect(creatorMayOpen(base, me, false)).toBe(false);
    // the pair that matches both: yes; formation matches but the promo does not: no
    expect(creatorMayOpen(rows(['ICM', 2025]), me, false)).toBe(true);
    expect(creatorMayOpen(rows(['ICM', 2020]), me, false)).toBe(false);
    // a whole formation or a whole promo opens on its own
    expect(creatorMayOpen(rows(['ICM', null]), me, false)).toBe(true);
    expect(creatorMayOpen(rows([null, 2025]), me, false)).toBe(true);
    // named: yes
    expect(
      creatorMayOpen({ ...base, selection: { ...emptySelection(), users: ['me'] } }, me, false)
    ).toBe(true);
    // authenticated: yes; unlisted: they do not carry the link, no
    expect(creatorMayOpen({ ...base, visibility: 'authenticated' }, me, false)).toBe(true);
    expect(creatorMayOpen({ ...base, visibility: 'unlisted' }, me, false)).toBe(false);
    // unknown creator: no
    expect(creatorMayOpen(rows(['ICM', 2025]), null, false)).toBe(false);
  });

  it('the summary then says so, and only then', () => {
    const open = summaryLines(rows(['ICM', 2025]), 'MiTV', false);
    const locked = summaryLines(base, 'MiTV', true);
    expect(open.join(' ')).not.toContain('tu ne pourras pas');
    expect(locked.at(-1)).toContain('tu ne pourras pas ouvrir cet album toi-même');
    expect(locked.at(-1)).toContain('MiTV');
  });
});

describe('the wording of a refusal comes from its code', () => {
  it('maps each code, and anything else to the generic sentence, never to raw text', () => {
    const generic = creationErrorMessage(null);
    expect(generic).toBe("Erreur lors de la création de l'album");
    // the legacy half-pair code is the API's, no longer the wizard's: it falls to the generic sentence
    expect(creationErrorMessage({ error: 'grants_half_pair' })).toBe(generic);
    expect(creationErrorMessage({ error: 'grants_need_private' })).toContain('album privé');
    expect(creationErrorMessage({ error: 'owner_cannot_publish' })).toContain('« Privé »');
    for (const code of ['owner_no_right', 'owner_not_offered', 'owner_unknown', 'owner_invalid']) {
      expect(creationErrorMessage({ error: code })).toContain('pour cette association');
    }
    // a status or free text is not a code: the same generic sentence, the body is never shown
    expect(creationErrorMessage({ message: 'Association right required' })).toBe(generic);
    expect(creationErrorMessage({ error: 'Failed to create album in Immich: boom' })).toBe(generic);
    expect(creationErrorMessage('<html>boom</html>')).toBe(generic);
  });
});

describe('the body posted to /api/albums', () => {
  it('private: the selection and the association ride along', () => {
    const body = creationPayload({ ...fresh(), name: ' Gala ', location: ' Campus ' });
    expect(body).toEqual({
      albumName: 'Gala',
      date: '2026-12-18',
      location: 'Campus',
      visibility: 'private',
      visible: true,
      selection: emptySelection(),
      associationIds: ['mitv'],
    });
    const rowed = creationPayload({
      ...fresh(),
      name: 'Gala',
      selection: withPopulationRow(emptySelection(), 'ISMIN', 2027),
    });
    expect(rowed).toMatchObject({ selection: { pairs: [{ formation: 'ISMIN', promo: 2027 }] } });
  });

  it('the gallery toggle rides along and is independent of the answer', () => {
    expect(creationPayload({ ...fresh(), name: 'Gala', listed: false })).toMatchObject({
      visible: false,
      visibility: 'private',
    });
  });

  it('beyond private sends no row (they only mean something on a private album)', () => {
    const body = creationPayload({
      ...withCampusAccess(fresh(), 'gardanne'),
      name: 'Gala',
      visibility: 'unlisted',
    });
    expect(body).toMatchObject({ visibility: 'unlisted', selection: emptySelection() });
  });
});

describe('POST /api/albums with the wizard', () => {
  let dbDir: string;
  let database: typeof import('#lib/db/database.ts');
  let route: typeof import('../src/routes/api/albums/+server');
  let options: typeof import('../src/routes/api/albums/permissions/options/+server');
  const created: string[] = [];
  /** How many times a handler asked Immich (event.fetch): a refusal must leave it at zero. */
  let immichCalls = 0;

  const a = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let next = 800;

  function eventFor(method: string, path: string, body: unknown = {}): never {
    const url = new URL(`http://gallery.test${path}`);
    const id = a(next++);
    return {
      request: new Request(url, {
        method,
        ...(method === 'GET'
          ? {}
          : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
      }),
      url,
      params: {},
      locals: {},
      cookies: { get: () => undefined },
      fetch: () => {
        immichCalls += 1;
        return Promise.resolve(Response.json({ id }));
      },
      getClientAddress: () => '203.0.113.1',
    } as never;
  }

  async function post(user: string, body: Record<string, unknown>) {
    state.user = { id_user: user, role: user === 'w-admin' ? 'admin' : 'user' };
    immichCalls = 0;
    try {
      const res = await route.POST(eventFor('POST', '/api/albums', { albumName: 'T', ...body }));
      const json = (await res.json()) as { id?: string; error?: string };
      if (json.id) created.push(json.id);
      return { status: res.status, id: json.id ?? null, error: json.error ?? null, immichCalls };
    } catch (thrown) {
      return {
        status: (thrown as { status?: number }).status ?? 500,
        id: null,
        error: null,
        immichCalls,
      };
    }
  }

  const ownerOf = (id: string | null) =>
    (
      database
        .getDatabase()
        .prepare('SELECT association_id FROM album_owners WHERE album_id = ?')
        .all(id) as Array<{ association_id: string }>
    ).map((r) => r.association_id);

  beforeAll(async () => {
    dbDir = mkdtempSync(join(tmpdir(), 'migallery-wizard-'));
    process.env.DATABASE_PATH = join(dbDir, 'wizard.db');
    process.env.BACKUP_DIR = join(dbDir, 'backups');
    database = await import('#lib/db/database.ts');
    route = await import('../src/routes/api/albums/+server');
    options = await import('../src/routes/api/albums/permissions/options/+server');
    const db = database.getDatabase();
    addUser(db, 'w-admin', 'admin');
    // two associations: can publish in the older one, not in the newer one
    addMember(db, 'w-two', {}, 'asso-a');
    addMember(db, 'w-two', { can_publish_outside: 0 }, 'asso-b');
    db.prepare(
      "UPDATE association_members SET created_at = 1 WHERE association_id = 'asso-a'"
    ).run();
    db.prepare(
      "UPDATE association_members SET created_at = 2 WHERE association_id = 'asso-b'"
    ).run();
    // a member of asso-d who manages albums there but does not see everything
    addMember(db, 'w-nosee', { can_see_all: 0 }, 'asso-d');
    // a member who may not manage albums anywhere but belongs to asso-c
    addMember(db, 'w-nomanage', { can_manage_albums: 0 }, 'asso-c');
  });

  afterAll(() => {
    state.user = null;
    database.resetDatabase();
    removeTempDir(dbDir);
  });

  it('with no association named it behaves as before: the first one that qualifies owns it', async () => {
    const r = await post('w-two', { visibility: 'private' });
    expect(r.status).toBeLessThan(300);
    expect(ownerOf(r.id)).toEqual(['asso-a']);
    const beyond = await post('w-two', { visibility: 'unlisted' });
    expect(beyond.status).toBeLessThan(300);
    expect(ownerOf(beyond.id)).toEqual(['asso-a']);
  });

  it('a named association owns the album, the grants are stored', async () => {
    const r = await post('w-two', {
      associationId: 'asso-b',
      visibility: 'private',
      formations: ['ICM'],
      promos: [2026],
    });
    expect(r.status).toBeLessThan(300);
    expect(ownerOf(r.id)).toEqual(['asso-b']);
    const rows = database
      .getDatabase()
      .prepare('SELECT kind, value FROM album_permissions WHERE album_id = ? ORDER BY kind')
      .all(r.id);
    // the legacy fields keep their meaning: formations x promos is a formation AND promo row
    expect(rows).toEqual([{ kind: 'pair', value: 'ICM|2026' }]);
  });

  it('beyond private needs publish_outside in the NAMED association', async () => {
    for (const visibility of ['unlisted', 'authenticated']) {
      const r = await post('w-two', { associationId: 'asso-b', visibility });
      expect([r.status, r.error, r.immichCalls]).toEqual([403, 'owner_cannot_publish', 0]);
    }
    expect(
      (await post('w-two', { associationId: 'asso-a', visibility: 'unlisted' })).status
    ).toBeLessThan(300);
  });

  it('an association the creator may not manage albums in is refused, 403, before Immich', async () => {
    // holding the right nowhere, the route itself refuses (no code, no Immich call)
    const none = await post('w-nomanage', { associationId: 'asso-c' });
    expect([none.status, none.immichCalls]).toEqual([403, 0]);
    const refusals = [
      await post('w-two', { associationId: 'asso-c' }),
      // an unknown id is the SAME answer for a member: it must not tell which ids exist
      await post('w-two', { associationId: 'nope' }),
    ];
    for (const r of refusals) {
      expect([r.status, r.error, r.immichCalls]).toEqual([403, 'owner_not_offered', 0]);
    }
    const bad = await post('w-two', { associationId: 42 as unknown as string });
    expect([bad.status, bad.error, bad.immichCalls]).toEqual([400, 'owner_invalid', 0]);
  });

  it('the platform admin names any association; an unknown one is a 400', async () => {
    const r = await post('w-admin', { associationId: 'asso-c', visibility: 'unlisted' });
    expect(r.status).toBeLessThan(300);
    expect(ownerOf(r.id)).toEqual(['asso-c']);
    const unknown = await post('w-admin', { associationId: 'nope' });
    expect([unknown.status, unknown.error, unknown.immichCalls]).toEqual([400, 'owner_unknown', 0]);
    expect(ownerOf((await post('w-admin', {})).id)).toEqual(['mitv']);
  });

  it('refuses what the wizard can never send, with a code, before Immich', async () => {
    const needPrivate = [
      { visibility: 'unlisted', formations: ['ICM'], promos: [2026] },
      { visibility: 'authenticated', promos: [2026], formations: ['ICM'] },
      { visibility: 'authenticated', allowedUsers: ['w-two'] },
    ];
    for (const body of needPrivate) {
      const r = await post('w-two', { associationId: 'asso-a', ...body });
      expect([r.status, r.error, r.immichCalls]).toEqual([400, 'grants_need_private', 0]);
    }
    const halves = [
      { formations: ['ICM'] },
      { promos: [2026] },
      { formations: ['ICM'], allowedUsers: ['w-two'] },
    ];
    for (const body of halves) {
      const r = await post('w-two', { associationId: 'asso-a', ...body });
      expect([r.status, r.error, r.immichCalls]).toEqual([400, 'grants_half_pair', 0]);
    }
    // what stays valid: a full pair, named members alone, association only, and promo tags alone
    // (an old API tool: the album is created with no grant from that half)
    for (const body of [
      { formations: ['ICM'], promos: [2026] },
      { allowedUsers: ['w-two'] },
      { tags: ['Promo 2026'] },
      {},
    ]) {
      const r = await post('w-two', { associationId: 'asso-a', ...body });
      expect(r.status).toBeLessThan(300);
      expect(r.immichCalls).toBe(1);
    }
  });

  it('several named associations all own the album (all equal, any existing one may be added)', async () => {
    // asso-c is NOT the creator's (no manage_albums there): allowed beside asso-a, which is
    const r = await post('w-two', { associationIds: ['asso-a', 'asso-c'] });
    expect(r.status).toBeLessThan(300);
    expect(ownerOf(r.id).sort()).toEqual(['asso-a', 'asso-c']);
    // the old single spelling still works, and joins the list without a duplicate
    const old = await post('w-two', {
      associationId: 'asso-a',
      associationIds: ['asso-a', 'asso-b'],
    });
    expect(ownerOf(old.id).sort()).toEqual(['asso-a', 'asso-b']);
    // the audit row of the creation names the owners
    const row = database
      .getDatabase()
      .prepare("SELECT details FROM logs WHERE event_type = 'create' AND target_id = ?")
      .get(r.id) as { details: string } | undefined;
    expect(row ? (JSON.parse(row.details) as { owners: string[] }).owners.sort() : null).toEqual([
      'asso-a',
      'asso-c',
    ]);
  });

  it("at least one named association must be the creator's own, else 403 before Immich", async () => {
    const r = await post('w-two', { associationIds: ['asso-c', 'asso-d'] });
    expect([r.status, r.error, r.immichCalls]).toEqual([403, 'owner_not_offered', 0]);
    // an unknown id among them is the same answer for a member (no probing of ids)
    const probe = await post('w-two', { associationIds: ['asso-a', 'nope'] });
    expect([probe.status, probe.error, probe.immichCalls]).toEqual([403, 'owner_not_offered', 0]);
    const bad = await post('w-two', { associationIds: 'asso-a' as unknown as string[] });
    expect([bad.status, bad.error, bad.immichCalls]).toEqual([400, 'owner_invalid', 0]);
  });

  it("beyond private needs publish_outside in ONE of the creator's named associations", async () => {
    // asso-b cannot publish, asso-a can: naming both is enough, naming asso-b with a stranger is not
    const both = await post('w-two', {
      associationIds: ['asso-b', 'asso-a'],
      visibility: 'unlisted',
    });
    expect(both.status).toBeLessThan(300);
    const refused = await post('w-two', {
      associationIds: ['asso-b', 'asso-c'],
      visibility: 'unlisted',
    });
    expect([refused.status, refused.error, refused.immichCalls]).toEqual([
      403,
      'owner_cannot_publish',
      0,
    ]);
  });

  it('the platform admin names any set; an unknown one is a 400', async () => {
    const r = await post('w-admin', { associationIds: ['asso-c', 'asso-a'] });
    expect(ownerOf(r.id).sort()).toEqual(['asso-a', 'asso-c']);
    const unknown = await post('w-admin', { associationIds: ['asso-a', 'nope'] });
    expect([unknown.status, unknown.error, unknown.immichCalls]).toEqual([400, 'owner_unknown', 0]);
  });

  it('the legacy associationId is validated like the list: blank or non-string is a 400, never a 500', async () => {
    for (const bad of ['', '  ', 42, ['asso-a'], {}, true]) {
      const r = await post('w-two', { associationId: bad as never });
      expect([r.status, r.error, r.immichCalls], JSON.stringify(bad)).toEqual([
        400,
        'owner_invalid',
        0,
      ]);
    }
    // and the field absent still means the creator's default owner
    expect((await post('w-two', {})).status).toBeLessThan(300);
  });

  it('the options also list every association, for the field', async () => {
    state.user = { id_user: 'w-two', role: 'user' };
    const res = await options.GET(eventFor('GET', '/api/albums/permissions/options'));
    const all = ((await res.json()) as { allAssociations: Array<{ id: string }> }).allAssociations;
    expect(all.map((x) => x.id)).toEqual(
      expect.arrayContaining(['asso-a', 'asso-b', 'asso-c', 'asso-d'])
    );
  });

  it('the options list what the wizard may pick, with the publish right of each', async () => {
    const read = async (user: string, role = 'user') => {
      state.user = { id_user: user, role };
      const res = await options.GET(eventFor('GET', '/api/albums/permissions/options'));
      return ((await res.json()) as { associations: WizardAssociation[] }).associations;
    };
    expect(await read('w-two')).toEqual([
      {
        id: 'asso-a',
        name: 'asso-a',
        canPublishOutside: true,
        canSeeAll: true,
      },
      {
        id: 'asso-b',
        name: 'asso-b',
        canPublishOutside: false,
        canSeeAll: true,
      },
    ]);
    // the creator who manages albums but sees nothing else is told so, per association
    expect(await read('w-nosee')).toEqual([
      {
        id: 'asso-d',
        name: 'asso-d',
        canPublishOutside: true,
        canSeeAll: false,
      },
    ]);
    // a member who cannot manage albums anywhere is refused by the route itself
    state.user = { id_user: 'w-nomanage', role: 'user' };
    await expect(
      options.GET(eventFor('GET', '/api/albums/permissions/options'))
    ).rejects.toMatchObject({
      status: 403,
    });
    const admin = await read('w-admin', 'admin');
    expect(admin.map((x) => x.id)).toEqual(expect.arrayContaining(['asso-a', 'asso-b', 'asso-c']));
    expect(admin.every((x) => x.canPublishOutside)).toBe(true);
  });
});

describe('the Associations field: several owners, all equal (S7)', () => {
  const offered = [PUBLISHER, NO_PUBLISH];

  it('rights over the chosen owners are ORed, and the field needs one the creator manages', () => {
    expect(ownerRights(['miprod'], offered)).toEqual({
      canPublishOutside: false,
      canSeeAll: false,
      manages: true,
    });
    expect(ownerRights(['miprod', 'mitv'], offered)).toEqual({
      canPublishOutside: true,
      canSeeAll: true,
      manages: true,
    });
    // an association that exists but is not the creator's adds no right and is no hand on the album
    expect(ownerRights(['third'], offered)).toEqual({
      canPublishOutside: false,
      canSeeAll: false,
      manages: false,
    });
    const state = { ...fresh(offered), associationIds: ['third'] };
    expect(stepProblem('owner', state, offered)).toBe('owner_not_yours');
    expect(
      stepProblem('owner', { ...state, associationIds: ['third', 'mitv'] }, offered)
    ).toBeNull();
    expect(() => creationPayload({ ...state, name: 'x' }, offered)).toThrow(/owner_not_yours/);
  });

  it('never unticks the last association, and posts every chosen one', () => {
    const start = fresh(offered);
    expect(withOwnerToggled(start, 'mitv', offered).associationIds).toEqual(['mitv']);
    const both = withOwnerToggled(start, 'miprod', offered);
    expect(creationPayload({ ...both, name: 'x' }, offered)).toMatchObject({
      associationIds: ['mitv', 'miprod'],
    });
  });

  it('the summary names every owner, in the order chosen', () => {
    const both = withOwnerToggled(fresh(offered), 'miprod', offered);
    expect(ownersLine(both, offered)).toMatch(/MiTV, MiProd/);
  });
});
