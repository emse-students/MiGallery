/**
 * Face erasure (src/lib/server/face-erasure.ts), against a throwaway SQLite file.
 *
 * What it pins: withdrawing a face (the member's or an admin's) or deleting an account removes the
 * member's OWN face data inside the request - consent, matches, the profile photo pointer, the
 * grants they gave - and, after the commit, their crops; the crop debt is written in the same
 * transaction and drained after a crash. Since 2026-12-19 there is no Immich half: `users.photos_id`
 * and the `face_erasures` journal are retired, and the crops of the A1 person layout are purged.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { removeTempDir } from './test-helpers';

let erasure: typeof import('#lib/server/face-erasure.ts');
let faceCrop: typeof import('#lib/server/face-crop.ts');
let consent: typeof import('#lib/server/face-consent.ts');
let database: typeof import('#lib/db/database.ts');
let dbDir: string;

const FACE_DIR = path.resolve('data/cache/faces');
const OLD_PERSON = 'bbbbbbbb-0000-4000-8000-000000000001';

function addUser(id: string, photoAsset: string | null = null) {
  database
    .getDatabase()
    .prepare('INSERT INTO users (id_user, name, photos_asset_id) VALUES (?, ?, ?)')
    .run(id, `Name of ${id}`, photoAsset);
}

/** A visible match of `user` on `asset`, as the engine writes one. */
function addMatch(user: string, asset: string) {
  database
    .getDatabase()
    .prepare(
      `INSERT INTO face_matches (asset_id, face_index, model, user_id, distance, band, state, created_at)
       VALUES (?, 0, 'm', ?, 0.3, 'auto', 'pending', 1)`
    )
    .run(asset, user);
}

function crops(user: string): string {
  return faceCrop.memberCropDir(user);
}

