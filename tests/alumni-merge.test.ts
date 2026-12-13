/**
 * The Alumni merge's MiGallery half (`#lib/server/alumni-merge/*`, `POST /api/internal/alumni-merge`),
 * against a throwaway SQLite file, a local ES256 key standing in for Canari's handoff key, and a
 * test face key.
 *
 * What it pins (Canari's docs/wiki/profiles-and-access.md D52-D54, the owner's decision of
 * 2026-11-26 item 9): the duplicate's favourites, grants on both sides, album grants and locale
 * move; its face enrolment moves WITH its consent rows, unchanged, every sealed template re-sealed
 * for the target and opening only there, and nothing journalled to Immich for the moved link; when
 * the target already holds face data it keeps it and the duplicate's is erased and journalled; the
 * duplicate is gone; a replay is `absent`; the erase-only mode moves nothing; a duplicate admin and
 * an unreadable template are refused writing nothing; a missing face key is retried writing nothing;
 * every token refusal; the schema walk over every table naming a user; no log line carries a full
 * subject, a name or a token. And (the review of 2026-11-29): the most recent expressed will wins -
 * a target that withdrew AFTER the duplicate's consent keeps its side and the duplicate's enrolment
 * is erased; a target holding only leftover selection-pass rows keeps its side, never a 500; the
 * grants the duplicate gave move only with its face; the duplicate's crop directory is owed in the
 * transaction and finished by the next erasure pass after a crash; the route file itself answers.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomBytes as cryptoRandomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from 'jose';
import { removeTempDir } from './test-helpers';

const ISSUER = 'https://canari.example';
const FACE_KEY_HEX = 'ab'.repeat(32);

vi.mock('#lib/server/env.ts', () => ({
  env: {
    CANARI_HANDOFF_ISSUER: 'https://canari.example',
    FACE_STORE_KEY: 'ab'.repeat(32),
    IMMICH_BASE_URL: 'http://immich.test',
    IMMICH_API_KEY: 'k',
  },
}));

let database: typeof import('#lib/db/database.ts');
let erasure: typeof import('#lib/server/face-erasure.ts');
let crops: typeof import('#lib/server/face-crop.ts');
let route: typeof import('../src/routes/api/internal/alumni-merge/+server.ts');
let endpoint: typeof import('#lib/server/alumni-merge/endpoint.ts');
let merge: typeof import('#lib/server/alumni-merge/merge.ts');
let sealing: typeof import('#lib/server/face-seal.ts');
let envModule: typeof import('#lib/server/env.ts');
let dbDir: string;
let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
let publicJwk: Record<string, unknown>;
const logged: string[] = [];

const subject = () => cryptoRandomBytes(32).toString('hex');
let DUP: string;
let TARGET: string;
let OTHER: string;
const MODEL = 'buffalo_l';
const faceKey = Buffer.from(FACE_KEY_HEX, 'hex');

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-alumni-merge-'));
  process.env.DATABASE_PATH = join(dbDir, 'merge.db');
  process.env.LOG_LEVEL = 'debug';
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    });
  }
  // Immich is never reached: a journalled erasure's run meets a refusal and is retried later.
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }));
  const pair = await generateKeyPair('ES256');
  privateKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  publicJwk = jwk;
  keys = createLocalJWKSet({ keys: [jwk] });
  database = await import('#lib/db/database.ts');
  envModule = await import('#lib/server/env.ts');
  sealing = await import('#lib/server/face-seal.ts');
  merge = await import('#lib/server/alumni-merge/merge.ts');
  endpoint = await import('#lib/server/alumni-merge/endpoint.ts');
  erasure = await import('#lib/server/face-erasure.ts');
  crops = await import('#lib/server/face-crop.ts');
  route = await import('../src/routes/api/internal/alumni-merge/+server.ts');
});

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.LOG_LEVEL;
  database.resetDatabase();
  removeTempDir(dbDir);
});

const db = () => database.getDatabase();

async function token(
  claims: Record<string, unknown>,
  opts: { typ?: string; iss?: string; aud?: string; iat?: number; exp?: number } = {}
): Promise<string> {
  const iat = opts.iat ?? Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', typ: opts.typ ?? 'canari-merge+jwt', kid: 'k1' })
    .setIssuer(opts.iss ?? ISSUER)
    .setAudience(opts.aud ?? 'migallery')
    .setIssuedAt(iat)
    .setExpirationTime(opts.exp ?? iat + 60)
    .sign(privateKey);
}

async function call(
  claims: Record<string, unknown> = { mode: 'transfer', dup: DUP, target: TARGET, jti: 'job-1' },
  opts: Parameters<typeof token>[1] = {}
) {
  return endpoint.handleAlumniMergeCall({
    authorization: `Bearer ${await token(claims, opts)}`,
    keys,
  });
}

function addUser(id: string, fields: Record<string, unknown> = {}) {
  const row = {
    name: 'Bea Martin',
    first_name: 'Bea',
    last_name: 'Martin',
    role: 'user',
    promo: 2019,
    formation: 'ICM',
    locale: null,
    photos_id: null,
    photos_asset_id: null,
    photos_asset_source: null,
    ...fields,
  };
  db()
    .prepare(
      `INSERT INTO users (id_user, name, first_name, last_name, role, promo, formation, locale,
         photos_id, photos_asset_id, photos_asset_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      row.name,
      row.first_name,
      row.last_name,
      row.role,
      row.promo,
      row.formation,
      row.locale,
      row.photos_id,
      row.photos_asset_id,
      row.photos_asset_source
    );
}

const embedding = (seed: number) =>
  new Uint8Array(Array.from({ length: 16 }, (_, i) => (seed + i) % 256));

/** A full face enrolment for `userId`: link, consent, references, negative, ledger, matches. */
function enrol(userId: string, person: string, consentAt = 1_700_000_000_000) {
  db()
    .prepare(
      "UPDATE users SET photos_id = ?, photos_asset_id = 'asset-avatar', photos_asset_source = 'chosen' WHERE id_user = ?"
    )
    .run(person, userId);
  db()
    .prepare(
      "INSERT INTO face_consents (user_id, created_at, version, source) VALUES (?, ?, '2026-10-31', 'selfie')"
    )
    .run(userId, consentAt);
  for (const seed of [1, 2]) {
    db()
      .prepare(
        "INSERT INTO face_references (user_id, model, source, sealed, created_at) VALUES (?, ?, 'selfie', ?, 1)"
      )
      .run(
        userId,
        MODEL,
        sealing.seal(faceKey, sealing.referenceContext(userId, MODEL), embedding(seed))
      );
  }
  db()
    .prepare(
      "INSERT INTO face_negatives (user_id, model, asset_id, face_index, sealed, created_at) VALUES (?, ?, 'neg-asset', 0, ?, 1)"
    )
    .run(
      userId,
      MODEL,
      sealing.seal(faceKey, sealing.negativeContext(userId, MODEL), embedding(9))
    );
  db()
    .prepare(
      "INSERT INTO face_reference_ledger (user_id, model, version, saved_at, source, sealed, created_at) VALUES (?, ?, 1, 1, 'photo', ?, 1)"
    )
    .run(
      userId,
      MODEL,
      sealing.seal(faceKey, sealing.referenceContext(userId, MODEL), embedding(5))
    );
  db()
    .prepare(
      `INSERT INTO face_matches (asset_id, face_index, model, user_id, distance, band, state, created_at)
       VALUES (?, 0, ?, ?, 0.3, 'auto', 'confirmed', 1)`
    )
    .run(`m-${userId.slice(0, 6)}`, MODEL, userId);
  db()
    .prepare(
      'INSERT INTO face_reference_selection (user_id, model, version, selected_at) VALUES (?, ?, 1, 1)'
    )
    .run(userId, MODEL);
}

