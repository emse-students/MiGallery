/**
 * Canari gallery notices (docs/wiki/canari-notices.md): a member who opted in on Canari's side gets
 * ONE push when new photos of them are found, instead of MiGallery owning a notification channel.
 *
 * WHAT THIS MODULE DECIDES. Per member, a BATCH is the photos that became visible to them and were
 * never announced: their visible matches ({@link VISIBLE_MATCH_SQL}) that they did not answer
 * themselves (`decided_at IS NULL`: a photo the member confirmed is not news to them), keyed by
 * ASSET, minus `face_notice_ledger`. `toConfirm` is the number of faces waiting for their answer
 * ({@link TO_CONFIRM_MATCH_SQL}, the badge's number); it rides along but never opens a batch.
 *
 * WHEN A BATCH CLOSES: ON THE FIRST SETTLED TICK. A tick is SETTLED when its ingestion pass was not
 * stopped (no service down), was not truncated (the queue held fewer assets than the pass limit,
 * so it was drained) AND no member's figures moved since the previous tick (no new visible match
 * for anyone). `face_notice_open` keeps, per member, the figures the previous tick saw: that is the
 * durable witness of "no new match for anyone" (it also sees matches that did not come from the
 * pass: a re-match, an answer). On an unsettled tick every open batch keeps collecting (figures
 * stored, nothing closed); the first settled tick closes them all. A multi-tick import therefore
 * gives ONE notice, even when a tick only worked on other members' photos. Assets that stay
 * pending with no preview do not block closing: they are not news until they produce a match, and
 * then they open a new batch.
 *
 * CLOSING IS ONE TRANSACTION: the ledger rows, the outbox row (`face_notice_outbox`, its id is the
 * idempotency key) and its recipients commit together, so a crash never announces twice nor loses
 * a batch. The sender ({@link drainNoticeOutbox}) retries the row, with the same key, until Canari
 * answers 2xx.
 *
 * OFF MEANS NOTHING. Without `CANARI_NOTICES_ENABLED` (and the URL and key) no row is written and
 * no request is made. Switching ON seeds the ledger with every existing visible match in one
 * transaction ({@link seedNoticeLedger}), so the history is never announced.
 *
 * Counts only leave this server: never an asset, album or face id, never a distance.
 */

import type { DatabaseInstance } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { FACE_MODEL } from '#lib/face-embedding.ts';
import { env } from '#lib/server/env.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';
import { createLogger } from '#lib/server/logger.ts';
import { TO_CONFIRM_MATCH_SQL, VISIBLE_MATCH_SQL } from '#lib/server/face-photos.ts';

const log = createLogger('face-notices');

/** The one kind this sender emits. */
export const NOTICE_KIND = 'gallery_new_photos';
/** A parked batch is kept this long for the operator to look at, then deleted (it names members). */
export const PARKED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** `face_notice_state` key: when the ledger was seeded with the history. */
export const SEEDED_KEY = 'seeded_at';
/** `face_notice_state` key: '1' when the previous tick ran with the switch ON, '0' after one OFF. */
export const ENABLED_KEY = 'enabled';
/** Recipients per outbox row: a refusal of one body (413) never parks more than this many. */
export const RECIPIENTS_PER_BATCH = 200;
/** An unsent row older than this makes the hourly report an error. */
export const UNSENT_OVERDUE_MS = 60 * 60 * 1000;

/** The three environment variables, once all are set and the switch is on. */
export interface NoticeConfig {
  url: string;
  key: string;
}

/**
 * The sender's configuration, or null when notices are OFF. The switch on with the URL or the key
 * missing is a deployment mistake, not an OFF: it is null too, logged once by the caller at start.
 */
export function noticeConfigFromEnv(source: Record<string, string | undefined> = env): {
  enabled: boolean;
  config: NoticeConfig | null;
} {
  const flag = (source.CANARI_NOTICES_ENABLED ?? '').trim().toLowerCase();
  const enabled = flag === '1' || flag === 'true';
  const url = source.CANARI_NOTICES_URL?.trim() ?? '';
  const key = source.MIGALLERY_NOTICE_KEY?.trim() ?? '';
  if (!enabled || !url || !key) {
    return { enabled, config: null };
  }
  return { enabled, config: { url, key } };
}

