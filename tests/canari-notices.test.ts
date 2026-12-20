/**
 * Canari gallery notices (src/lib/server/face-notices.ts, docs/wiki/canari-notices.md), against a
 * throwaway SQLite file and a fake Canari: the batching (one notice per import, whatever its ticks),
 * the seed at switch-on, the outbox and its failure policy, the erasure and the switch OFF.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { FACE_MODEL } from '#lib/face-embedding.ts';

let notices: typeof import('#lib/server/face-notices.ts');
let erasure: typeof import('#lib/server/face-erasure.ts');
let database: typeof import('#lib/db/database.ts');
let dbDir: string;

const CONFIG = { url: 'https://canari.test/api/external/gallery/notices', key: 'secret-key' };
const ON = { enabled: true, config: CONFIG };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const db = () => database.getDatabase();

function addUser(id: string) {
  db().prepare('INSERT INTO users (id_user, name) VALUES (?, ?)').run(id, `Name of ${id}`);
}

let faceNo = 0;
/** A match of `user` on `asset`; `band`/`state` as the engine writes them. */
function addMatch(
  user: string,
  asset: string,
  band: 'auto' | 'suggested' = 'auto',
  state: 'pending' | 'confirmed' | 'rejected' = 'pending',
  decidedAt: number | null = null
) {
  db()
    .prepare(
      `INSERT INTO face_matches (asset_id, face_index, model, user_id, distance, band, state, created_at, decided_at)
       VALUES (?, ?, ?, ?, 0.3, ?, ?, 1, ?)`
    )
    .run(asset, faceNo++, FACE_MODEL, user, band, state, decidedAt);
}

const count = (table: string, where = '1=1', ...args: string[]) =>
  (
    db()
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)
      .get(...args) as { n: number }
  ).n;

function fakeCanari(status: number | Error = 200) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      headers: init.headers as Record<string, string>,
      body: init.body as string,
    });
    if (status instanceof Error) {
      throw status;
    }
    return new Response(null, { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-notices-'));
  process.env.DATABASE_PATH = join(dbDir, 'notices.db');
  database = await import('#lib/db/database.ts');
  notices = await import('#lib/server/face-notices.ts');
  erasure = await import('#lib/server/face-erasure.ts');
});

afterAll(() => {
  database.resetDatabase();
  removeTempDir(dbDir);
});

beforeEach(() => {
  db().exec(
    `DELETE FROM face_notice_recipients; DELETE FROM face_notice_outbox; DELETE FROM face_notice_open;
     DELETE FROM face_notice_ledger; DELETE FROM face_notice_state; DELETE FROM face_matches;
     DELETE FROM face_crop_erasures; DELETE FROM face_consents; DELETE FROM users;`
  );
  addUser('alice');
  addUser('bob');
});

/** Seed (empty history), so the next matches are news. */
async function switchedOn(fetchFn: typeof fetch) {
  await notices.runNoticeTick(db(), fetchFn, ON, 1);
}

