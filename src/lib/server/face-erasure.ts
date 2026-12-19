/**
 * Undoing a member's face data: what a face withdrawal, an unlink and an account deletion remove.
 *
 * THE CONTRACT (option C, docs/wiki/face-matching-option-c.md). What ties a face to a member is
 * MiGallery's own state: the member's sealed reference templates (`face_references`), the faces
 * given to them or answered by them (`face_matches`), their consent record, and - until lot A8
 * deleted Immich's own faces and persons on 2026-11-01 - the legacy `users.photos_id` link and the person's NAME
 * and birth date in Immich. Withdrawal removes all of it. The store of every face
 * (`data/faces.db`) is not the member's: it goes with each photo, never with a withdrawal.
 *
 * TWO HALVES, AND ONLY ONE CAN FAIL. The local half - references, matches, consent, the
 * `photos_id` link, the profile photo pointer, the photo-access grants the member gave and, for an
 * account deletion, the member's id in the audit log - is MiGallery's own state and is removed
 * inside the request that asked for it ({@link eraseLocalFaceData}, {@link anonymiseUserInLogs});
 * the crops follow right after the commit ({@link finishLocalErasure}), and are OWED from inside the
 * transaction: a `face_crop_erasures` row is written with the local half and deleted only once the
 * member's crop directory is gone, so a crash between the COMMIT and the file deletion leaves a row
 * that {@link drainCropErasures} finishes at the next run (the worker's first tick after a restart,
 * or any later erasure's run). The remote half (clearing
 * a legacy person's name in Immich) can fail - Immich down, slow or refusing - so it is written to
 * the `face_erasures` journal in the SAME transaction as the local half, and
 * {@link runFaceErasures} drives it to completion.
 *
 * IDEMPOTENT FROM DURABLE STATE, NOT FROM A CLOCK. A run asks Immich what the person carries NOW,
 * clears it if it is not empty, then reads it back. The timer in {@link startFaceErasureWorker}
 * decides only WHEN the next attempt happens.
 *
 * A FAILURE IS NEVER SILENT. Every failed attempt logs an error with its cause and is counted on
 * the row; any row still pending 24 hours after it was requested is logged as an error on every
 * run, by id, until it completes.
 *
 * WHAT THIS DOES NOT REACH: the faces store, and the backups - see docs/wiki/photos-cv.md#erasure.
 */

import { env } from '#lib/server/env.ts';
import { getDatabase } from '#lib/db/database.ts';
import { createLogger } from '#lib/server/logger.ts';
import { registerShutdown } from '#lib/server/shutdown.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';
import { searchAllAssets } from '#lib/server/immich-search.ts';
import fs from 'node:fs';
import {
  deleteMemberFaceCrops,
  deletePersonFaceCrops,
  memberCropDir,
} from '#lib/server/face-crop.ts';
import { normalisePersonId } from '#lib/server/person-id.ts';
import { rotateAvatarSalt } from '#lib/server/avatar-revocation.ts';
import { withdrawFaceConsent } from '#lib/server/face-consent.ts';
import { eraseFaceReferences } from '#lib/server/face-references.ts';
import { eraseFaceNegatives } from '#lib/server/face-negatives.ts';
import { assertAnotherAdminRemains } from '#lib/server/admin-floor.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { defaultFaceEngine, redecideFaces, runExclusive } from '#lib/server/face-engine.ts';
import type { FaceKey } from '#lib/server/face-store.ts';

export { inTransaction };

const log = createLogger('face-erasure');

/** Why the face data goes. */
export type FaceErasureReason = 'withdrawal' | 'account_deletion' | 'relink' | 'admin_unlink';

/** A pending row older than this is reported as an error on every run. */
export const ERASURE_OVERDUE_MS = 24 * 60 * 60 * 1000;
/** How often the worker retries what is still pending. */
const RETRY_INTERVAL_MS = 15 * 60 * 1000;

/** How long a shutdown waits for the erasure pass in flight; inside `docker stop`'s grace period. */
const ERASURE_SHUTDOWN_WAIT_MS = 10_000;
/** The literal that replaces a deleted member's id in the audit log. */
export const DELETED_ID = '[deleted]';

type Db = ReturnType<typeof getDatabase>;