const FACE_TABLES = [
  'face_consents',
  'face_references',
  'face_negatives',
  'face_reference_ledger',
  'face_reference_selection',
  'face_match_ledger',
  'face_avatar_ledger',
  'face_rematch_pending',
  'face_matches',
] as const;

const count = (table: string, where: string, ...args: unknown[]) =>
  (
    db()
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)
      .get(...(args as never[])) as {
      n: number;
    }
  ).n;
const userRow = (id: string) =>
  db().prepare('SELECT * FROM users WHERE id_user = ?').get(id) as Record<string, unknown> | null;

beforeEach(() => {
  DUP = subject();
  TARGET = subject();
  OTHER = subject();
  db().exec(`
    DELETE FROM face_matches; DELETE FROM face_references; DELETE FROM face_negatives;
    DELETE FROM face_reference_ledger; DELETE FROM face_reference_selection; DELETE FROM face_consents;
    DELETE FROM face_erasures; DELETE FROM face_crop_erasures; DELETE FROM face_match_ledger;
    DELETE FROM face_avatar_ledger; DELETE FROM face_rematch_pending;
    DELETE FROM album_permissions; DELETE FROM albums;
    DELETE FROM user_favorites; DELETE FROM photo_access_permissions; DELETE FROM sessions;
    DELETE FROM handoff_redemptions; DELETE FROM users;`);
  db().exec("INSERT INTO albums (id, name) VALUES ('album-1', 'A'), ('album-2', 'B')");
  logged.length = 0;
});