describe('the batch', () => {
  it('a two-tick import gives ONE outbox row, closed by the first tick that finds nothing new', async () => {
    const canari = fakeCanari();
    await switchedOn(canari.fn);
    addMatch('alice', 'a1');
    addMatch('alice', 'a2');
    await notices.runNoticeTick(db(), canari.fn, ON, 2); // tick 1: 2 photos, batch opens
    expect(count('face_notice_outbox')).toBe(0);
    addMatch('alice', 'a3');
    await notices.runNoticeTick(db(), canari.fn, ON, 3); // tick 2: grew to 3, still open
    expect(count('face_notice_outbox')).toBe(0);
    expect(canari.calls).toHaveLength(0);
    await notices.runNoticeTick(db(), canari.fn, ON, 4); // tick 3: nothing new, closes and sends
    expect(canari.calls).toHaveLength(1);
    expect(JSON.parse(canari.calls[0].body).recipients).toEqual([
      { sub: 'alice', newPhotos: 3, toConfirm: 0 },
    ]);
    expect(count('face_notice_ledger', 'user_id = ?', 'alice')).toBe(3);
    await notices.runNoticeTick(db(), canari.fn, ON, 5);
    expect(canari.calls).toHaveLength(1); // announced once, never again
  });

  it('one batch carries every member that closed at that tick, and counts what waits to confirm', async () => {
    const canari = fakeCanari(503); // keep the row to read it
    await switchedOn(canari.fn);
    addMatch('alice', 'a1');
    addMatch('bob', 'b1');
    addMatch('bob', 'b2', 'suggested', 'pending');
    await notices.runNoticeTick(db(), canari.fn, ON, 2);
    await notices.runNoticeTick(db(), canari.fn, ON, 3);
    expect(count('face_notice_outbox')).toBe(1);
    expect(JSON.parse(canari.calls[0].body).recipients).toEqual([
      { sub: 'alice', newPhotos: 1, toConfirm: 0 },
      { sub: 'bob', newPhotos: 1, toConfirm: 1 },
    ]);
  });

  it('a suggestion waiting for an answer opens no batch, and a photo the member answered is not news', async () => {
    const canari = fakeCanari();
    await switchedOn(canari.fn);
    addMatch('alice', 's1', 'suggested', 'pending');
    addMatch('alice', 'c1', 'suggested', 'confirmed', 99);
    addMatch('alice', 'r1', 'auto', 'rejected');
    await notices.runNoticeTick(db(), canari.fn, ON, 2);
    await notices.runNoticeTick(db(), canari.fn, ON, 3);
    expect(canari.calls).toHaveLength(0);
    expect(count('face_notice_open')).toBe(0);
  });

  it('a tick whose pass was not complete decides nothing (the worker does not call the notice step)', () => {
    addMatch('alice', 'a1');
    expect(notices.batchNoticeTick(db(), 2).closed).toBe(0);
    expect(count('face_notice_open')).toBe(1);
  });
});

describe('the switch', () => {
  it('OFF writes nothing and sends nothing, whatever the matches', async () => {
    const canari = fakeCanari();
    addMatch('alice', 'a1');
    for (const settings of [
      { enabled: false, config: null },
      { enabled: false, config: CONFIG },
      { enabled: true, config: null }, // on, but the URL or the key missing
    ]) {
      await notices.runNoticeTick(db(), canari.fn, settings, 2);
      await notices.runNoticeTick(db(), canari.fn, settings, 3);
    }
    for (const t of [
      'face_notice_ledger',
      'face_notice_open',
      'face_notice_state',
      'face_notice_outbox',
      'face_notice_recipients',
    ]) {
      expect(count(t), t).toBe(0);
    }
    expect(canari.calls).toHaveLength(0);
  });

  it('the environment reading: only 1 or true, with the URL and the key', () => {
    const read = notices.noticeConfigFromEnv;
    expect(read({}).enabled).toBe(false);
    expect(read({ CANARI_NOTICES_ENABLED: '0' }).enabled).toBe(false);
    expect(
      read({ CANARI_NOTICES_ENABLED: 'true', CANARI_NOTICES_URL: 'u', MIGALLERY_NOTICE_KEY: 'k' })
    ).toEqual({ enabled: true, config: { url: 'u', key: 'k' } });
    expect(read({ CANARI_NOTICES_ENABLED: '1', CANARI_NOTICES_URL: 'u' }).config).toBeNull();
  });

  it('switching ON does not announce the history, only what comes after', async () => {
    const canari = fakeCanari();
    for (let i = 0; i < 50; i++) {
      addMatch('alice', `old-${i}`);
    }
    addMatch('bob', 'old-b', 'suggested', 'confirmed', 5);
    await notices.runNoticeTick(db(), canari.fn, ON, 1); // first enabled tick: seeds
    await notices.runNoticeTick(db(), canari.fn, ON, 2);
    await notices.runNoticeTick(db(), canari.fn, ON, 3);
    expect(canari.calls).toHaveLength(0);
    expect(count('face_notice_ledger', 'user_id = ?', 'alice')).toBe(50);
    addMatch('alice', 'new-1');
    await notices.runNoticeTick(db(), canari.fn, ON, 4);
    await notices.runNoticeTick(db(), canari.fn, ON, 5);
    expect(canari.calls).toHaveLength(1);
    expect(JSON.parse(canari.calls[0].body).recipients).toEqual([
      { sub: 'alice', newPhotos: 1, toConfirm: 0 },
    ]);
    expect(notices.seedNoticeLedger(db(), 6)).toBeNull(); // once
  });
});