interface ErasureRow {
  id: number;
  person_id: string | null;
  reason: FaceErasureReason;
  requested_at: number;
  attempts: number;
}

/** What {@link eraseLocalFaceData} decided, for the caller to finish AFTER its commit. */
export interface LocalErasure {
  /** The member whose face data went: their face crops (lot A6) are deleted after the commit. */
  userId: string;
  /** The `face_crop_erasures` row that owes those crops' deletion until it is done. */
  cropErasure: number;
  /** The journal row, or null when no Immich person was linked (or its id is not a person id). */
  erasure: number | null;
  /** The person whose link was undone, for the crop cleanup. */
  personId: string | null;
  /** Faces the member held or rejected (lot A4): re-decided after the commit, for someone else. */
  heldFaces: FaceKey[];
}

/**
 * The local half for `userId`, inside the caller's transaction: drop the face link and profile
 * photo pointer, the grants the member GAVE (the ones on their own face photos - grants others
 * gave them are about other people's faces and stay), close the consent record, delete the sealed
 * reference templates and every match row, and journal the Immich half when there is a person to
 * clear. The file side (crops, the run) is NOT done here: a
 * file error must not roll a withdrawal back, so the caller runs {@link finishLocalErasure} after
 * its COMMIT. Called for a withdrawal, an account deletion, an admin unlink and a RELINK - the
 * old person's grants and consent never carry over to a different person.
 */
export function eraseLocalFaceData(
  db: Db,
  userId: string,
  reason: FaceErasureReason,
  now: number = Date.now()
): LocalErasure {
  const row = db.prepare('SELECT photos_id FROM users WHERE id_user = ?').get(userId) as {
    photos_id: string | null;
  } | null;
  const linked = row?.photos_id ?? null;

  db.prepare(
    'UPDATE users SET photos_id = NULL, photos_asset_id = NULL, photos_asset_source = NULL WHERE id_user = ?'
  ).run(userId);
  db.prepare('DELETE FROM photo_access_permissions WHERE owner_id = ?').run(userId);
  withdrawFaceConsent(db, userId);
  // The member's stored face templates go with the consent: withdrawal, unlink and relink all end here.
  eraseFaceReferences(db, userId);
  // And their negative examples (faces v2): a "not me" is about their face too.
  eraseFaceNegatives(db, userId);
  // And every face given to them, answered or not (lot A4). The faces they held are re-decided
  // after the commit; the rows go now, in this transaction.
  const heldFaces = eraseFaceMatches(db, userId);
  // The crops are files, deleted after the commit; the debt is written NOW, in this transaction.
  const cropErasure = Number(
    db
      .prepare('INSERT INTO face_crop_erasures (user_id, requested_at) VALUES (?, ?)')
      .run(userId, now).lastInsertRowid
  );

  if (!linked) {
    log.info('face data erased locally, no Immich person was linked', { reason });
    return { userId, cropErasure, erasure: null, personId: null, heldFaces };
  }
  const personId = normalisePersonId(linked);
  if (!personId) {
    // A link an admin stored by hand that is not a person id: nothing in Immich can be named.
    log.warn('face link was not a person id; nothing journaled', { reason });
    return { userId, cropErasure, erasure: null, personId: null, heldFaces };
  }

  const info = db
    .prepare('INSERT INTO face_erasures (person_id, reason, requested_at) VALUES (?, ?, ?)')
    .run(personId, reason, now);
  log.info('face data erased locally, Immich erasure journaled', {
    erasure: info.lastInsertRowid,
    reason,
  });
  return { userId, cropErasure, erasure: Number(info.lastInsertRowid), personId, heldFaces };
}

/**
 * Delete the crop directory one `face_crop_erasures` row owes, then the row - only once the
 * directory is really gone, so a file error leaves the debt for the next run. A crop is a cache
 * (`generateMemberFaceCrop` cuts it again on a miss), so deleting it late is always safe, even for a
 * member who enrolled again meanwhile. Never throws. Returns whether the row was settled.
 */
function settleCropErasure(db: Db, id: number, userId: string): boolean {
  deleteMemberFaceCrops(userId);
  if (fs.existsSync(memberCropDir(userId))) {
    log.error('member face crops still on disk; the erasure stays owed', { cropErasure: id });
    return false;
  }
  try {
    db.prepare('DELETE FROM face_crop_erasures WHERE id = ?').run(id);
  } catch (e) {
    log.error('a settled crop erasure could not be closed; it will be redone', e);
    return false;
  }
  return true;
}