describe('the transfer', () => {
  it('moves everything the duplicate owns onto a target created here, and erases the duplicate', async () => {
    addUser(DUP, { locale: 'en' });
    addUser(OTHER, { name: 'Alex Durand' });
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001');
    db()
      .prepare("INSERT INTO user_favorites (user_id, asset_id) VALUES (?, 'fav-1'), (?, 'fav-2')")
      .run(DUP, DUP);
    db()
      .prepare(
        'INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?), (?, ?)'
      )
      .run(DUP, OTHER, OTHER, DUP);
    db()
      .prepare(
        "INSERT INTO album_permissions (album_id, kind, value) VALUES ('album-1', 'user', ?)"
      )
      .run(DUP);
    db()
      .prepare(
        "INSERT INTO sessions (token, id_user, created_at, expires_at) VALUES ('s-dup', ?, 1, 9999999999)"
      )
      .run(DUP);
    const consentBefore = db()
      .prepare(
        'SELECT created_at, version, source, withdrawn_at FROM face_consents WHERE user_id = ?'
      )
      .get(DUP);

    const r = await call();
    expect(r).toEqual({ status: 200, body: { outcome: 'transferred' } });

    const target = userRow(TARGET)!;
    expect(target).toMatchObject({
      name: 'Bea Martin',
      promo: 2019,
      formation: 'ICM',
      role: 'user',
      locale: 'en',
      photos_id: 'bbbbbbbb-0000-4000-8000-000000000001',
      photos_asset_id: 'asset-avatar',
      photos_asset_source: 'chosen',
    });
    expect(userRow(DUP)).toBeNull();
    expect(count('user_favorites', 'user_id = ?', TARGET)).toBe(2);
    expect(
      count('photo_access_permissions', 'owner_id = ? AND authorized_id = ?', TARGET, OTHER)
    ).toBe(1);
    expect(
      count('photo_access_permissions', 'owner_id = ? AND authorized_id = ?', OTHER, TARGET)
    ).toBe(1);
    expect(count('album_permissions', "kind = 'user' AND value = ?", TARGET)).toBe(1);
    expect(count('album_permissions', "kind = 'user' AND value = ?", DUP)).toBe(0);
    expect(count('sessions', 'id_user = ?', DUP)).toBe(0);

    // The enrolment and its consent moved TOGETHER, the consent unchanged.
    expect(
      db()
        .prepare(
          'SELECT created_at, version, source, withdrawn_at FROM face_consents WHERE user_id = ?'
        )
        .get(TARGET)
    ).toEqual(consentBefore);
    for (const table of FACE_TABLES) {
      expect(count(table, 'user_id = ?', DUP), table).toBe(0);
    }
    expect(count('face_references', 'user_id = ?', TARGET)).toBe(2);
    expect(count('face_negatives', 'user_id = ?', TARGET)).toBe(1);
    expect(count('face_reference_ledger', 'user_id = ?', TARGET)).toBe(1);
    expect(count('face_matches', 'user_id = ?', TARGET)).toBe(1);
    expect(count('face_reference_selection', 'user_id = ?', TARGET)).toBe(1);
    // No face row without its consent.
    for (const table of FACE_TABLES) {
      expect(
        count(
          table,
          'user_id NOT IN (SELECT user_id FROM face_consents WHERE withdrawn_at IS NULL)'
        ),
        table
      ).toBe(0);
    }
    // Re-sealed: the templates open for the target, and no longer for the duplicate.
    const refs = db()
      .prepare('SELECT sealed FROM face_references WHERE user_id = ? ORDER BY id')
      .all(TARGET) as Array<{ sealed: Uint8Array }>;
    expect(
      Array.from(sealing.unseal(faceKey, sealing.referenceContext(TARGET, MODEL), refs[0].sealed))
    ).toEqual(Array.from(embedding(1)));
    expect(() =>
      sealing.unseal(faceKey, sealing.referenceContext(DUP, MODEL), refs[0].sealed)
    ).toThrow();
    const neg = db().prepare('SELECT sealed FROM face_negatives WHERE user_id = ?').get(TARGET) as {
      sealed: Uint8Array;
    };
    expect(
      Array.from(sealing.unseal(faceKey, sealing.negativeContext(TARGET, MODEL), neg.sealed))
    ).toEqual(Array.from(embedding(9)));
    const led = db()
      .prepare('SELECT sealed FROM face_reference_ledger WHERE user_id = ?')
      .get(TARGET) as { sealed: Uint8Array };
    expect(
      Array.from(sealing.unseal(faceKey, sealing.referenceContext(TARGET, MODEL), led.sealed))
    ).toEqual(Array.from(embedding(5)));
    // Nothing journalled to Immich for the moved link, and no crop erasure left owed.
    expect(count('face_erasures', '1 = 1')).toBe(0);
    expect(count('face_crop_erasures', '1 = 1')).toBe(0);
  });

  it('keeps the target`s own face data and erases the duplicate`s, journalled', async () => {
    addUser(DUP);
    addUser(TARGET, { locale: 'fr' });
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001');
    enrol(TARGET, 'bbbbbbbb-0000-4000-8000-000000000002', 1_600_000_000_000);
    const r = await call();
    expect(r.body).toEqual({ outcome: 'transferred' });
    expect(userRow(TARGET)).toMatchObject({
      photos_id: 'bbbbbbbb-0000-4000-8000-000000000002',
      locale: 'fr',
    });
    expect(
      count('face_consents', 'user_id = ? AND created_at = ?', TARGET, 1_600_000_000_000)
    ).toBe(1);
    expect(count('face_consents', 'user_id = ?', TARGET)).toBe(1);
    expect(count('face_references', 'user_id = ?', TARGET)).toBe(2);
    for (const table of FACE_TABLES) {
      expect(count(table, 'user_id = ?', DUP), table).toBe(0);
    }
    expect(db().prepare('SELECT person_id, reason FROM face_erasures').all()).toEqual([
      { person_id: 'bbbbbbbb-0000-4000-8000-000000000001', reason: 'account_deletion' },
    ]);
  });

  it('drops a grant the target would hold to itself, and never carries a role', async () => {
    addUser(DUP, { role: 'mitviste' });
    addUser(TARGET);
    db()
      .prepare(
        'INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?), (?, ?)'
      )
      .run(DUP, TARGET, TARGET, DUP);
    const r = await call();
    expect(r.body).toEqual({ outcome: 'transferred' });
    expect(count('photo_access_permissions', '1 = 1')).toBe(0);
    expect(userRow(TARGET)!.role).toBe('user');
    expect(logged.some((l) => l.includes('role is not carried') && l.includes('mitviste'))).toBe(
      true
    );
  });

  it('a replay after a success is `absent` and moves nothing twice', async () => {
    addUser(DUP);
    db().prepare("INSERT INTO user_favorites (user_id, asset_id) VALUES (?, 'fav-1')").run(DUP);
    expect((await call()).body).toEqual({ outcome: 'transferred' });
    db().prepare('DELETE FROM user_favorites WHERE user_id = ?').run(TARGET);
    expect(await call()).toEqual({ status: 200, body: { outcome: 'absent' } });
    expect(count('user_favorites', 'user_id = ?', TARGET)).toBe(0);
    expect(userRow(TARGET)).not.toBeNull();
  });

  it('a duplicate that never signed in here is `absent`, and creates no target', async () => {
    expect(await call()).toEqual({ status: 200, body: { outcome: 'absent' } });
    expect(userRow(TARGET)).toBeNull();
  });
});