/** Logged once per process: the switch is on but the sender cannot work. */
let misconfigLogged = false;

/** The counts of one member's pending batch. */
interface BatchFigures {
  newPhotos: number;
  toConfirm: number;
}

/** The condition of an un-announced photo; a function so the imports are read at call time. */
const freshSql = () => `m.model = ?1 AND ${VISIBLE_MATCH_SQL.replace(/\b(state|band)\b/g, 'm.$1')}
  AND m.decided_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM face_notice_ledger l WHERE l.user_id = m.user_id AND l.asset_id = m.asset_id)`;

/** Every member's un-announced photo count, and their faces waiting for an answer. */
function readFigures(db: DatabaseInstance): Map<string, BatchFigures> {
  const out = new Map<string, BatchFigures>();
  const fresh = db
    .prepare(
      `SELECT m.user_id AS user_id, COUNT(DISTINCT m.asset_id) AS n FROM face_matches m
        WHERE ${freshSql()} GROUP BY m.user_id`
    )
    .all(FACE_MODEL) as Array<{ user_id: string; n: number }>;
  if (fresh.length === 0) {
    return out;
  }
  const waiting = new Map(
    (
      db
        .prepare(
          `SELECT user_id, COUNT(*) AS n FROM face_matches
            WHERE model = ? AND ${TO_CONFIRM_MATCH_SQL} GROUP BY user_id`
        )
        .all(FACE_MODEL) as Array<{ user_id: string; n: number }>
    ).map((r) => [r.user_id, r.n])
  );
  for (const r of fresh) {
    out.set(r.user_id, { newPhotos: r.n, toConfirm: waiting.get(r.user_id) ?? 0 });
  }
  return out;
}

/**
 * Seed the ledger with every visible match that exists NOW (answered or not) and drop the stale
 * open batches, in ONE transaction, when this tick is the first one with the switch ON since it was
 * last OFF (or ever): `face_notice_state.enabled` is '1' after a tick that ran ON, '0' after the
 * first OFF tick that followed one. So neither the history at the first switch-on nor the matches
 * made while the switch was off again are ever announced. Returns the rows added, or null when the
 * previous tick was already ON.
 */