/**
 * Finish every crop erasure still owed - the ones a crash between a COMMIT and
 * {@link finishLocalErasure} left behind. Runs at the start of every erasure pass, so the
 * worker's first tick after a restart finishes them. Logs each one it settles at WARN (it should
 * have been settled by its own request), and one still owed after 24 hours at ERROR. Never throws.
 */
export function drainCropErasures(db: Db, now: number = Date.now()): number {
  let rows: Array<{ id: number; user_id: string; requested_at: number }>;
  try {
    rows = db
      .prepare('SELECT id, user_id, requested_at FROM face_crop_erasures ORDER BY id')
      .all() as Array<{ id: number; user_id: string; requested_at: number }>;
  } catch (e) {
    log.error('owed crop erasures could not be read', e);
    return 0;
  }
  let settled = 0;
  for (const row of rows) {
    if (settleCropErasure(db, row.id, row.user_id)) {
      settled++;
      log.warn('a crop erasure left by an interrupted request was finished', {
        cropErasure: row.id,
      });
    } else if (now - row.requested_at > ERASURE_OVERDUE_MS) {
      log.error('crop erasure OVERDUE: still owed more than 24h after it was requested', {
        cropErasure: row.id,
      });
    }
  }
  return settled;
}

/**
 * Delete every match row of `userId` (lot A4) and return every face they named - held, or
 * rejected (that exclusion goes with them) - for {@link finishLocalErasure} to re-decide. Inside
 * the caller's transaction.
 */
export function eraseFaceMatches(db: Db, userId: string): FaceKey[] {
  const held = (
    db
      .prepare('SELECT asset_id, face_index FROM face_matches WHERE user_id = ?')
      .all(userId) as Array<{ asset_id: string; face_index: number }>
  ).map((r) => ({ assetId: r.asset_id, faceIndex: r.face_index }));
  const deleted = db.prepare('DELETE FROM face_matches WHERE user_id = ?').run(userId).changes;
  log.info('face matches erased', { deleted, held: held.length });
  return held;
}

/**
 * After the COMMIT: delete the member's face crops - the confirmation thumbnails and the profile
 * photo of lot A6 - and the old Immich person's (never throws), kick the Immich half, and re-decide
 * the faces the member held so they can go to the next member (best effort, logged: the erasure
 * itself is already complete). Every path that erases a member's face data ends here, so no crop
 * of theirs survives a withdrawal, an unlink or an account deletion.
 */
export function finishLocalErasure(local: LocalErasure, db: Db = getDatabase()): void {
  settleCropErasure(db, local.cropErasure, local.userId);
  if (local.personId) {
    deletePersonFaceCrops(local.personId);
  }
  if (local.erasure !== null) {
    kickFaceErasures();
  }
  if (local.heldFaces.length === 0) {
    return;
  }
  // The erasure is committed: nothing after it may turn the member's request into an error.
  try {
    const engine = defaultFaceEngine();
    if (!engine) {
      log.error('face store unavailable; the faces of an erased member are left undecided', {
        faces: local.heldFaces.length,
      });
      return;
    }
    runExclusive(() => redecideFaces(engine, local.heldFaces)).catch((e: unknown) =>
      log.error('re-deciding the faces of an erased member failed', e)
    );
  } catch (e) {
    log.error('re-deciding the faces of an erased member could not start', e);
  }
}

/** Start a run and never leave its rejection unhandled. */
export function kickFaceErasures(): void {
  runFaceErasures().catch((e: unknown) => log.error('face erasure run crashed', e));
}

/**
 * Replace a deleted member's id wherever the audit log names them - as the actor, or as the
 * target of a user event (whose details carry their name, so those go too). The events stay, so
 * the log still says WHAT happened; it no longer says to whom.
 */