function owedCropErasures(): number {
  return (
    database.getDatabase().prepare('SELECT COUNT(*) AS n FROM face_crop_erasures').get() as {
      n: number;
    }
  ).n;
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-face-erasure-'));
  process.env.DATABASE_PATH = join(dbDir, 'face-erasure.db');
  database = await import('#lib/db/database.ts');
  erasure = await import('#lib/server/face-erasure.ts');
  faceCrop = await import('#lib/server/face-crop.ts');
  consent = await import('#lib/server/face-consent.ts');
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

beforeEach(() => {
  const db = database.getDatabase();
  db.exec(
    'DELETE FROM face_crop_erasures; DELETE FROM face_consents; DELETE FROM logs; DELETE FROM photo_access_permissions; DELETE FROM users;'
  );
});

describe('the local half', () => {
  it("a withdrawal drops the member's own face data, the profile pointer, the grants they GAVE and (after commit) the crops", () => {
    addUser('owner', 'profile-asset');
    addUser('friend');
    const db = database.getDatabase();
    consent.recordFaceConsent(db, 'owner', 'selfie');
    addMatch('owner', 'asset-1');
    addMatch('friend', 'asset-2');
    const grant = db.prepare(
      'INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?)'
    );
    grant.run('owner', 'friend');
    grant.run('friend', 'owner');
    fs.mkdirSync(crops('owner'), { recursive: true });
    fs.writeFileSync(path.join(crops('owner'), 'asset-1_0.webp'), 'x');

    const local = erasure.inTransaction(db, () =>
      erasure.eraseLocalFaceData(db, 'owner', 'withdrawal')
    );

    // The crops are files: they go AFTER the commit, so a file error cannot undo the withdrawal,
    // and the debt for them is already written.
    expect(fs.existsSync(crops('owner'))).toBe(true);
    expect(owedCropErasures()).toBe(1);
    expect(local.heldFaces).toEqual([{ assetId: 'asset-1', faceIndex: 0 }]);
    erasure.finishLocalErasure(local);

    expect(fs.existsSync(crops('owner'))).toBe(false);
    expect(owedCropErasures()).toBe(0);
    expect(
      db
        .prepare("SELECT photos_asset_id, photos_asset_source FROM users WHERE id_user = 'owner'")
        .get()
    ).toEqual({ photos_asset_id: null, photos_asset_source: null });
    expect(db.prepare("SELECT 1 FROM face_matches WHERE user_id = 'owner'").get()).toBeNull();
    // The consent row is closed, not deleted: the record of the withdrawal stays.
    expect(
      db.prepare("SELECT withdrawn_at FROM face_consents WHERE user_id = 'owner'").get()
    ).not.toEqual({ withdrawn_at: null });
    // Another member's data is untouched.
    expect(db.prepare("SELECT 1 FROM face_matches WHERE user_id = 'friend'").get()).not.toBeNull();
    // Only the grant the owner GAVE goes; the one the friend gave the owner is about the friend's face.
    expect(db.prepare('SELECT owner_id FROM photo_access_permissions').all()).toEqual([
      { owner_id: 'friend' },
    ]);
  });

  it('an admin withdrawal erases the same data', () => {
    addUser('member', 'profile-asset');
    const db = database.getDatabase();
    consent.recordFaceConsent(db, 'member', 'selfie');
    addMatch('member', 'asset-1');

    const local = erasure.inTransaction(db, () =>
      erasure.eraseLocalFaceData(db, 'member', 'admin_withdrawal')
    );
    erasure.finishLocalErasure(local);

    expect(db.prepare("SELECT 1 FROM face_matches WHERE user_id = 'member'").get()).toBeNull();
    expect(db.prepare("SELECT photos_asset_id FROM users WHERE id_user = 'member'").get()).toEqual({
      photos_asset_id: null,
    });
    expect(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM face_consents WHERE user_id = 'member' AND withdrawn_at IS NULL"
          )
          .get() as { n: number }
      ).n
    ).toBe(0);
  });

  it('a member with no face data is a clean no-op that still owes (and settles) its crops', () => {
    addUser('nobody');
    const db = database.getDatabase();
    const local = erasure.eraseLocalFaceData(db, 'nobody', 'withdrawal');
    expect(local.heldFaces).toEqual([]);
    erasure.finishLocalErasure(local);
    expect(owedCropErasures()).toBe(0);
  });

  it('an account deletion also removes the row and anonymises the audit log', () => {
    addUser('leaver');
    addUser('admin');
    const db = database.getDatabase();
    const log = db.prepare(
      'INSERT INTO logs (actor, event_type, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)'
    );
    log.run('leaver', 'upload', 'asset', 'a1', null);
    log.run('admin', 'update', 'user', 'leaver', '{"name":"Name of leaver"}');
    log.run('admin', 'update', 'album', 'alb', null);

    expect(erasure.deleteUserAccount(db, 'leaver')).toBe(true);

    expect(db.prepare("SELECT 1 FROM users WHERE id_user = 'leaver'").get()).toBeNull();
    const rows = db.prepare('SELECT actor, target_id, details FROM logs ORDER BY id').all();
    expect(rows).toEqual([
      { actor: '[deleted]', target_id: 'a1', details: null },
      { actor: 'admin', target_id: '[deleted]', details: null },
      { actor: 'admin', target_id: 'alb', details: null },
    ]);
    expect(erasure.deleteUserAccount(db, 'leaver')).toBe(false);
  });

  it('a rolled-back transaction leaves the data, the grants and the crop debt untouched', () => {
    addUser('owner', 'profile-asset');
    addUser('friend');
    const db = database.getDatabase();
    addMatch('owner', 'asset-1');
    db.prepare('INSERT INTO photo_access_permissions (owner_id, authorized_id) VALUES (?, ?)').run(
      'owner',
      'friend'
    );
    expect(() =>
      erasure.inTransaction(db, () => {
        erasure.eraseLocalFaceData(db, 'owner', 'withdrawal');
        throw new Error('boom');
      })
    ).toThrow('boom');
    expect(owedCropErasures()).toBe(0);
    expect(db.prepare('SELECT 1 FROM photo_access_permissions').all()).toHaveLength(1);
    expect(db.prepare("SELECT 1 FROM face_matches WHERE user_id = 'owner'").get()).not.toBeNull();
    expect(db.prepare("SELECT photos_asset_id FROM users WHERE id_user = 'owner'").get()).toEqual({
      photos_asset_id: 'profile-asset',
    });
  });

  it('deleting a member with a short id leaves the details of rows naming a longer one', () => {
    addUser('admin');
    const db = database.getDatabase();
    const log = db.prepare(
      'INSERT INTO logs (actor, event_type, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)'
    );
    log.run('someone', 'update', 'album', 'x', JSON.stringify({ owner: 'administrator' }));
    log.run('someone', 'update', 'album', 'y', JSON.stringify({ owner: 'admin' }));
    expect(erasure.deleteUserAccount(db, 'admin')).toBe(true);
    const rows = db.prepare('SELECT target_id, details FROM logs ORDER BY target_id').all();
    expect(rows).toEqual([
      { target_id: 'x', details: JSON.stringify({ owner: 'administrator' }) },
      { target_id: 'y', details: null },
    ]);
  });

  it('an account deletion also drops its per-user album grants and its addresses in the log', () => {
    addUser('leaver');
    const db = database.getDatabase();
    db.prepare("INSERT INTO albums (id, name) VALUES ('alb-r', 'A')").run();
    const grant = db.prepare(
      "INSERT INTO album_permissions (album_id, kind, value) VALUES ('alb-r', ?, ?)"
    );
    grant.run('user', 'leaver');
    grant.run('promo', '2024');
    db.prepare(
      "INSERT INTO logs (actor, event_type, ip) VALUES ('leaver', 'login', '203.0.113.9')"
    ).run();

    expect(erasure.deleteUserAccount(db, 'leaver')).toBe(true);

    expect(db.prepare('SELECT kind FROM album_permissions').all()).toEqual([{ kind: 'promo' }]);
    expect(db.prepare('SELECT actor, ip FROM logs').all()).toEqual([
      { actor: '[deleted]', ip: null },
    ]);
    db.prepare("DELETE FROM albums WHERE id = 'alb-r'").run();
  });
});