export function seedNoticeLedger(db: DatabaseInstance, now: number = Date.now()): number | null {
  const state = db
    .prepare('SELECT value FROM face_notice_state WHERE key = ?')
    .get(ENABLED_KEY) as {
    value: string;
  } | null;
  if (state?.value === '1') {
    return null;
  }
  return inTransaction(db, () => {
    const added = db
      .prepare(
        `INSERT OR IGNORE INTO face_notice_ledger (user_id, asset_id)
         SELECT DISTINCT m.user_id, m.asset_id FROM face_matches m
          WHERE m.model = ? AND ${VISIBLE_MATCH_SQL.replace(/\b(state|band)\b/g, 'm.$1')}`
      )
      .run(FACE_MODEL).changes;
    const dropped = db.prepare('DELETE FROM face_notice_open').run().changes;
    db.prepare(
      'INSERT INTO face_notice_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(ENABLED_KEY, '1');
    db.prepare(
      'INSERT INTO face_notice_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(SEEDED_KEY, String(now));
    log.info('notice ledger seeded with the existing matches: they are not announced', {
      added,
      staleOpenBatches: dropped,
      returning: state !== null,
    });
    return added;
  });
}

/** Note, once, that a tick ran with the switch OFF after one that ran ON (writes only then). */
function noteSwitchedOff(db: DatabaseInstance): void {
  const changed = db
    .prepare("UPDATE face_notice_state SET value = '0' WHERE key = ? AND value = '1'")
    .run(ENABLED_KEY).changes;
  if (changed > 0) {
    log.warn('notices switched OFF: unsent batches stay until it is back ON', {
      unsent: countUnsent(db),
    });
  }
}

/** What one tick of the batcher did. */
export interface BatchTickResult {
  /** The outbox batch ids written (one per `RECIPIENTS_PER_BATCH` members). */
  batchIds: string[];
  /** Members whose batch closed. */
  closed: number;
  /** Members whose batch is open after this tick. */
  open: number;
}

/**
 * One batching step, PER MEMBER. Every member's stored figures follow what this tick reads (they
 * are display, plus the witness below). On a SETTLED pass, member X closes when X's own new-photo
 * count equals the stored one (nothing new for X since the previous tick); `toConfirm` is NOT part
 * of that comparison (human answers move it all day) and is read fresh inside the closing
 * transaction. Members whose count moved stay open; the others close in the same transaction,
 * chunked at 200 recipients per outbox row, each row with its own batch id. On an unsettled pass
 * nothing closes. Pure database work, no network.
 */
export function batchNoticeTick(
  db: DatabaseInstance,
  settled: boolean,
  now: number = Date.now(),
  newId: () => string = () => crypto.randomUUID()
): BatchTickResult {
  const batchIds: string[] = [];
  let closed = 0;
  let open = 0;
  // A read-only look first: an idle tick (nothing to announce, nothing open) takes no write lock.
  const idle =
    !db.prepare('SELECT 1 FROM face_notice_open LIMIT 1').get() &&
    !db.prepare(`SELECT 1 FROM face_matches m WHERE ${freshSql()} LIMIT 1`).get(FACE_MODEL);
  if (idle) {
    log.debug('notice batching: nothing new, nothing open');
    return { batchIds, closed, open };
  }
  inTransaction(db, () => {
    const figures = readFigures(db);
    const stored = new Map(
      (
        db.prepare('SELECT user_id, new_photos FROM face_notice_open').all() as Array<{
          user_id: string;
          new_photos: number;
        }>
      ).map((r) => [r.user_id, r.new_photos])
    );
    for (const userId of stored.keys()) {
      if (!figures.has(userId)) {
        // Nothing left to announce (the photos were rejected, or announced by another path).
        db.prepare('DELETE FROM face_notice_open WHERE user_id = ?').run(userId);
        log.info('an open notice batch emptied by itself: dropped');
      }
    }
    const upsert = db.prepare(
      `INSERT INTO face_notice_open (user_id, new_photos, to_confirm) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET new_photos = excluded.new_photos, to_confirm = excluded.to_confirm`
    );
    const closing: string[] = [];
    for (const userId of [...figures.keys()].sort()) {
      const f = figures.get(userId)!;
      if (settled && stored.get(userId) === f.newPhotos) {
        closing.push(userId);
      } else {
        upsert.run(userId, f.newPhotos, f.toConfirm);
        open++;
      }
    }
    if (closing.length === 0) {
      return;
    }
    const ledger = db.prepare(
      `INSERT OR IGNORE INTO face_notice_ledger (user_id, asset_id)
       SELECT DISTINCT m.user_id, m.asset_id FROM face_matches m
        WHERE m.user_id = ?2 AND ${freshSql()}`
    );
    // The ledger rows are the count: what is announced is exactly what is now never announced again.
    const recipients: Array<{ userId: string; added: number; toConfirm: number }> = [];
    for (const userId of closing) {
      const added = ledger.run(FACE_MODEL, userId).changes;
      db.prepare('DELETE FROM face_notice_open WHERE user_id = ?').run(userId);
      if (added > 0) {
        recipients.push({ userId, added, toConfirm: figures.get(userId)!.toConfirm });
      }
    }
    closed = recipients.length;
    const insertRecipient = db.prepare(
      'INSERT INTO face_notice_recipients (batch_id, user_id, new_photos, to_confirm) VALUES (?, ?, ?, ?)'
    );
    for (let k = 0; k < recipients.length; k += RECIPIENTS_PER_BATCH) {
      const batchId = newId();
      db.prepare('INSERT INTO face_notice_outbox (id, created_at) VALUES (?, ?)').run(batchId, now);
      for (const r of recipients.slice(k, k + RECIPIENTS_PER_BATCH)) {
        insertRecipient.run(batchId, r.userId, r.added, r.toConfirm);
      }
      batchIds.push(batchId);
    }
  });
  if (batchIds.length > 0) {
    log.info('notice batches closed', { batches: batchIds.length, members: closed });
  } else {
    log.debug('notice batches keep collecting', { settled, open });
  }
  return { batchIds, closed, open };
}

/** Delete a member's notice state: ledger, open batch, and their unsent outbox entries. */
export function eraseFaceNotices(db: DatabaseInstance, userId: string): void {
  const ledger = db.prepare('DELETE FROM face_notice_ledger WHERE user_id = ?').run(userId).changes;
  const open = db.prepare('DELETE FROM face_notice_open WHERE user_id = ?').run(userId).changes;
  const entries = db
    .prepare('DELETE FROM face_notice_recipients WHERE user_id = ?')
    .run(userId).changes;
  // A batch left with no recipient has nothing to send.
  const empty = db
    .prepare(
      `DELETE FROM face_notice_outbox WHERE id NOT IN (SELECT batch_id FROM face_notice_recipients)`
    )
    .run().changes;
  const total = ledger + open + entries + empty;
  log[total > 0 ? 'info' : 'debug']('notice state of a member erased', {
    ledger,
    open,
    entries,
    emptyBatches: empty,
  });
}

/** How one send ended, decided from the answer's status (see {@link classifyStatus}). */
export type SendVerdict = 'sent' | 'retry' | 'hold' | 'park';

/**
 * The status is the answer; a transport failure is not one (it never reaches here).
 * - 2xx: sent.
 * - 408, 409, 429 and every 5xx: retry the SAME batch with the SAME key next tick.
 * - 401, 403, 404, 405: HOLD - a fact about the deployment (a wrong key, a route not live), the
 *   same for every batch: the drain stops, the row is kept, an error says so. Parking would lose
 *   notices that a fixed key delivers.
 * - any other 4xx (400, 413, 415, 422...): PARK - Canari refused THIS batch; sending it again can
 *   not change that. Kept 30 days for the operator, reported at error, never retried.
 */
export function classifyStatus(status: number): SendVerdict {
  if (status >= 200 && status < 300) {
    return 'sent';
  }
  if (status === 408 || status === 409 || status === 429 || status >= 500) {
    return 'retry';
  }
  if (status === 401 || status === 403 || status === 404 || status === 405) {
    return 'hold';
  }
  return status >= 400 ? 'park' : 'retry';
}

/** The body of a batch: counts only. Exported so a test can assert what leaves. */
export interface NoticeBody {
  idempotencyKey: string;
  kind: typeof NOTICE_KIND;
  recipients: Array<{ sub: string; newPhotos: number; toConfirm: number }>;
}

/** Read the body of batch `id`; null when it has no recipient left. */
function bodyOf(db: DatabaseInstance, id: string): NoticeBody | null {
  const rows = db
    .prepare(
      'SELECT user_id, new_photos, to_confirm FROM face_notice_recipients WHERE batch_id = ? ORDER BY user_id'
    )
    .all(id) as Array<{ user_id: string; new_photos: number; to_confirm: number }>;
  if (rows.length === 0) {
    return null;
  }
  return {
    idempotencyKey: id,
    kind: NOTICE_KIND,
    // `sub` is the member's id_user: the very value Canari's handoff token carries as `sub`.
    recipients: rows.map((r) => ({
      sub: r.user_id,
      newPhotos: r.new_photos,
      toConfirm: r.to_confirm,
    })),
  };
}

/** Delete the parked batches past their retention (they name members). Runs with the switch OFF too. */
export function pruneParkedNotices(db: DatabaseInstance, now: number = Date.now()): number {
  const pruned = db
    .prepare('DELETE FROM face_notice_outbox WHERE parked_at IS NOT NULL AND parked_at < ?')
    .run(now - PARKED_RETENTION_MS).changes;
  if (pruned > 0) {
    log.warn('parked notice batches past their retention deleted', { pruned });
  }
  return pruned;
}

function countUnsent(db: DatabaseInstance): number {
  return (
    db.prepare('SELECT COUNT(*) AS n FROM face_notice_outbox WHERE parked_at IS NULL').get() as {
      n: number;
    }
  ).n;
}

/** Whether the last drain stopped on a refused key or route (the hourly report names it). */
export function isNoticeDrainHeld(db: DatabaseInstance): boolean {
  return heldStatusOf(db) !== null;
}

const HELD_KEY = 'held_status';

/** The status that held the drain, persisted: a restart does not forget a held drain. */
function heldStatusOf(db: DatabaseInstance): number | null {
  const row = db.prepare('SELECT value FROM face_notice_state WHERE key = ?').get(HELD_KEY) as {
    value: string;
  } | null;
  return row ? Number(row.value) : null;
}

function setHeld(db: DatabaseInstance, status: number | null): void {
  if (status === null) {
    db.prepare('DELETE FROM face_notice_state WHERE key = ?').run(HELD_KEY);
    return;
  }
  db.prepare(
    'INSERT INTO face_notice_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(HELD_KEY, String(status));
}

/** What a drain did. */
export interface DrainResult {
  sent: number;
  parked: number;
  /** The drain stopped on this row: Canari unreachable, refusing the key, or failing. */
  stopped: 'transport' | 'retry' | 'hold' | null;
}

/**
 * Send every batch not yet accepted, oldest first, to `config.url` with `x-api-key`. A 2xx deletes
 * the batch (it names members: nothing is kept once delivered). The first transport failure, retry
 * or hold STOPS the drain: Canari is down or misconfigured for every row behind it too, and the
 * next ingestion tick (the existing cadence) tries again. Never throws.
 */
export async function drainNoticeOutbox(
  db: DatabaseInstance,
  fetchFn: typeof fetch,
  config: NoticeConfig,
  now: number = Date.now()
): Promise<DrainResult> {
  const result: DrainResult = { sent: 0, parked: 0, stopped: null };
  try {
    pruneParkedNotices(db, now);
    const rows = db
      .prepare('SELECT id FROM face_notice_outbox WHERE parked_at IS NULL ORDER BY created_at, id')
      .all() as Array<{ id: string }>;
    for (const { id } of rows) {
      const body = bodyOf(db, id);
      if (!body) {
        db.prepare('DELETE FROM face_notice_outbox WHERE id = ?').run(id);
        log.info('a notice batch had no recipient left: dropped unsent');
        continue;
      }
      let status: number;
      try {
        const res = await fetchFn(config.url, {
          method: 'POST',
          signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
          headers: { 'content-type': 'application/json', 'x-api-key': config.key },
          body: JSON.stringify(body),
        });
        status = res.status;
        await res.body?.cancel().catch(() => undefined);
      } catch (e) {
        db.prepare(
          'UPDATE face_notice_outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?'
        ).run(`transport: ${(e as Error).message}`.slice(0, 300), id);
        log.warn('notice send failed in transport; retried at the next tick, same key', {
          batchId: id,
          error: (e as Error).message,
        });
        result.stopped = 'transport';
        break;
      }
      const verdict = classifyStatus(status);
      if (verdict === 'sent') {
        db.prepare('DELETE FROM face_notice_outbox WHERE id = ?').run(id);
        setHeld(db, null);
        result.sent++;
        log.info('notice batch accepted by Canari', {
          batchId: id,
          recipients: body.recipients.length,
        });
        continue;
      }
      db.prepare(
        'UPDATE face_notice_outbox SET attempts = attempts + 1, last_status = ?, last_error = NULL WHERE id = ?'
      ).run(status, id);
      if (verdict !== 'hold') {
        // Canari answered about this batch: the key and the route are fine.
        setHeld(db, null);
      }
      if (verdict === 'park') {
        db.prepare('UPDATE face_notice_outbox SET parked_at = ? WHERE id = ?').run(now, id);
        result.parked++;
        log.error('Canari refused a notice batch for good: parked, never retried', {
          batchId: id,
          status,
        });
        continue;
      }
      if (verdict === 'hold') {
        // The same for every row: say it once per status, not once per tick.
        if (heldStatusOf(db) !== status) {
          setHeld(db, status);
          log.error('Canari refuses the notices key or route: the drain is held, nothing is lost', {
            status,
          });
        } else {
          log.debug('notice drain still held', { status });
        }
        result.stopped = 'hold';
        break;
      }
      log.warn('Canari could not take a notice batch now; retried at the next tick, same key', {
        batchId: id,
        status,
      });
      result.stopped = 'retry';
      break;
    }
  } catch (e) {
    log.error('notice outbox drain failed', e);
  }
  return result;
}

/** What the notice path needs of an ingestion pass. */
export interface NoticePass {
  stopped: string | null;
  truncated: boolean;
}

/** A pass is SETTLED when it ran to its end and drained the queue (see the module comment). */
export function isSettledPass(pass: NoticePass): boolean {
  return pass.stopped === null && !pass.truncated;
}

/**
 * The notice path of one ingestion tick, called right after its pass: (re)seed, batch (closing only
 * if the pass is settled), drain. OFF: only the parked-batch retention and the one-time note of the
 * switch turning off; no ledger or outbox row, no request. Never throws.
 */
export async function noticeTickAfterPass(
  db: DatabaseInstance,
  fetchFn: typeof fetch,
  pass: NoticePass,
  settings: ReturnType<typeof noticeConfigFromEnv> = noticeConfigFromEnv(),
  now: number = Date.now()
): Promise<void> {
  try {
    pruneParkedNotices(db, now);
    if (!settings.enabled || !settings.config) {
      if (settings.enabled && !misconfigLogged) {
        misconfigLogged = true;
        log.error(
          'CANARI_NOTICES_ENABLED is on but CANARI_NOTICES_URL or MIGALLERY_NOTICE_KEY is missing: no notice is prepared'
        );
      }
      noteSwitchedOff(db);
      return;
    }
    seedNoticeLedger(db, now);
    batchNoticeTick(db, isSettledPass(pass), now);
    await drainNoticeOutbox(db, fetchFn, settings.config, now);
  } catch (e) {
    log.error('notice tick failed', e);
  }
}

/** What the hourly report found. */
export interface NoticeReport {
  parked: number;
  unsent: number;
  overdue: boolean;
}

/**
 * The hourly report, once per call (never per tick). An error while any batch is parked, and an
 * error when an unsent batch is older than an hour or the drain is held, naming the age of the
 * oldest unsent row, the maximum attempts, its last status and whether the drain is held. With the
 * switch OFF it reports only what is left over (parked, unsent), and is silent when nothing is.
 */
export function reportNotices(
  db: DatabaseInstance,
  enabled: boolean = noticeConfigFromEnv().config !== null,
  now: number = Date.now()
): NoticeReport {
  const parked = (
    db
      .prepare('SELECT COUNT(*) AS n FROM face_notice_outbox WHERE parked_at IS NOT NULL')
      .get() as { n: number }
  ).n;
  const oldest = db
    .prepare(
      'SELECT created_at, last_status FROM face_notice_outbox WHERE parked_at IS NULL ORDER BY created_at, id LIMIT 1'
    )
    .get() as { created_at: number; last_status: number | null } | null;
  const unsent = countUnsent(db);
  const maxAttempts = (
    db
      .prepare(
        'SELECT COALESCE(MAX(attempts), 0) AS n FROM face_notice_outbox WHERE parked_at IS NULL'
      )
      .get() as { n: number }
  ).n;
  const ageMs = oldest ? now - oldest.created_at : 0;
  const held = isNoticeDrainHeld(db);
  const overdue = oldest !== null && (ageMs > UNSENT_OVERDUE_MS || held);
  if (parked > 0) {
    log.error('parked notice batches wait for the operator', { parked });
  }
  if (oldest && (overdue || !enabled)) {
    log.error(
      enabled
        ? 'notice batches are not reaching Canari'
        : 'notice batches left unsent while the switch is OFF',
      { unsent, oldestAgeMs: ageMs, maxAttempts, lastStatus: oldest.last_status, held }
    );
  }
  return { parked, unsent, overdue };
}