describe('the outbox', () => {
  it('the HTTP contract: POST, x-api-key, counts only (no asset, album or face id)', async () => {
    const canari = fakeCanari();
    await switchedOn(canari.fn);
    addMatch('alice', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd');
    await notices.runNoticeTick(db(), canari.fn, ON, 2);
    await notices.runNoticeTick(db(), canari.fn, ON, 3);
    const call = canari.calls[0];
    expect(call.url).toBe(CONFIG.url);
    expect(call.headers['x-api-key']).toBe('secret-key');
    expect(call.headers['content-type']).toBe('application/json');
    const body = JSON.parse(call.body);
    expect(Object.keys(body).sort()).toEqual(['idempotencyKey', 'kind', 'recipients']);
    expect(body.kind).toBe('gallery_new_photos');
    expect(Object.keys(body.recipients[0]).sort()).toEqual(['newPhotos', 'sub', 'toConfirm']);
    // The only uuid-like value in the body is the batch id.
    expect(call.body.replace(body.idempotencyKey, '')).not.toMatch(UUID);
    expect(call.body).not.toContain('dddddddd');
    expect(count('face_notice_outbox')).toBe(0); // accepted: nothing kept
  });

  it('a retried send reuses its key; a 5xx then a transport failure then a 2xx is ONE delivery', async () => {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    const down = fakeCanari(503);
    await notices.runNoticeTick(db(), down.fn, ON, 2);
    await notices.runNoticeTick(db(), down.fn, ON, 3);
    const offline = fakeCanari(new Error('connect ECONNREFUSED'));
    await notices.runNoticeTick(db(), offline.fn, ON, 4);
    expect(count('face_notice_outbox', 'parked_at IS NULL')).toBe(1);
    const up = fakeCanari();
    await notices.runNoticeTick(db(), up.fn, ON, 5);
    const keys = [down, offline, up].flatMap((c) =>
      c.calls.map((x) => JSON.parse(x.body).idempotencyKey)
    );
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(count('face_notice_outbox')).toBe(0);
  });

  it('classifies the answers: retry, hold, park', () => {
    for (const s of [200, 204]) expect(notices.classifyStatus(s)).toBe('sent');
    for (const s of [408, 409, 429, 500, 503]) expect(notices.classifyStatus(s)).toBe('retry');
    for (const s of [401, 403, 404, 405]) expect(notices.classifyStatus(s)).toBe('hold');
    for (const s of [400, 413, 422]) expect(notices.classifyStatus(s)).toBe('park');
  });

  it('a 4xx that retrying cannot change is parked with its status, never retried', async () => {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    const refuse = fakeCanari(422);
    await notices.runNoticeTick(db(), refuse.fn, ON, 2);
    await notices.runNoticeTick(db(), refuse.fn, ON, 3);
    await notices.runNoticeTick(db(), refuse.fn, ON, 4);
    expect(refuse.calls).toHaveLength(1);
    const row = db().prepare('SELECT parked_at, last_status FROM face_notice_outbox').get() as {
      parked_at: number;
      last_status: number;
    };
    expect(row).toEqual({ parked_at: 3, last_status: 422 });
    expect(notices.reportNotices(db())).toBe(1);
  });

  it('a refused key holds the drain and keeps the row, so a fixed key delivers it', async () => {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    const refuse = fakeCanari(401);
    await notices.runNoticeTick(db(), refuse.fn, ON, 2);
    await notices.runNoticeTick(db(), refuse.fn, ON, 3);
    expect(count('face_notice_outbox', 'parked_at IS NULL')).toBe(1);
    const ok = fakeCanari();
    await notices.runNoticeTick(db(), ok.fn, ON, 4);
    expect(ok.calls).toHaveLength(1);
    expect(count('face_notice_outbox')).toBe(0);
  });

  it('a parked batch is deleted after its retention', async () => {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    const refuse = fakeCanari(400);
    await notices.runNoticeTick(db(), refuse.fn, ON, 2);
    await notices.runNoticeTick(db(), refuse.fn, ON, 3);
    expect(count('face_notice_outbox')).toBe(1);
    await notices.runNoticeTick(db(), refuse.fn, ON, 3 + notices.PARKED_RETENTION_MS + 1);
    expect(count('face_notice_outbox')).toBe(0);
  });
});

describe('the erasure', () => {
  async function unsentBatch() {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    addMatch('bob', 'b1');
    const down = fakeCanari(503);
    await notices.runNoticeTick(db(), down.fn, ON, 2);
    await notices.runNoticeTick(db(), down.fn, ON, 3);
    expect(count('face_notice_recipients')).toBe(2);
  }

  it("a withdrawal deletes the member's ledger rows, open batch and unsent entry, in the transaction, and the others keep theirs", async () => {
    await unsentBatch();
    addMatch('alice', 'a2'); // an open batch of alice's
    await notices.runNoticeTick(db(), fakeCanari(503).fn, ON, 4);
    expect(count('face_notice_open', 'user_id = ?', 'alice')).toBe(1);
    erasure.inTransaction(db(), () => erasure.eraseLocalFaceData(db(), 'alice', 'withdrawal'));
    expect(count('face_notice_ledger', 'user_id = ?', 'alice')).toBe(0);
    expect(count('face_notice_open', 'user_id = ?', 'alice')).toBe(0);
    expect(count('face_notice_recipients', 'user_id = ?', 'alice')).toBe(0);
    expect(count('face_notice_ledger', 'user_id = ?', 'bob')).toBe(1);
    expect(count('face_notice_recipients', 'user_id = ?', 'bob')).toBe(1);
    expect(count('face_notice_outbox')).toBe(1);
  });

  it('a batch left with nobody is dropped unsent, and an account deletion takes the rows too', async () => {
    await unsentBatch();
    inTransactionDelete('alice');
    inTransactionDelete('bob');
    for (const t of [
      'face_notice_ledger',
      'face_notice_recipients',
      'face_notice_outbox',
      'face_notice_open',
    ]) {
      expect(count(t), t).toBe(0);
    }
  });

  it('a rollback leaves the notice state as it was', async () => {
    await unsentBatch();
    expect(() =>
      erasure.inTransaction(db(), () => {
        erasure.eraseLocalFaceData(db(), 'alice', 'withdrawal');
        throw new Error('boom');
      })
    ).toThrow('boom');
    expect(count('face_notice_recipients', 'user_id = ?', 'alice')).toBe(1);
    expect(count('face_notice_ledger', 'user_id = ?', 'alice')).toBe(1);
  });
});

function inTransactionDelete(user: string) {
  expect(erasure.deleteUserAccount(db(), user)).toBe(true);
}

describe('the migration', () => {
  it('is at user_version 9 with the five tables, and the step is idempotent', async () => {
    const migration = await import('#lib/db/notices-migration.ts');
    const version = () =>
      (db().prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    expect(version()).toBe(migration.NOTICES_USER_VERSION);
    for (const t of migration.NOTICE_TABLES) {
      expect(count(t), t).toBeGreaterThanOrEqual(0);
    }
    expect(migration.addNoticeTables(db())).toBe(false);
    db().exec('PRAGMA user_version = 8');
    expect(migration.addNoticeTables(db())).toBe(true);
    expect(version()).toBe(9);
  });
});