describe('the crop debt', () => {
  it('a debt left by a crash is finished by the next drain, and a directory that will not go stays owed', () => {
    addUser('crashed');
    const db = database.getDatabase();
    fs.mkdirSync(crops('crashed'), { recursive: true });
    fs.writeFileSync(path.join(crops('crashed'), 'asset-1_0.webp'), 'x');
    // The transaction committed, the process died before finishLocalErasure.
    erasure.eraseLocalFaceData(db, 'crashed', 'withdrawal');
    expect(owedCropErasures()).toBe(1);

    const rm = vi.spyOn(fs, 'rmSync').mockImplementation(() => {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    });
    try {
      expect(erasure.drainCropErasures(db)).toBe(0);
      expect(owedCropErasures()).toBe(1);
    } finally {
      rm.mockRestore();
    }

    expect(erasure.drainCropErasures(db)).toBe(1);
    expect(owedCropErasures()).toBe(0);
    expect(fs.existsSync(crops('crashed'))).toBe(false);
  });
});

describe('the worker', () => {
  it('purges the retired person crops at its first tick, then drains the crop debt', () => {
    vi.useFakeTimers();
    fs.mkdirSync(FACE_DIR, { recursive: true });
    const legacy = path.join(FACE_DIR, `asset-w_${OLD_PERSON}.webp`);
    fs.writeFileSync(legacy, 'x');
    try {
      erasure.startFaceErasureWorker();
      expect(fs.existsSync(legacy)).toBe(true);
      vi.advanceTimersByTime(30_000);
      expect(fs.existsSync(legacy)).toBe(false);
    } finally {
      vi.useRealTimers();
      fs.rmSync(legacy, { force: true });
    }
  });
});

describe('the retired person layout', () => {
  it('purges every crop keyed by an Immich person and nothing else', () => {
    fs.mkdirSync(FACE_DIR, { recursive: true });
    const legacy = path.join(FACE_DIR, `asset-x_${OLD_PERSON}.webp`);
    const legacyUpper = path.join(FACE_DIR, `asset-y_${OLD_PERSON.toUpperCase()}.webp`);
    const other = path.join(FACE_DIR, 'asset-x_center.webp');
    fs.writeFileSync(legacy, 'x');
    fs.writeFileSync(legacyUpper, 'x');
    fs.writeFileSync(other, 'x');
    addUser('someone');
    fs.mkdirSync(crops('someone'), { recursive: true });
    fs.writeFileSync(path.join(crops('someone'), 'asset-1_0.webp'), 'x');
    try {
      expect(faceCrop.purgeLegacyPersonCrops()).toBe(2);
      expect(fs.existsSync(legacy)).toBe(false);
      expect(fs.existsSync(legacyUpper)).toBe(false);
      expect(fs.existsSync(other)).toBe(true);
      expect(fs.existsSync(path.join(crops('someone'), 'asset-1_0.webp'))).toBe(true);
      // Idempotent.
      expect(faceCrop.purgeLegacyPersonCrops()).toBe(0);
    } finally {
      fs.rmSync(other, { force: true });
      fs.rmSync(crops('someone'), { recursive: true, force: true });
    }
  });

  it('never throws when a file will not go', () => {
    fs.mkdirSync(FACE_DIR, { recursive: true });
    const legacy = path.join(FACE_DIR, `asset-z_${OLD_PERSON}.webp`);
    fs.writeFileSync(legacy, 'x');
    const spy = vi.spyOn(fs, 'unlinkSync').mockImplementation(() => {
      throw Object.assign(new Error('perm'), { code: 'EPERM' });
    });
    try {
      expect(faceCrop.purgeLegacyPersonCrops()).toBe(0);
    } finally {
      spy.mockRestore();
      fs.rmSync(legacy, { force: true });
    }
  });
});