export function anonymiseUserInLogs(db: Db, userId: string, personId: string | null): void {
  // The address goes with the id: an IP and a timestamp identify a person as well as a name.
  const actor = db
    .prepare('UPDATE logs SET actor = ?, ip = NULL WHERE actor = ?')
    .run(DELETED_ID, userId);
  const target = db
    .prepare(
      "UPDATE logs SET target_id = ?, details = NULL WHERE target_type = 'user' AND target_id = ?"
    )
    .run(DELETED_ID, userId);
  // Any other row whose details name the member (an id inside a JSON blob) loses its details.
  // An EXACT match on the quoted JSON string value: a bare substring would NULL the details of
  // every row naming a longer id that merely contains a short one (`admin`, `member`).
  const inDetails = db
    .prepare("UPDATE logs SET details = NULL WHERE details LIKE ? ESCAPE '!'")
    .run(`%"${userId.replace(/[!%_]/g, (c) => `!${c}`)}"%`).changes;
  let person = 0;
  if (personId) {
    person = db
      .prepare("UPDATE logs SET target_id = ? WHERE target_type = 'person' AND target_id = ?")
      .run(DELETED_ID, personId).changes;
  }
  log.info('audit log anonymised for a deleted account', {
    asActor: actor.changes,
    asTarget: target.changes,
    inDetails,
    asPerson: person,
  });
}

/**
 * Delete account `userId` and everything that names it, in one transaction: its face data (the
 * Immich half journaled), its id and address in the audit log, its per-user album grants, then
 * the row - whose foreign keys take its sessions, favorites and remaining grants with it. Kicks
 * the Immich half when there is one.
 * Returns false when there was no such account; throws LastAdminError, deleting nothing, when it
 * is the last administrator (admin-floor.ts).
 */
export function deleteUserAccount(db: Db, userId: string): boolean {
  const erasure = inTransaction(db, () => deleteUserAccountRows(db, userId));
  if (!erasure) {
    return false;
  }
  finishLocalErasure(erasure, db);
  log.info('account deleted', { erasureJournaled: erasure.erasure !== null });
  return true;
}

/**
 * The rows of {@link deleteUserAccount}, INSIDE the caller's transaction, for a caller that must
 * delete the account in the same transaction as other writes (the Alumni merge moves what the
 * account owns, then deletes it: `alumni-merge.ts`). Returns null when there is no such account,
 * else what the caller passes to {@link finishLocalErasure} AFTER its commit. Throws
 * LastAdminError when it is the last administrator, which rolls the caller's transaction back.
 */
export function deleteUserAccountRows(db: Db, userId: string): LocalErasure | null {
  const row = db.prepare('SELECT photos_id FROM users WHERE id_user = ?').get(userId) as {
    photos_id: string | null;
  } | null;
  if (!row) {
    return null;
  }
  // Throws LastAdminError, which rolls the whole deletion back (admin-floor.ts).
  assertAnotherAdminRemains(db, userId);
  const erasure = eraseLocalFaceData(db, userId, 'account_deletion');
  anonymiseUserInLogs(db, userId, normalisePersonId(row.photos_id));
  // A recreated account of the same id must not re-validate the signed avatar URLs issued for
  // this one. The id stays in avatar_revocations as a tombstone (no personal data).
  rotateAvatarSalt(db, userId);
  // Per-user album grants name the member and carry no foreign key, so they do not cascade.
  db.prepare("DELETE FROM album_permissions WHERE kind = 'user' AND value = ?").run(userId);
  // The keys and share links this account made outlive it, owned by nobody: the id is personal data.
  db.prepare('UPDATE api_keys SET owner_id = NULL WHERE owner_id = ?').run(userId);
  db.prepare('UPDATE album_share_tokens SET created_by = NULL WHERE created_by = ?').run(userId);
  db.prepare('DELETE FROM users WHERE id_user = ?').run(userId);
  return erasure;
}

function immich(): { base: string; key: string } {
  const base = env.IMMICH_BASE_URL?.replace(/\/$/, '');
  if (!base) {
    throw new Error('IMMICH_BASE_URL not configured');
  }
  return { base, key: env.IMMICH_API_KEY ?? '' };
}

