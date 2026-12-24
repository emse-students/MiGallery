/**
 * Canari gallery notices (src/lib/server/face-notices.ts, docs/wiki/canari-notices.md), against a
 * throwaway SQLite file and a fake Canari: the batching (one notice per import, whatever its ticks),
 * the seed at switch-on, the outbox and its failure policy, the erasure and the switch OFF.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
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

const SETTLED = { stopped: null, truncated: false };
const STOPPED = { stopped: 'ml_unavailable', truncated: false };
const TRUNCATED = { stopped: null, truncated: true };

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
  await notices.noticeTickAfterPass(db(), fetchFn, SETTLED, ON, 1);
}

describe('the batch', () => {
  it('a two-tick import gives ONE outbox row, closed by the first tick that finds nothing new', async () => {
    const canari = fakeCanari();
    await switchedOn(canari.fn);
    addMatch('alice', 'a1');
    addMatch('alice', 'a2');
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 2); // tick 1: 2 photos, batch opens
    expect(count('face_notice_outbox')).toBe(0);
    addMatch('alice', 'a3');
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 3); // tick 2: grew to 3, still open
    expect(count('face_notice_outbox')).toBe(0);
    expect(canari.calls).toHaveLength(0);
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 4); // tick 3: nothing new, closes and sends
    expect(canari.calls).toHaveLength(1);
    expect(JSON.parse(canari.calls[0].body).recipients).toEqual([
      { sub: 'alice', newPhotos: 3, toConfirm: 0 },
    ]);
    expect(count('face_notice_ledger', 'user_id = ?', 'alice')).toBe(3);
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 5);
    expect(canari.calls).toHaveLength(1); // announced once, never again
  });

  it('one batch carries every member that closed at that tick, and counts what waits to confirm', async () => {
    const canari = fakeCanari(503); // keep the row to read it
    await switchedOn(canari.fn);
    addMatch('alice', 'a1');
    addMatch('bob', 'b1');
    addMatch('bob', 'b2', 'suggested', 'pending');
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 3);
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
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 3);
    expect(canari.calls).toHaveLength(0);
    expect(count('face_notice_open')).toBe(0);
  });

  it('only a SETTLED pass closes: a stopped and a truncated pass keep collecting', async () => {
    const canari = fakeCanari();
    await switchedOn(canari.fn);
    addMatch('alice', 'a1');
    const tick = (pass: { stopped: string | null; truncated: boolean }, t: number) =>
      notices.noticeTickAfterPass(db(), canari.fn, pass, ON, t);
    await tick(SETTLED, 2); // opens
    await tick(STOPPED, 3); // same figures, a service was down
    await tick(TRUNCATED, 4); // same figures, the queue was not drained
    expect(canari.calls).toHaveLength(0);
    expect(count('face_notice_open')).toBe(1);
    await tick(SETTLED, 5); // settled, nothing moved: closes
    expect(canari.calls).toHaveLength(1);
  });

  it('a member closes on a settled tick whatever the others do: one notice each, none mid-import', async () => {
    const canari = fakeCanari();
    await switchedOn(canari.fn);
    const tick = (pass: { stopped: string | null; truncated: boolean }, t: number) =>
      notices.noticeTickAfterPass(db(), canari.fn, pass, ON, t);
    addMatch('alice', 'a1');
    addMatch('alice', 'a2');
    await tick(TRUNCATED, 2); // alice's photos found, queue not drained
    addMatch('bob', 'b1'); // tick 2 works on bob only
    await tick(TRUNCATED, 3);
    expect(canari.calls).toHaveLength(0); // nobody closes on an unsettled tick
    addMatch('bob', 'b2');
    await tick(SETTLED, 4); // alice is stable: closes. bob moved: stays open
    expect(canari.calls).toHaveLength(1);
    expect(JSON.parse(canari.calls[0].body).recipients).toEqual([
      { sub: 'alice', newPhotos: 2, toConfirm: 0 },
    ]);
    await tick(SETTLED, 5); // bob stable now
    expect(canari.calls).toHaveLength(2);
    expect(JSON.parse(canari.calls[1].body).recipients).toEqual([
      { sub: 'bob', newPhotos: 2, toConfirm: 0 },
    ]);
  });

  it('a member whose photos AND confirmations move every tick never starves the others', async () => {
    const canari = fakeCanari();
    await switchedOn(canari.fn);
    addMatch('alice', 'a1');
    addMatch('bob', 'b0');
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 2); // both open
    for (let t = 3; t < 8; t++) {
      addMatch('bob', `b${t}`); // bob's count moves ...
      addMatch('bob', `c${t}`, 'suggested', 'pending'); // ... and so does his toConfirm
      await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, t);
    }
    const recipients = canari.calls.flatMap((c) => JSON.parse(c.body).recipients);
    expect(recipients).toEqual([{ sub: 'alice', newPhotos: 1, toConfirm: 0 }]);
    expect(count('face_notice_open', 'user_id = ?', 'bob')).toBe(1);
  });

  it('toConfirm alone never holds a batch, and the payload carries its FRESH value', async () => {
    const canari = fakeCanari();
    await switchedOn(canari.fn);
    addMatch('alice', 'a1');
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 2);
    addMatch('alice', 'c1', 'suggested', 'pending'); // moves toConfirm only
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 3);
    expect(JSON.parse(canari.calls[0].body).recipients).toEqual([
      { sub: 'alice', newPhotos: 1, toConfirm: 1 },
    ]);
  });

  it('closes in batches of at most 200 recipients, each with its own key', async () => {
    const down = fakeCanari(503);
    await switchedOn(down.fn);
    for (let i = 0; i < 450; i++) {
      addUser(`m${i}`);
      addMatch(`m${i}`, `x${i}`);
    }
    await notices.noticeTickAfterPass(db(), down.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), down.fn, SETTLED, ON, 3);
    const sizes = db()
      .prepare('SELECT COUNT(*) AS n FROM face_notice_recipients GROUP BY batch_id ORDER BY n DESC')
      .all() as Array<{ n: number }>;
    expect(sizes.map((r) => r.n)).toEqual([200, 200, 50]);
    expect(count('face_notice_outbox')).toBe(3);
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
      await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, settings, 2);
      await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, settings, 3);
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
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 1); // first enabled tick: seeds
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 3);
    expect(canari.calls).toHaveLength(0);
    expect(count('face_notice_ledger', 'user_id = ?', 'alice')).toBe(50);
    addMatch('alice', 'new-1');
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 4);
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 5);
    expect(canari.calls).toHaveLength(1);
    expect(JSON.parse(canari.calls[0].body).recipients).toEqual([
      { sub: 'alice', newPhotos: 1, toConfirm: 0 },
    ]);
    expect(notices.seedNoticeLedger(db(), 6)).toBeNull(); // once
  });
});

describe('on, off, on', () => {
  it('matches made while the switch was off are never announced; a stale open batch is dropped', async () => {
    const canari = fakeCanari();
    await switchedOn(canari.fn);
    addMatch('alice', 'a1');
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 2); // a1 open
    expect(count('face_notice_open')).toBe(1);
    await notices.noticeTickAfterPass(
      db(),
      canari.fn,
      SETTLED,
      { enabled: false, config: null },
      3
    );
    addMatch('alice', 'made-while-off');
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 4); // re-seed
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 5);
    expect(canari.calls).toHaveLength(0);
    expect(count('face_notice_ledger', 'user_id = ?', 'alice')).toBe(2);
  });

  it('the parked retention runs with the switch OFF', async () => {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    const refuse = fakeCanari(400);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 3);
    expect(count('face_notice_outbox')).toBe(1);
    await notices.noticeTickAfterPass(
      db(),
      refuse.fn,
      SETTLED,
      { enabled: false, config: null },
      3 + notices.PARKED_RETENTION_MS + 1
    );
    expect(count('face_notice_outbox')).toBe(0);
  });
});

describe('the held drain', () => {
  async function held() {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    const refuse = fakeCanari(401);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 3);
  }

  it('survives a reopened database (a restart), and a 5xx or a 2xx clears it', async () => {
    await held();
    expect(notices.isNoticeDrainHeld(db())).toBe(true);
    database.resetDatabase();
    expect(notices.isNoticeDrainHeld(db())).toBe(true); // a fresh handle, the same file
    await notices.noticeTickAfterPass(db(), fakeCanari(503).fn, SETTLED, ON, 4);
    expect(notices.isNoticeDrainHeld(db())).toBe(false); // Canari answered about the batch
    await notices.noticeTickAfterPass(db(), fakeCanari(401).fn, SETTLED, ON, 5);
    expect(notices.isNoticeDrainHeld(db())).toBe(true);
    await notices.noticeTickAfterPass(db(), fakeCanari(200).fn, SETTLED, ON, 6);
    expect(notices.isNoticeDrainHeld(db())).toBe(false);
  });
});

describe('an idle tick', () => {
  it('opens no write transaction', async () => {
    await switchedOn(fakeCanari().fn);
    const exec = vi.spyOn(db(), 'exec');
    try {
      notices.batchNoticeTick(db(), true, 2);
      expect(exec.mock.calls.filter(([sql]) => String(sql).startsWith('BEGIN'))).toHaveLength(0);
      addMatch('alice', 'a1');
      notices.batchNoticeTick(db(), true, 3);
      expect(exec.mock.calls.filter(([sql]) => String(sql).startsWith('BEGIN'))).toHaveLength(1);
    } finally {
      exec.mockRestore();
    }
  });
});

describe('the hourly report', () => {
  const HOUR = 60 * 60 * 1000;
  async function unsent() {
    const down = fakeCanari(503);
    await switchedOn(down.fn);
    addMatch('alice', 'a1');
    await notices.noticeTickAfterPass(db(), down.fn, SETTLED, ON, 1000);
    await notices.noticeTickAfterPass(db(), down.fn, SETTLED, ON, 1001);
  }

  it('is silent for a young unsent batch and an error, once, past an hour', async () => {
    await unsent();
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(notices.reportNotices(db(), true, 1001 + 1000).overdue).toBe(false);
      expect(err).not.toHaveBeenCalled();
      expect(notices.reportNotices(db(), true, 1001 + HOUR + 1)).toMatchObject({
        unsent: 1,
        overdue: true,
      });
      expect(err).toHaveBeenCalledTimes(1);
      const line = JSON.stringify(err.mock.calls[0]);
      expect(line).toContain('oldestAgeMs');
      expect(line).toContain('maxAttempts');
      expect(line).toContain('lastStatus');
      expect(line).toContain('held');
    } finally {
      err.mockRestore();
    }
  });

  it('a held drain is an error whatever the age', async () => {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    const refuse = fakeCanari(401);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 2000);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 2001);
    expect(notices.isNoticeDrainHeld(db())).toBe(true);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(notices.reportNotices(db(), true, 2002).overdue).toBe(true);
      expect(JSON.stringify(err.mock.calls)).toContain('"held":true');
    } finally {
      err.mockRestore();
    }
  });

  it('with the switch OFF: silent when nothing is left, an error for what is', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(notices.reportNotices(db(), false, 5)).toEqual({
        parked: 0,
        unsent: 0,
        overdue: false,
      });
      expect(err).not.toHaveBeenCalled();
      await unsent();
      notices.reportNotices(db(), false, 1002);
      expect(err).toHaveBeenCalledTimes(1);
    } finally {
      err.mockRestore();
    }
  });
});

describe('the outbox', () => {
  it('the HTTP contract: POST, x-api-key, counts only (no asset, album or face id)', async () => {
    const canari = fakeCanari();
    await switchedOn(canari.fn);
    addMatch('alice', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd');
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), canari.fn, SETTLED, ON, 3);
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
    await notices.noticeTickAfterPass(db(), down.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), down.fn, SETTLED, ON, 3);
    const offline = fakeCanari(new Error('connect ECONNREFUSED'));
    await notices.noticeTickAfterPass(db(), offline.fn, SETTLED, ON, 4);
    expect(count('face_notice_outbox', 'parked_at IS NULL')).toBe(1);
    const up = fakeCanari();
    await notices.noticeTickAfterPass(db(), up.fn, SETTLED, ON, 5);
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
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 3);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 4);
    expect(refuse.calls).toHaveLength(1);
    const row = db().prepare('SELECT parked_at, last_status FROM face_notice_outbox').get() as {
      parked_at: number;
      last_status: number;
    };
    expect(row).toEqual({ parked_at: 3, last_status: 422 });
    expect(notices.reportNotices(db(), true, 4).parked).toBe(1);
  });

  it('a refused key holds the drain and keeps the row, so a fixed key delivers it', async () => {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    const refuse = fakeCanari(401);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 3);
    expect(count('face_notice_outbox', 'parked_at IS NULL')).toBe(1);
    const ok = fakeCanari();
    await notices.noticeTickAfterPass(db(), ok.fn, SETTLED, ON, 4);
    expect(ok.calls).toHaveLength(1);
    expect(count('face_notice_outbox')).toBe(0);
  });

  it('a parked batch is deleted after its retention', async () => {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    const refuse = fakeCanari(400);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), refuse.fn, SETTLED, ON, 3);
    expect(count('face_notice_outbox')).toBe(1);
    await notices.noticeTickAfterPass(
      db(),
      refuse.fn,
      SETTLED,
      ON,
      3 + notices.PARKED_RETENTION_MS + 1
    );
    expect(count('face_notice_outbox')).toBe(0);
  });
});

describe('the erasure', () => {
  async function unsentBatch() {
    await switchedOn(fakeCanari().fn);
    addMatch('alice', 'a1');
    addMatch('bob', 'b1');
    const down = fakeCanari(503);
    await notices.noticeTickAfterPass(db(), down.fn, SETTLED, ON, 2);
    await notices.noticeTickAfterPass(db(), down.fn, SETTLED, ON, 3);
    expect(count('face_notice_recipients')).toBe(2);
  }

  it("a withdrawal deletes the member's ledger rows, open batch and unsent entry, in the transaction, and the others keep theirs", async () => {
    await unsentBatch();
    addMatch('alice', 'a2'); // an open batch of alice's
    await notices.noticeTickAfterPass(db(), fakeCanari(503).fn, SETTLED, ON, 4);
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
    expect(version()).toBe(12); // the campus label retirement, the selection rows and the audience defaults follow the notice tables;
    for (const t of migration.NOTICE_TABLES) {
      expect(count(t), t).toBeGreaterThanOrEqual(0);
    }
    expect(migration.addNoticeTables(db())).toBe(false);
    db().exec('PRAGMA user_version = 8');
    expect(migration.addNoticeTables(db())).toBe(true);
    expect(version()).toBe(9);
  });
});