describe('the erase-only mode', () => {
  it('logs the association memberships the erasure drops, with their rights, and drops them', async () => {
    addUser(DUP);
    db()
      .prepare('INSERT OR IGNORE INTO associations (id, name, created_at) VALUES (?, ?, 1)')
      .run('a-x', 'X');
    db()
      .prepare(
        'INSERT INTO association_members (association_id, id_user, can_upload, can_moderate, created_at) VALUES (?, ?, 1, 1, 1)'
      )
      .run('a-x', DUP);
    logged.length = 0;
    await call({ dup: DUP, jti: 'job-membership', mode: 'erase' });
    const line = logged.find((l) => l.includes('association memberships are dropped'));
    expect(line).toContain('"memberships":1');
    expect(line).toContain('"upload":1');
    expect(line).toContain('"moderate":1');
    expect(count('association_members', "id_user = '" + DUP + "'")).toBe(0);
  });

  it('erases the duplicate and moves nothing', async () => {
    addUser(DUP);
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001');
    db().prepare("INSERT INTO user_favorites (user_id, asset_id) VALUES (?, 'fav-1')").run(DUP);
    const r = await call({ dup: DUP, jti: 'job-2', mode: 'erase' });
    expect(r).toEqual({ status: 200, body: { outcome: 'erased' } });
    expect(userRow(DUP)).toBeNull();
    expect(userRow(TARGET)).toBeNull();
    expect(count('user_favorites', '1 = 1')).toBe(0);
    for (const table of FACE_TABLES) {
      expect(count(table, '1 = 1'), table).toBe(0);
    }
    expect(count('face_erasures', '1 = 1')).toBe(1);
    expect((await call({ dup: DUP, jti: 'job-2', mode: 'erase' })).body).toEqual({
      outcome: 'absent',
    });
  });

  it('an erase token naming a target is refused (Canari blanks it with the person)', async () => {
    addUser(DUP);
    const r = await call({ dup: DUP, target: TARGET, jti: 'job-5', mode: 'erase' });
    expect(r).toEqual({ status: 401, body: { outcome: 'invalid' } });
    expect(userRow(DUP)).not.toBeNull();
  });

  it('an unknown mode is refused', async () => {
    addUser(DUP);
    const r = await call({ dup: DUP, target: TARGET, jti: 'job-3', mode: 'merge-all' });
    expect(r).toEqual({ status: 401, body: { outcome: 'invalid' } });
    expect(userRow(DUP)).not.toBeNull();
  });
});

