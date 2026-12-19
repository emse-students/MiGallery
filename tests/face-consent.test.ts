/**
 * The face consent record (src/lib/server/face-consent.ts), against a throwaway SQLite file.
 *
 * What it pins: a new consent records its source and the terms version; the member's own agreement
 * supersedes an older `legacy` or `admin` row (nothing writes those any more, the data still holds
 * them); a withdrawal closes the row without deleting it; an account deletion takes it by cascade.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';

vi.mock('#lib/server/env.ts', () => ({ env: { IMMICH_BASE_URL: '', IMMICH_API_KEY: '' } }));

let consent: typeof import('#lib/server/face-consent.ts');
let erasure: typeof import('#lib/server/face-erasure.ts');
let database: typeof import('#lib/db/database.ts');
let legal: typeof import('#lib/legal.ts');
let dbDir: string;

function addUser(id: string) {
  database.getDatabase().prepare('INSERT INTO users (id_user, name) VALUES (?, ?)').run(id, id);
}

/** A consent row of a source nothing writes any more (they still exist in the data). */
function oldConsent(user: string, source: 'legacy' | 'admin', createdAt: number) {
  database
    .getDatabase()
    .prepare('INSERT INTO face_consents (user_id, created_at, version, source) VALUES (?, ?, ?, ?)')
    .run(
      user,
      createdAt,
      source === 'legacy' ? legal.LEGACY_CONSENT_VERSION : legal.TERMS_VERSION,
      source
    );
}

function rows() {
  return database
    .getDatabase()
    .prepare('SELECT user_id, version, source, withdrawn_at FROM face_consents ORDER BY id')
    .all() as Array<Record<string, unknown>>;
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-face-consent-'));
  process.env.DATABASE_PATH = join(dbDir, 'face-consent.db');
  database = await import('#lib/db/database.ts');
  consent = await import('#lib/server/face-consent.ts');
  erasure = await import('#lib/server/face-erasure.ts');
  legal = await import('#lib/legal.ts');
  vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
});

afterAll(() => {
  vi.unstubAllGlobals();
  database.resetDatabase();
  removeTempDir(dbDir);
});

beforeEach(() => {
  database.getDatabase().exec('DELETE FROM face_consents; DELETE FROM users;');
});

describe('a new consent', () => {
  it('records the source and the terms version in force, and no second open row', () => {
    addUser('member');
    const db = database.getDatabase();
    consent.recordFaceConsent(db, 'member', 'selfie');
    consent.recordFaceConsent(db, 'member', 'admin');
    expect(rows()).toEqual([
      { user_id: 'member', version: legal.TERMS_VERSION, source: 'selfie', withdrawn_at: null },
    ]);
  });

  it("closes an open legacy or admin row on the member's own agreement, and opens a selfie row", () => {
    const db = database.getDatabase();
    for (const older of ['legacy', 'admin'] as const) {
      db.exec('DELETE FROM face_consents; DELETE FROM users;');
      addUser('member');
      oldConsent('member', older, 100);
      consent.recordFaceConsent(db, 'member', 'selfie', 200);
      expect(rows()).toEqual([
        {
          user_id: 'member',
          version: older === 'legacy' ? legal.LEGACY_CONSENT_VERSION : legal.TERMS_VERSION,
          source: older,
          withdrawn_at: 200,
        },
        { user_id: 'member', version: legal.TERMS_VERSION, source: 'selfie', withdrawn_at: null },
      ]);
    }
  });

  it('keeps an open selfie row on the terms in force: a second enrolment churns nothing', () => {
    addUser('member');
    const db = database.getDatabase();
    consent.recordFaceConsent(db, 'member', 'selfie', 100);
    const before = db.prepare('SELECT * FROM face_consents').all();
    consent.recordFaceConsent(db, 'member', 'selfie', 200);
    expect(db.prepare('SELECT * FROM face_consents').all()).toEqual(before);
  });

  it('replaces an open selfie row on older terms: the member agreed to the terms in force', () => {
    addUser('member');
    const db = database.getDatabase();
    db.prepare(
      "INSERT INTO face_consents (user_id, created_at, version, source) VALUES ('member', 1, '2000-01-01', 'selfie')"
    ).run();
    consent.recordFaceConsent(db, 'member', 'selfie', 200);
    expect(rows()).toEqual([
      { user_id: 'member', version: '2000-01-01', source: 'selfie', withdrawn_at: 200 },
      { user_id: 'member', version: legal.TERMS_VERSION, source: 'selfie', withdrawn_at: null },
    ]);
  });

  it('never lets an admin link replace an open row', () => {
    addUser('member');
    const db = database.getDatabase();
    oldConsent('member', 'legacy', 100);
    consent.recordFaceConsent(db, 'member', 'admin', 200);
    expect(rows()).toEqual([
      {
        user_id: 'member',
        version: legal.LEGACY_CONSENT_VERSION,
        source: 'legacy',
        withdrawn_at: null,
      },
    ]);
  });

  it('a withdrawal closes the row, keeps it, and a later enrolment opens a new one', () => {
    addUser('member');
    const db = database.getDatabase();
    consent.recordFaceConsent(db, 'member', 'selfie');

    erasure.inTransaction(db, () => erasure.eraseLocalFaceData(db, 'member', 'withdrawal'));
    expect(rows()).toHaveLength(1);
    expect(rows()[0].withdrawn_at).not.toBeNull();

    consent.recordFaceConsent(db, 'member', 'selfie');
    expect(rows().map((r) => r.withdrawn_at === null)).toEqual([false, true]);
  });

  it('is taken by the cascade when the account goes', () => {
    addUser('leaver');
    const db = database.getDatabase();
    consent.recordFaceConsent(db, 'leaver', 'selfie');
    expect(erasure.deleteUserAccount(db, 'leaver')).toBe(true);
    expect(rows()).toEqual([]);
  });
});
