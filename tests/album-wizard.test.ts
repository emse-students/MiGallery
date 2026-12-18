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
  creationPayload,
  groupsProblem,
  initialWizardState,
  promosOnCampus,
  stepProblem,
  summaryLines,
  uniqueFormations,
  visibilityChoices,
  withAssociation,
  withAssociationOnly,
  withCurrentPromos,
  withDate,
  wizardSteps,
  type WizardAssociation,
} from '#lib/album-wizard.ts';
import { getDefaultPromos } from '#lib/promo-utils.ts';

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

const FORMATIONS = ['ICM', 'ISMIN', 'FISA', 'Master', 'icm'];
const PUBLISHER: WizardAssociation = { id: 'mitv', name: 'MiTV', canPublishOutside: true };
const NO_PUBLISH: WizardAssociation = { id: 'miprod', name: 'MiProd', canPublishOutside: false };
const TODAY = new Date('2026-12-18T10:00:00');

const fresh = (associations = [PUBLISHER]) =>
  initialWizardState({ today: TODAY, formations: FORMATIONS, associations });

describe('wizard defaults', () => {
  it('starts private, with the promos on campus and every known formation', () => {
    const s = fresh();
    expect(s.visibility).toBe('private');
    expect(s.promos).toEqual([2023, 2024, 2025, 2026]);
    // `icm` is `ICM` for the album rule (compared lower-cased): one formation, first spelling kept
    expect(s.formations).toEqual(['ICM', 'ISMIN', 'FISA', 'Master']);
    expect(s.userIds).toEqual([]);
    expect(s.date).toBe('2026-12-18');
    expect(s.associationId).toBe('mitv');
  });

  it('"currently at school" is the school year of the album date, flipping on 15 August', () => {
    expect(promosOnCampus('2026-08-14')).toEqual([2022, 2023, 2024, 2025]);
    expect(promosOnCampus('2026-08-15')).toEqual([2023, 2024, 2025, 2026]);
    expect(promosOnCampus('2027-08-14')).toEqual([2023, 2024, 2025, 2026]);
    expect(promosOnCampus('2027-08-15')).toEqual([2024, 2025, 2026, 2027]);
    // the same function the editor and the options endpoint use
    expect(promosOnCampus('2026-12-18')).toEqual(getDefaultPromos(new Date('2026-12-18T00:00:00')));
  });

  it('the promos follow the date until the creator chooses them by hand', () => {
    const followed = withDate(fresh(), '2025-10-01');
    expect(followed.promos).toEqual([2022, 2023, 2024, 2025]);
    const edited = withDate({ ...fresh(), promos: [2020], groupsEdited: true }, '2025-10-01');
    expect(edited.promos).toEqual([2020]);
    // "promos actuelles" puts the default back and follows the date again
    const back = withCurrentPromos(edited, FORMATIONS);
    expect(back.promos).toEqual([2022, 2023, 2024, 2025]);
    expect(back.groupsEdited).toBe(false);
  });

  it('skips the association step when the creator has only one', () => {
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
      ['private', true],
      ['authenticated', true],
      ['unlisted', true],
    ]);
    const locked = visibilityChoices(NO_PUBLISH);
    expect(locked.map((c) => [c.value, c.enabled, c.disabledReason])).toEqual([
      ['private', true, null],
      ['authenticated', false, 'publish_outside'],
      ['unlisted', false, 'publish_outside'],
    ]);
    expect(visibilityChoices(null).filter((c) => c.enabled).length).toBe(1);
  });

  it('changing to an association that cannot publish falls back to private', () => {
    const open = { ...fresh([PUBLISHER, NO_PUBLISH]), visibility: 'unlisted' as const };
    const moved = withAssociation(open, 'miprod', [PUBLISHER, NO_PUBLISH]);
    expect(moved.associationId).toBe('miprod');
    expect(moved.visibility).toBe('private');
    expect(withAssociation(open, 'mitv', [PUBLISHER, NO_PUBLISH]).visibility).toBe('unlisted');
  });
});

describe('never an album open to nobody by accident', () => {
  it('blocks half a pair and names which half is missing', () => {
    expect(groupsProblem({ ...fresh(), formations: [] })).toBe('promos_without_formation');
    expect(groupsProblem({ ...fresh(), promos: [] })).toBe('formations_without_promo');
    expect(groupsProblem(fresh())).toBeNull();
    expect(stepProblem('who', { ...fresh(), formations: [] })).toBe('promos_without_formation');
    expect(() => creationPayload({ ...fresh(), formations: [], name: 'x' })).toThrow();
  });

  it('"only the association" is an explicit, valid choice', () => {
    const s = { ...withAssociationOnly(fresh()), name: 'Gala' };
    expect(groupsProblem(s)).toBeNull();
    expect(audienceOf(s)).toEqual({ kind: 'association_only' });
  });

  it('a name is required', () => {
    expect(stepProblem('info', fresh())).toBe('name_required');
    expect(stepProblem('info', { ...fresh(), name: '  ' })).toBe('name_required');
    expect(stepProblem('info', { ...fresh(), name: 'Gala' })).toBeNull();
  });
});