describe('the refusals on this site`s state write nothing', () => {
  it('a duplicate administrator is refused (the last-admin guard is never what decides)', async () => {
    addUser(DUP, { role: 'admin' });
    addUser(OTHER, { role: 'admin' });
    const r = await call();
    expect(r).toEqual({ status: 409, body: { code: 'ALUMNI_MERGE_DUPLICATE_IS_ADMIN' } });
    expect(userRow(DUP)).not.toBeNull();
    expect(userRow(TARGET)).toBeNull();
  });

  it('an erase against a duplicate administrator is refused too, writing nothing', async () => {
    addUser(DUP, { role: 'admin' });
    addUser(OTHER, { role: 'admin' });
    const r = await call({ dup: DUP, jti: 'job-6', mode: 'erase' });
    expect(r).toEqual({ status: 409, body: { code: 'ALUMNI_MERGE_DUPLICATE_IS_ADMIN' } });
    expect(userRow(DUP)).toMatchObject({ role: 'admin' });
  });

  it('one subject on both sides is refused', async () => {
    addUser(DUP);
    const r = await call({ mode: 'transfer', dup: DUP, target: DUP, jti: 'job-4' });
    expect(r).toEqual({ status: 409, body: { code: 'ALUMNI_MERGE_SAME_SUBJECT' } });
    expect(userRow(DUP)).not.toBeNull();
  });

  it('a template that does not open is refused, and the transaction rolls back', async () => {
    addUser(DUP);
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001');
    db()
      .prepare('UPDATE face_negatives SET sealed = ? WHERE user_id = ?')
      .run(new Uint8Array(64), DUP);
    const r = await call();
    expect(r).toEqual({ status: 409, body: { code: 'ALUMNI_MERGE_FACE_UNREADABLE' } });
    expect(userRow(TARGET)).toBeNull();
    expect(count('face_references', 'user_id = ?', DUP)).toBe(2);
  });

  it('no face key: 503, retried, nothing written', async () => {
    addUser(DUP);
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001');
    const saved = envModule.env.FACE_STORE_KEY;
    delete envModule.env.FACE_STORE_KEY;
    try {
      const r = await call();
      expect(r).toEqual({ status: 503, body: { code: 'FACE_STORE_KEY_UNAVAILABLE' } });
    } finally {
      envModule.env.FACE_STORE_KEY = saved;
    }
    expect(userRow(DUP)).not.toBeNull();
    expect(userRow(TARGET)).toBeNull();
  });
});

describe('the token', () => {
  beforeEach(() => addUser(DUP));
  const untouched = () => expect(userRow(DUP)).not.toBeNull();

  it('no Authorization header is refused', async () => {
    const r = await endpoint.handleAlumniMergeCall({ authorization: null, keys });
    expect(r.status).toBe(401);
    untouched();
  });

  it('a handoff token (another typ) is refused', async () => {
    expect((await call(undefined, { typ: 'canari-handoff+jwt' })).status).toBe(401);
    untouched();
  });

  it('another audience, another issuer, an expired token, a too-long one are refused', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await call(undefined, { aud: 'sky' })).body).toEqual({ outcome: 'wrong_audience' });
    expect((await call(undefined, { iss: 'https://evil.example' })).body).toEqual({
      outcome: 'wrong_issuer',
    });
    expect((await call(undefined, { iat: now - 600, exp: now - 540 })).body).toEqual({
      outcome: 'expired',
    });
    expect((await call(undefined, { iat: now, exp: now + 3600 })).body).toEqual({
      outcome: 'too_long',
    });
    untouched();
  });

  it('a token signed by another key is refused', async () => {
    const other = await generateKeyPair('ES256');
    const forged = await new SignJWT({ mode: 'transfer', dup: DUP, target: TARGET, jti: 'x' })
      .setProtectedHeader({ alg: 'ES256', typ: 'canari-merge+jwt', kid: 'k1' })
      .setIssuer(ISSUER)
      .setAudience('migallery')
      .setIssuedAt()
      .setExpirationTime('60s')
      .sign(other.privateKey);
    const r = await endpoint.handleAlumniMergeCall({ authorization: `Bearer ${forged}`, keys });
    expect(r).toEqual({ status: 401, body: { outcome: 'invalid' } });
    untouched();
  });

  it('a claim missing is refused', async () => {
    expect((await call({ mode: 'transfer', dup: DUP, jti: 'x' })).status).toBe(401);
    untouched();
  });

  it('a token without `mode` is refused (it has no default)', async () => {
    const r = await call({ dup: DUP, target: TARGET, jti: 'x' });
    expect(r).toEqual({ status: 401, body: { outcome: 'invalid' } });
    untouched();
  });

  it('keys that cannot be fetched answer 503', async () => {
    const r = await endpoint.handleAlumniMergeCall({
      authorization: `Bearer ${await token({ mode: 'transfer', dup: DUP, target: TARGET, jti: 'x' })}`,
      keys: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    expect(r).toEqual({ status: 503, body: { outcome: 'keys_unavailable' } });
    untouched();
  });

  it('a deployment that trusts no Canari issuer answers 503 not_configured', async () => {
    const saved = envModule.env.CANARI_HANDOFF_ISSUER;
    delete envModule.env.CANARI_HANDOFF_ISSUER;
    try {
      const r = await endpoint.handleAlumniMergeCall({
        authorization: `Bearer ${await token({ mode: 'transfer', dup: DUP, target: TARGET, jti: 'x' })}`,
      });
      expect(r).toEqual({ status: 503, body: { outcome: 'not_configured' } });
    } finally {
      envModule.env.CANARI_HANDOFF_ISSUER = saved;
    }
    untouched();
  });
});

