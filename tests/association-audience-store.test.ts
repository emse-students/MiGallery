/**
 * The stored default audience: the migration that seeds it (`user_version` 11 -> 12, additive,
 * seeded MiTV -> ICM and MiProd -> ISMIN, never overwriting an admin's row), the server module, the
 * admin route (admin only, typed refusals, audited) and the options endpoint that hands the defaults
 * to the wizard and the editor. Against a throwaway SQLite file and the REAL handlers.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';

let dbDir: string;
let file: string;
let database: typeof import('#lib/db/database.ts');
let store: typeof import('#lib/server/association-audience.ts');
let migration: typeof import('#lib/db/audience-defaults-migration.ts');
let route: typeof import('../src/routes/api/admin/associations/[id]/audience/+server');
let adminKey: string;
let writeKey: string;
type Db = ReturnType<typeof database.getDatabase>;

const version = (db: Db) =>
  (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const rows = (db: Db) =>
  db
    .prepare(
      'SELECT association_id, formations, promo_back FROM association_audience_defaults ORDER BY association_id'
    )
    .all() as Array<{ association_id: string; formations: string; promo_back: number }>;

function event(method: string, id: string, body?: unknown, key = adminKey) {
  const url = new URL(`http://gallery.test/api/admin/associations/${id}/audience`);
  return {
    request: new Request(url, {
      method,
      headers: { 'x-api-key': key, 'content-type': 'application/json' },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    }),
    url,
    params: { id },
    locals: {},
    cookies: { get: () => undefined },
    fetch,
    getClientAddress: () => '203.0.113.1',
  } as unknown as never;
}

async function statusOf(run: Response | Promise<Response>): Promise<number> {
  try {
    return (await run).status;
  } catch (thrown) {
    return (thrown as { status?: number }).status ?? 500;
  }
}

/** Put the file back to before the audience migration: version 11, no seeded row. */
function rewind(db: Db) {
  db.exec('DELETE FROM association_audience_defaults; PRAGMA user_version = 11;');
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-audience-'));
  file = join(dbDir, 'audience.db');
  process.env.DATABASE_PATH = file;
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  database = await import('#lib/db/database.ts');
  store = await import('#lib/server/association-audience.ts');
  migration = await import('#lib/db/audience-defaults-migration.ts');
  route = await import('../src/routes/api/admin/associations/[id]/audience/+server');
  const db = database.getDatabase();
  const keys = await import('#lib/db/api-keys.ts');
  adminKey = keys.createApiKey('admin for tests', ['admin']).rawKey;
  writeKey = keys.createApiKey('writer for tests', ['write']).rawKey;
  const assoc = db.prepare(
    'INSERT INTO associations (id, name, city, created_at) VALUES (?, ?, ?, 1)'
  );
  assoc.run('miprod-slug', 'MiProd', 'gardanne');
  assoc.run('bde', 'BDE', 'saint-etienne');
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('the migration (user_version 11 -> 12)', () => {
  it('is at 12 after a fresh start, with the table and no row (MiProd did not exist at the seed)', () => {
    const db = database.getDatabase();
    expect(migration.AUDIENCE_DEFAULTS_USER_VERSION).toBe(12);
    expect(version(db)).toBe(12);
    // MiTV existed at the fresh start's seed: it got ICM, N-3
    expect(rows(db)).toEqual([{ association_id: 'mitv', formations: '["ICM"]', promo_back: 3 }]);
  });

  it('seeds MiTV -> ICM and MiProd -> ISMIN by name, with the relative N-3 window, and no other association', () => {
    const db = database.getDatabase();
    rewind(db);
    expect(migration.addAudienceDefaults(db)).toBe(true);
    expect(version(db)).toBe(12);
    expect(rows(db)).toEqual([
      { association_id: 'miprod-slug', formations: '["ISMIN"]', promo_back: 3 },
      { association_id: 'mitv', formations: '["ICM"]', promo_back: 3 },
    ]);
  });

  it('runs once, and never overwrites a row an admin wrote', () => {
    const db = database.getDatabase();
    expect(migration.addAudienceDefaults(db)).toBe(false);
    rewind(db);
    db.prepare(
      "INSERT INTO association_audience_defaults (association_id, formations, promo_back, updated_at) VALUES ('mitv', '[\"FISA\"]', 1, 1)"
    ).run();
    expect(migration.addAudienceDefaults(db)).toBe(true);
    expect(rows(db).find((r) => r.association_id === 'mitv')).toMatchObject({
      formations: '["FISA"]',
      promo_back: 1,
    });
  });

  it('is refused below 11 and changes nothing', () => {
    const db = database.getDatabase();
    db.exec('DELETE FROM association_audience_defaults; PRAGMA user_version = 10;');
    expect(migration.addAudienceDefaults(db)).toBe(false);
    expect(version(db)).toBe(10);
    expect(rows(db)).toEqual([]);
    db.exec('PRAGMA user_version = 11;');
    migration.addAudienceDefaults(db);
    expect(version(db)).toBe(12);
  });

  it('matches the seed names trimmed, without spaces and in any case', () => {
    const db = database.getDatabase();
    db.prepare('DELETE FROM associations WHERE id = ?').run('miprod-slug');
    db.prepare('INSERT INTO associations (id, name, city, created_at) VALUES (?, ?, ?, 1)').run(
      'spaced',
      '  Mi Prod ',
      'gardanne'
    );
    rewind(db);
    migration.addAudienceDefaults(db);
    expect(rows(db).find((r) => r.association_id === 'spaced')).toMatchObject({
      formations: '["ISMIN"]',
    });
    db.prepare('DELETE FROM associations WHERE id = ?').run('spaced');
  });

  it('is additive: it touches no existing table', () => {
    const db = database.getDatabase();
    const before = db.prepare('SELECT COUNT(*) AS n FROM associations').get();
    rewind(db);
    migration.addAudienceDefaults(db);
    expect(db.prepare('SELECT COUNT(*) AS n FROM associations').get()).toEqual(before);
  });
});

describe('the server module', () => {
  it('reads "no default" for an association without a row, and stores an upsert', () => {
    const db = database.getDatabase();
    expect(store.getAudienceDefault(db, 'bde')).toEqual({ formations: [], promoBack: 3 });
    expect(store.setAudienceDefault(db, 'bde', { formations: ['FISA'], promoBack: 5 })).toEqual({
      ok: true,
      audience: { formations: ['FISA'], promoBack: 5 },
    });
    expect(store.getAudienceDefault(db, 'bde')).toEqual({ formations: ['FISA'], promoBack: 5 });
    store.setAudienceDefault(db, 'bde', { formations: [], promoBack: 2 });
    expect(store.getAudienceDefault(db, 'bde')).toEqual({ formations: [], promoBack: 2 });
    // an empty default is not handed to the wizard
    expect(store.listAudienceDefaults(db).bde).toBeUndefined();
  });

  it('refuses an association that does not exist and writes nothing', () => {
    const db = database.getDatabase();
    expect(store.setAudienceDefault(db, 'nope', { formations: ['ICM'], promoBack: 3 })).toEqual({
      ok: false,
      refusal: 'association-unknown',
    });
    expect(rows(db).some((r) => r.association_id === 'nope')).toBe(false);
  });

  it('reads a corrupt row as no default instead of throwing', () => {
    const db = database.getDatabase();
    db.prepare(
      'UPDATE association_audience_defaults SET formations = ? WHERE association_id = ?'
    ).run('not json', 'mitv');
    expect(store.getAudienceDefault(db, 'mitv')).toEqual({ formations: [], promoBack: 3 });
    expect(store.listAudienceDefaults(db).mitv).toBeUndefined();
  });

  it('lists the formations the app knows: the built-in ones and every account s', () => {
    const db = database.getDatabase();
    db.prepare('INSERT INTO users (id_user, name, role, formation) VALUES (?, ?, ?, ?)').run(
      'u-f',
      'F',
      'user',
      'InfoCom'
    );
    expect(store.knownFormations(db)).toEqual(
      expect.arrayContaining(['ICM', 'ISMIN', 'FISA', 'Autre', 'InfoCom'])
    );
  });
});

describe('PUT /api/admin/associations/[id]/audience', () => {
  it('refuses anything but the admin scope, and writes nothing', async () => {
    const before = rows(database.getDatabase());
    expect(
      await statusOf(
        route.PUT(event('PUT', 'bde', { formations: ['ICM'], promoBack: 3 }, writeKey))
      )
    ).toBe(403);
    expect(rows(database.getDatabase())).toEqual(before);
  });

  it('stores the audience, answers it, and audits the change', async () => {
    const res = await route.PUT(event('PUT', 'bde', { formations: ['ICM', 'FISA'], promoBack: 4 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, formations: ['ICM', 'FISA'], promoBack: 4 });
    const db = database.getDatabase();
    expect(store.getAudienceDefault(db, 'bde')).toEqual({
      formations: ['ICM', 'FISA'],
      promoBack: 4,
    });
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM logs WHERE event_type = 'association_audience_set'")
        .get()
    ).toEqual({ n: 1 });
    const got = await route.GET(event('GET', 'bde'));
    expect(await got.json()).toEqual({ success: true, formations: ['ICM', 'FISA'], promoBack: 4 });
  });

  it.each([
    ['not json', 400],
    [{ formations: ['ICM'], promoBack: 99 }, 400],
    [{ formations: 'ICM', promoBack: 3 }, 400],
  ])('refuses the body %j with %i', async (body, status) => {
    expect(await statusOf(route.PUT(event('PUT', 'bde', body)))).toBe(status);
  });

  it('answers 404 for an unknown association', async () => {
    expect(
      await statusOf(route.PUT(event('PUT', 'nope', { formations: ['ICM'], promoBack: 3 })))
    ).toBe(404);
  });
});