describe('the summary says who will see the album', () => {
  const fr = (s: ReturnType<typeof fresh>) => summaryLines(s, 'MiTV');

  it('default: the team, then the promos in every formation', () => {
    const lines = fr({ ...fresh(), name: 'Gala' });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('MiTV');
    expect(lines[1]).toContain('ICM, ISMIN, FISA, Master');
    expect(lines[1]).toContain('2023, 2024, 2025, 2026');
  });

  it('association only: says nobody outside the association', () => {
    const lines = fr(withAssociationOnly(fresh()));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe("Personne en dehors de l'association.");
  });

  it('named members only', () => {
    const lines = fr({ ...withAssociationOnly(fresh()), userIds: ['a', 'b'] });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('2 membres nommés');
    expect(lines.join(' ')).not.toContain('Personne en dehors');
  });

  it('promos plus named members', () => {
    const lines = fr({ ...fresh(), userIds: ['a'] });
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('1 membre nommé');
  });

  it('authenticated and unlisted reuse the audit wording', () => {
    expect(fr({ ...fresh(), visibility: 'authenticated' })[1]).toBe('Tous les membres connectés.');
    const unlisted = fr({ ...fresh(), visibility: 'unlisted' });
    expect(unlisted[1]).toBe("Seulement les personnes qui ont le lien, et l'équipe.");
    expect(unlisted).toHaveLength(3);
  });
});

describe('the body posted to /api/albums', () => {
  it('private: the grants and the association ride along', () => {
    const body = creationPayload({ ...fresh(), name: ' Gala ', location: ' Campus ' });
    expect(body).toEqual({
      albumName: 'Gala',
      date: '2026-12-18',
      location: 'Campus',
      visibility: 'private',
      visible: true,
      formations: ['ICM', 'ISMIN', 'FISA', 'Master'],
      promos: [2023, 2024, 2025, 2026],
      allowedUsers: [],
      associationId: 'mitv',
    });
  });

  it('beyond private sends no grant (they only mean something on a private album)', () => {
    const body = creationPayload({
      ...fresh(),
      name: 'Gala',
      visibility: 'unlisted',
      userIds: ['a'],
    });
    expect(body).toMatchObject({
      visibility: 'unlisted',
      formations: [],
      promos: [],
      allowedUsers: [],
    });
  });
});

describe('POST /api/albums with the wizard', () => {
  let dbDir: string;
  let database: typeof import('#lib/db/database.ts');
  let route: typeof import('../src/routes/api/albums/+server');
  let options: typeof import('../src/routes/api/albums/permissions/options/+server');
  const created: string[] = [];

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
      fetch: () => Promise.resolve(Response.json({ id })),
      getClientAddress: () => '203.0.113.1',
    } as never;
  }

  async function post(user: string, body: Record<string, unknown>) {
    state.user = { id_user: user, role: user === 'w-admin' ? 'admin' : 'user' };
    try {
      const res = await route.POST(eventFor('POST', '/api/albums', { albumName: 'T', ...body }));
      const json = (await res.json()) as { id: string };
      created.push(json.id);
      return { status: res.status, id: json.id };
    } catch (thrown) {
      return { status: (thrown as { status?: number }).status ?? 500, id: null };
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
    expect(rows).toEqual([
      { kind: 'formation', value: 'ICM' },
      { kind: 'promo', value: '2026' },
    ]);
  });

  it('beyond private needs publish_outside in the NAMED association', async () => {
    expect((await post('w-two', { associationId: 'asso-b', visibility: 'unlisted' })).status).toBe(
      403
    );
    expect(
      (await post('w-two', { associationId: 'asso-b', visibility: 'authenticated' })).status
    ).toBe(403);
    expect(
      (await post('w-two', { associationId: 'asso-a', visibility: 'unlisted' })).status
    ).toBeLessThan(300);
  });

  it('an association the creator may not manage albums in is refused, 403, before Immich', async () => {
    expect((await post('w-nomanage', { associationId: 'asso-c' })).status).toBe(403);
    expect((await post('w-two', { associationId: 'asso-c' })).status).toBe(403);
    // an unknown id is a 403 for a member: it must not tell which ids exist
    expect((await post('w-two', { associationId: 'nope' })).status).toBe(403);
    expect((await post('w-two', { associationId: 42 as unknown as string })).status).toBe(400);
  });

  it('the platform admin names any association; an unknown one is a 400', async () => {
    const r = await post('w-admin', { associationId: 'asso-c', visibility: 'unlisted' });
    expect(r.status).toBeLessThan(300);
    expect(ownerOf(r.id)).toEqual(['asso-c']);
    expect((await post('w-admin', { associationId: 'nope' })).status).toBe(400);
    expect(ownerOf((await post('w-admin', {})).id)).toEqual(['mitv']);
  });

  it('the options list what the wizard may pick, with the publish right of each', async () => {
    const read = async (user: string, role = 'user') => {
      state.user = { id_user: user, role };
      const res = await options.GET(eventFor('GET', '/api/albums/permissions/options'));
      return ((await res.json()) as { associations: WizardAssociation[] }).associations;
    };
    expect(await read('w-two')).toEqual([
      { id: 'asso-a', name: 'asso-a', canPublishOutside: true },
      { id: 'asso-b', name: 'asso-b', canPublishOutside: false },
    ]);
    // a member who cannot manage albums anywhere is refused by the route before this list
    const admin = await read('w-admin', 'admin');
    expect(admin.map((x) => x.id)).toEqual(expect.arrayContaining(['asso-a', 'asso-b', 'asso-c']));
    expect(admin.every((x) => x.canPublishOutside)).toBe(true);
  });
});