describe('what the logs carry', () => {
  it('no full subject, no name, no token - prefixes and counts only', async () => {
    addUser(DUP);
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001');
    const t = await token({ mode: 'transfer', dup: DUP, target: TARGET, jti: 'job-log' });
    await endpoint.handleAlumniMergeCall({ authorization: `Bearer ${t}`, keys });
    const all = logged.join('\n');
    expect(all).toContain(DUP.slice(0, 8));
    expect(all).not.toContain(DUP);
    expect(all).not.toContain(TARGET);
    expect(all).not.toContain('Martin');
    expect(all).not.toContain(t);
  });
});

/** A crop directory for `userId` with one file, as lot A6 caches them. */
function seedCrops(userId: string): string {
  const dir = crops.memberCropDir(userId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'asset_0.webp'), 'crop');
  return dir;
}

describe('the most recent expressed will wins (charter principle 1)', () => {
  it('a target that withdrew AFTER the duplicate consented keeps its side: the enrolment is erased, not moved', async () => {
    addUser(DUP);
    addUser(TARGET);
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001', 1_700_000_000_000);
    db()
      .prepare(
        "INSERT INTO face_consents (user_id, created_at, version, source, withdrawn_at) VALUES (?, 1600000000000, '2026-10-31', 'selfie', 1800000000000)"
      )
      .run(TARGET);
    addUser(OTHER, { name: 'Alex Durand' });
    db()
      .prepare('INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?)')
      .run(DUP, OTHER);

    const r = await call();
    expect(r).toEqual({ status: 200, body: { outcome: 'transferred' } });
    expect(userRow(DUP)).toBeNull();
    expect(userRow(TARGET)!.photos_id).toBeNull();
    // The target's consent is its own withdrawn row, and nothing else: no re-enrolment.
    expect(
      db()
        .prepare('SELECT created_at, withdrawn_at FROM face_consents WHERE user_id = ?')
        .all(TARGET)
    ).toEqual([{ created_at: 1_600_000_000_000, withdrawn_at: 1_800_000_000_000 }]);
    for (const table of FACE_TABLES.filter((t) => t !== 'face_consents')) {
      expect(count(table, 'user_id = ?', TARGET), table).toBe(0);
      expect(count(table, 'user_id = ?', DUP), table).toBe(0);
    }
    // The grants the duplicate gave on its face photos went with its face.
    expect(count('photo_access_permissions', '1 = 1')).toBe(0);
    // Journalled for Immich, as any erasure of a linked person.
    expect(db().prepare('SELECT person_id, reason FROM face_erasures').all()).toEqual([
      { person_id: 'bbbbbbbb-0000-4000-8000-000000000001', reason: 'account_deletion' },
    ]);
    expect(logged.some((l) => l.includes('target_withdrew_later'))).toBe(true);
  });

  it('a withdrawal OLDER than the duplicate`s consent is overridden by it: the enrolment moves', async () => {
    addUser(DUP);
    addUser(TARGET);
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001', 1_700_000_000_000);
    db()
      .prepare(
        "INSERT INTO face_consents (user_id, created_at, version, source, withdrawn_at) VALUES (?, 1500000000000, '2026-10-31', 'selfie', 1600000000000)"
      )
      .run(TARGET);
    expect((await call()).body).toEqual({ outcome: 'transferred' });
    expect(userRow(TARGET)!.photos_id).toBe('bbbbbbbb-0000-4000-8000-000000000001');
    expect(count('face_references', 'user_id = ?', TARGET)).toBe(2);
    expect(count('face_consents', 'user_id = ? AND withdrawn_at IS NULL', TARGET)).toBe(1);
    expect(count('face_erasures', '1 = 1')).toBe(0);
  });
});