async function immichCall(
  fetchFn: typeof fetch,
  method: string,
  path: string,
  body?: unknown
): Promise<Response> {
  const { base, key } = immich();
  return fetchFn(`${base}/api/${path}`, {
    method,
    signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS),
    headers: {
      'x-api-key': key,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/**
 * The error for a refused Immich call. The response body is deliberately NOT included: Immich
 * echoes the request, and a person's name is what this code exists to remove - it must not end up
 * in `face_erasures.last_error` or the logs.
 */
async function failure(res: Response, what: string): Promise<Error> {
  await res.body?.cancel().catch(() => undefined);
  return new Error(`${what}: ${res.status}`);
}

const SEARCH_PAGE = 500;
const SEARCH_MAX_PAGES = 200;

/**
 * Every asset Immich lists for `personId`, trashed ones included (the structured filter keeps the
 * bin unless told otherwise, so there is deliberately no `trashedAt` clause). Throws if the cap is
 * reached.
 */
async function personAssets(
  fetchFn: typeof fetch,
  personId: string
): Promise<Array<{ id: string }>> {
  const assets = await searchAllAssets(
    fetchFn,
    { personIds: { any: [personId] } },
    { size: SEARCH_PAGE, maxPages: SEARCH_MAX_PAGES }
  );
  if (assets.length >= SEARCH_PAGE * SEARCH_MAX_PAGES) {
    // The search stopped at its cap, so "everything" is not known: do not act as if it were.
    throw new Error('person search reached its page cap');
  }
  return assets;
}

interface PersonIdentity {
  name?: string | null;
  birthDate?: string | null;
}

/**
 * The Immich half for one person: remove its NAME and birth date, then read it back. The cluster
 * and its faces stay (anonymous clusters are accepted). Throws on any Immich refusal, or when the
 * identity is still there after the write - the caller records it and retries later.
 *
 * Immich answers 400 both for "not found" and for "no access", and a 404 may come from anything
 * between us and it, so "absent" is never believed on the status alone: only when a search by
 * that person finds nothing either.
 */
export async function eraseImmichPerson(
  fetchFn: typeof fetch,
  personId: string
): Promise<{ outcome: 'erased' | 'absent' }> {
  const path = `people/${encodeURIComponent(personId)}`;
  const person = await immichCall(fetchFn, 'GET', path);
  if (person.status === 404 || person.status === 400) {
    const left = await personAssets(fetchFn, personId);
    if (left.length > 0) {
      throw new Error(
        `person lookup answered ${person.status} but ${left.length} asset(s) still show it`
      );
    }
    return { outcome: 'absent' };
  }
  if (!person.ok) {
    throw await failure(person, 'person lookup');
  }
  const before = (await person.json()) as PersonIdentity;
  if (!before.name && !before.birthDate) {
    return { outcome: 'erased' };
  }

  // `name: null`, as Immich v5 expects; v4 already accepts it and stores "" (PersonUpdateDto,
  // `nullAsEmptyString`), so the read-back below sees "" today and null from v5 on.
  const put = await immichCall(fetchFn, 'PUT', path, { name: null, birthDate: null });
  if (!put.ok) {
    throw await failure(put, 'clear the person identity');
  }
  const after = await immichCall(fetchFn, 'GET', path);
  if (!after.ok) {
    throw await failure(after, 'person re-read');
  }
  const check = (await after.json()) as PersonIdentity;
  if (check.name || check.birthDate) {
    throw new Error('the person still carries a name or birth date after the write');
  }
  return { outcome: 'erased' };
}

let running: Promise<void> | null = null;
let rerun = false;

/**
 * Drive every pending erasure. A call made while a run is in progress does not start a second
 * one in parallel; it asks for ONE more pass after it, because the run in progress read the
 * journal before the caller's row existed. NEVER REJECTS (a pass that fails is logged and the next tick retries): each row's failure is logged and
 * recorded on that row, and the next row still runs.
 */
export function runFaceErasures(fetchFn: typeof fetch = fetch): Promise<void> {
  if (running) {
    rerun = true;
    return running;
  }
  running = (async () => {
    do {
      rerun = false;
      try {
        await runOnce(fetchFn);
      } catch (e) {
        log.error('face erasure pass failed', e);
      }
    } while (rerun);
  })().finally(() => {
    running = null;
  });
  return running;
}

async function runOnce(fetchFn: typeof fetch): Promise<void> {
  const db = getDatabase();
  drainCropErasures(db);
  const pending = db
    .prepare(
      'SELECT id, person_id, reason, requested_at, attempts FROM face_erasures WHERE done_at IS NULL ORDER BY id'
    )
    .all() as ErasureRow[];
  if (pending.length === 0) {
    return;
  }
  log.info('face erasures to run', { pending: pending.length });

  for (const row of pending) {
    const now = Date.now();
    try {
      const personId = row.person_id;
      // A row left behind by an earlier link: if the person now belongs to a member, clearing its
      // name or crops would erase someone else's live link. Close the row, touch nothing.
      const relinked = personId
        ? db.prepare('SELECT 1 FROM users WHERE photos_id = ?').get(personId)
        : null;
      if (relinked) {
        db.prepare(
          `UPDATE face_erasures SET done_at = ?, outcome = 'relinked', person_id = NULL, last_error = NULL,
             attempts = attempts + 1, last_attempt_at = ? WHERE id = ?`
        ).run(now, now, row.id);
        log.info('face erasure skipped, person relinked', { erasure: row.id });
        continue;
      }
      const result = personId
        ? await eraseImmichPerson(fetchFn, personId)
        : { outcome: 'absent' as const };

      db.prepare(
        `UPDATE face_erasures SET done_at = ?, outcome = ?, person_id = NULL, last_error = NULL,
           attempts = attempts + 1, last_attempt_at = ?
         WHERE id = ?`
      ).run(now, result.outcome, now, row.id);
      if (personId) {
        // Crops may have been regenerated while the person still carried the link.
        deletePersonFaceCrops(personId);
      }
      log.info('face erasure done', { erasure: row.id, outcome: result.outcome });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      try {
        db.prepare(
          'UPDATE face_erasures SET attempts = attempts + 1, last_attempt_at = ?, last_error = ? WHERE id = ?'
        ).run(now, message.slice(0, 500), row.id);
      } catch (writeErr) {
        log.error('face erasure attempt could not be recorded', writeErr);
      }
      log.error('face erasure attempt failed, will retry', {
        erasure: row.id,
        attempt: row.attempts + 1,
        error: message,
      });
    }
  }

  try {
    reportOverdue(db, Date.now());
  } catch (e) {
    log.error('face erasure overdue report failed', e);
  }
}

/** Log, as an error, every erasure still pending more than {@link ERASURE_OVERDUE_MS} after it was asked. */
export function reportOverdue(db: Db, now: number): number {
  const overdue = db
    .prepare(
      'SELECT id, reason, requested_at, attempts, last_error FROM face_erasures WHERE done_at IS NULL AND requested_at < ?'
    )
    .all(now - ERASURE_OVERDUE_MS) as Array<ErasureRow & { last_error: string | null }>;
  for (const row of overdue) {
    log.error('face erasure OVERDUE: still pending more than 24h after it was requested', {
      erasure: row.id,
      reason: row.reason,
      requestedAt: new Date(row.requested_at).toISOString(),
      attempts: row.attempts,
      lastError: row.last_error,
    });
  }
  return overdue.length;
}

let workerStarted = false;

/**
 * Start the in-process retry loop: once now (to pick up what a restart interrupted), then every
 * 15 minutes. A request that journals an erasure also kicks a run itself, so the timer only
 * matters when Immich failed.
 */
export function startFaceErasureWorker(): void {
  if (workerStarted) {
    return;
  }
  workerStarted = true;
  const tick = () => {
    kickFaceErasures();
  };
  const first = setTimeout(tick, 30_000);
  const interval = setInterval(tick, RETRY_INTERVAL_MS);
  registerShutdown('face erasure worker', async () => {
    clearTimeout(first);
    clearInterval(interval);
    if (!running) {
      return;
    }
    // A pass in flight is allowed to finish, but not past `docker stop`'s grace period. What it
    // leaves unfinished is NOT lost: every erasure is journaled and the next boot's first tick
    // picks the row up again (see runOnce).
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const finished = await Promise.race([
      running.then(() => true),
      new Promise<boolean>((resolve) => {
        deadline = setTimeout(() => resolve(false), ERASURE_SHUTDOWN_WAIT_MS);
      }),
    ]);
    clearTimeout(deadline);
    if (!finished) {
      log.warn('face erasure pass still running at shutdown, left for the next start');
    }
  });
  log.info('face erasure worker started');
}