describe('the privacy-safe edges of the consent rule', () => {
  /** The duplicate enrolled with a consent of `source` at `at`; the target withdrew at `withdrawnAt`. */
  function seed(source: string, at: number, withdrawnAt: number) {
    addUser(DUP);
    addUser(TARGET);
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001', at);
    db().prepare('UPDATE face_consents SET source = ? WHERE user_id = ?').run(source, DUP);
    db()
      .prepare(
        "INSERT INTO face_consents (user_id, created_at, version, source, withdrawn_at) VALUES (?, 1500000000000, '2026-10-31', 'selfie', ?)"
      )
      .run(TARGET, withdrawnAt);
  }
  const erasedNotMoved = () => {
    expect(userRow(TARGET)!.photos_id).toBeNull();
    expect(count('face_references', 'user_id = ?', TARGET)).toBe(0);
    expect(count('face_consents', 'user_id = ? AND withdrawn_at IS NULL', TARGET)).toBe(0);
    expect(logged.some((l) => l.includes('target_withdrew_later'))).toBe(true);
  };

  it('a withdrawal at the same instant as the selfie consent wins: erased, not moved', async () => {
    seed('selfie', 1_700_000_000_000, 1_700_000_000_000);
    expect((await call()).body).toEqual({ outcome: 'transferred' });
    erasedNotMoved();
  });

  it.each(['admin', 'legacy'])(
    'a later `%s` consent of the duplicate does not outrank the target`s withdrawal',
    async (source) => {
      seed(source, 1_800_000_000_000, 1_700_000_000_000);
      expect((await call()).body).toEqual({ outcome: 'transferred' });
      erasedNotMoved();
    }
  );

  it('a later selfie consent does: the enrolment moves', async () => {
    seed('selfie', 1_800_000_000_000, 1_700_000_000_000);
    expect((await call()).body).toEqual({ outcome: 'transferred' });
    expect(userRow(TARGET)!.photos_id).toBe('bbbbbbbb-0000-4000-8000-000000000001');
  });
});

describe('a target holding only leftover selection-pass rows', () => {
  const LEFTOVERS: Record<string, string> = {
    face_reference_selection:
      'INSERT INTO face_reference_selection (user_id, model, version, selected_at) VALUES (?, ?, 1, 1)',
    face_match_ledger: `INSERT INTO face_match_ledger (user_id, model, version, saved_at, asset_id, face_index, distance, band, created_at)
       VALUES (?, ?, 1, 1, 'm-leftover', 0, 0.3, 'auto', 1)`,
    face_avatar_ledger:
      'INSERT INTO face_avatar_ledger (user_id, version, saved_at) VALUES (?, 1, 1)',
    face_rematch_pending:
      'INSERT INTO face_rematch_pending (user_id, model, since) VALUES (?, ?, 1)',
  };
  for (const [table, insert] of Object.entries(LEFTOVERS)) {
    it(`${table}: target_kept, deterministically - the leftover untouched, never a 500`, async () => {
      addUser(DUP);
      addUser(TARGET);
      enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001');
      db()
        .prepare(insert)
        .run(...((table === 'face_avatar_ledger' ? [TARGET] : [TARGET, MODEL]) as never[]));
      const r = await call();
      expect(r).toEqual({ status: 200, body: { outcome: 'transferred' } });
      expect(count(table, 'user_id = ?', TARGET)).toBe(1);
      expect(userRow(TARGET)!.photos_id).toBeNull();
      expect(count('face_references', 'user_id = ?', TARGET)).toBe(0);
      expect(count('face_consents', 'user_id = ?', TARGET)).toBe(0);
      expect(userRow(DUP)).toBeNull();
      expect(logged.some((l) => l.includes('target_face'))).toBe(true);
      // A replay is absent, as every other.
      expect((await call()).body).toEqual({ outcome: 'absent' });
    });
  }
});

describe('the grants the duplicate gave follow its face', () => {
  it('a duplicate with no face: the grants it gave are erased, never laid on the target', async () => {
    addUser(DUP);
    addUser(TARGET);
    addUser(OTHER, { name: 'Alex Durand' });
    db()
      .prepare(
        'INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?), (?, ?)'
      )
      .run(DUP, OTHER, OTHER, DUP);
    expect((await call()).body).toEqual({ outcome: 'transferred' });
    expect(count('photo_access_permissions', 'owner_id = ?', TARGET)).toBe(0);
    // The grant the duplicate RECEIVED is about another person's face: it moves.
    expect(
      count('photo_access_permissions', 'owner_id = ? AND authorized_id = ?', OTHER, TARGET)
    ).toBe(1);
  });

  it('a target keeping its own face: the duplicate`s grants go with the duplicate`s face', async () => {
    addUser(DUP);
    addUser(TARGET);
    addUser(OTHER, { name: 'Alex Durand' });
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001');
    enrol(TARGET, 'bbbbbbbb-0000-4000-8000-000000000002', 1_600_000_000_000);
    db()
      .prepare('INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?)')
      .run(DUP, OTHER);
    expect((await call()).body).toEqual({ outcome: 'transferred' });
    expect(count('photo_access_permissions', '1 = 1')).toBe(0);
  });
});

describe('the duplicate`s crops are owed in the transaction', () => {
  it('a merge deletes the duplicate`s crop directory and leaves nothing owed', async () => {
    addUser(DUP);
    enrol(DUP, 'bbbbbbbb-0000-4000-8000-000000000001');
    const dir = seedCrops(DUP);
    expect((await call()).body).toEqual({ outcome: 'transferred' });
    expect(existsSync(dir)).toBe(false);
    expect(count('face_crop_erasures', '1 = 1')).toBe(0);
  });

  it('a crash between the COMMIT and the file deletion is finished by the next erasure pass', async () => {
    addUser(DUP);
    const dir = seedCrops(DUP);
    // The transaction of a deletion, committed, and then nothing: the process died.
    erasure.inTransaction(db(), () => erasure.deleteUserAccountRows(db(), DUP));
    expect(userRow(DUP)).toBeNull();
    expect(existsSync(dir)).toBe(true);
    expect(count('face_crop_erasures', 'user_id = ?', DUP)).toBe(1);

    // The worker's next pass (its first tick after a restart).
    await erasure.runFaceErasures(vi.fn() as never);
    expect(existsSync(dir)).toBe(false);
    expect(count('face_crop_erasures', '1 = 1')).toBe(0);
    expect(logged.some((l) => l.includes('left by an interrupted request was finished'))).toBe(
      true
    );
  });

  it('deleteUserAccount goes through the same path: nothing owed after it', () => {
    addUser(DUP);
    const dir = seedCrops(DUP);
    expect(erasure.deleteUserAccount(db(), DUP)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(count('face_crop_erasures', '1 = 1')).toBe(0);
  });
});

describe('the route file', () => {
  const JWKS_URL = 'http://canari.test/api/auth/handoff/jwks';

  it('answers through `POST`, no-store, with the token as its only gate', async () => {
    addUser(DUP);
    // The route reads its trust from the configuration: Canari's JWKS, served here.
    const jwkSet = { keys: [publicJwk] };
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
      String(input) === JWKS_URL
        ? new Response(JSON.stringify(jwkSet), { headers: { 'content-type': 'application/json' } })
        : new Response('{}', { status: 500 })
    );
    envModule.env.CANARI_HANDOFF_JWKS = JWKS_URL;
    const post = (authorization: string | null) =>
      route.POST({
        request: new Request('http://migallery.test/api/internal/alumni-merge', {
          method: 'POST',
          headers: authorization ? { authorization } : {},
          body: '{}',
        }),
      } as never);
    try {
      const refused = await post(null);
      expect(refused.status).toBe(401);
      expect(await refused.json()).toEqual({ outcome: 'invalid' });
      expect(userRow(DUP)).not.toBeNull();

      const ok = await post(
        `Bearer ${await token({ mode: 'transfer', dup: DUP, target: TARGET, jti: 'job-route' })}`
      );
      expect(ok.status).toBe(200);
      expect(ok.headers.get('cache-control')).toBe('no-store');
      expect(await ok.json()).toEqual({ outcome: 'transferred' });
      expect(userRow(DUP)).toBeNull();
    } finally {
      delete envModule.env.CANARI_HANDOFF_JWKS;
      vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }));
    }
  });
});

describe('the schema walk', () => {
  it('every table that names a user is in the merge`s allowlist, and nothing else is', () => {
    const tables = (
      db()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((t) => t.name);
    const USER_COLUMN =
      /^(id_user|user_id|owner_id|created_by|authorized_id|impersonated_id_user|sub|actor)$/;
    const naming = tables.filter((t) =>
      (db().prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).some((c) =>
        USER_COLUMN.test(c.name)
      )
    );
    // album_permissions names a user in `value` when kind = 'user': listed by hand, as it is here.
    const expected = [...naming, 'album_permissions'].sort();
    expect(Object.keys(merge.ALUMNI_MERGE_TABLES).sort()).toEqual(expected);
  });
});
