/**
 * Undoing a member's face data: what a face withdrawal (the member's or an admin's) and an account
 * deletion remove.
 *
 * THE CONTRACT (option C, docs/wiki/face-matching-option-c.md). What ties a face to a member is
 * MiGallery's own state: the member's sealed reference templates (`face_references`), the faces
 * given to them or answered by them (`face_matches`), their consent record and their face crops.
 * Withdrawal removes all of it. The store of every face (`data/faces.db`) is not the member's: it
 * goes with each photo, never with a withdrawal. Until 2026-12-19 a legacy `users.photos_id` link
 * and a journal clearing the Immich person's name (`face_erasures`) were part of this; Immich's
 * persons were deleted on 2026-11-01 (lot A8) and both are retired, so there is no remote half.
 *
 * ONE HALF, IN THE REQUEST. References, matches, consent, the profile photo pointer, the
 * photo-access grants the member gave and, for an account deletion, the member's id in the audit
 * log are MiGallery's own state and are removed inside the request that asked for it
 * ({@link eraseLocalFaceData}, {@link anonymiseUserInLogs}); the crops follow right after the
 * commit ({@link finishLocalErasure}), and are OWED from inside the transaction: a
 * `face_crop_erasures` row is written with the local half and deleted only once the member's crop
 * directory is gone, so a crash between the COMMIT and the file deletion leaves a row that
 * {@link drainCropErasures} finishes at the next run (the worker's first tick after a restart).
 * The timer in {@link startFaceErasureWorker} decides only WHEN the next attempt happens.
 *
 * A FAILURE IS NEVER SILENT. A crop erasure still owed 24 hours after it was requested is logged
 * as an error on every run, by id, until it completes.
 *
 * WHAT THIS DOES NOT REACH: the faces store, and the backups - see docs/wiki/photos-cv.md#erasure.
 */

import { getDatabase } from '#lib/db/database.ts';
import { createLogger } from '#lib/server/logger.ts';
import { registerShutdown } from '#lib/server/shutdown.ts';
import fs from 'node:fs';
import {
  deleteMemberFaceCrops,
  memberCropDir,
  purgeLegacyPersonCrops,
} from '#lib/server/face-crop.ts';
import { rotateAvatarSalt } from '#lib/server/avatar-revocation.ts';
import { withdrawFaceConsent } from '#lib/server/face-consent.ts';
import { eraseFaceReferences } from '#lib/server/face-references.ts';
import { eraseFaceNegatives } from '#lib/server/face-negatives.ts';
import { eraseFaceNotices } from '#lib/server/face-notices.ts';
import { assertAnotherAdminRemains } from '#lib/server/admin-floor.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { defaultFaceEngine, redecideFaces, runExclusive } from '#lib/server/face-engine.ts';
import type { FaceKey } from '#lib/server/face-store.ts';

export { inTransaction };

const log = createLogger('face-erasure');

/** Why the face data goes. */
export type FaceErasureReason = 'withdrawal' | 'admin_withdrawal' | 'account_deletion';

/** A pending row older than this is reported as an error on every run. */
export const ERASURE_OVERDUE_MS = 24 * 60 * 60 * 1000;
/** How often the worker retries what is still pending. */
const RETRY_INTERVAL_MS = 15 * 60 * 1000;
/** How long after boot the worker's first tick runs. */
const FIRST_TICK_MS = 30_000;
/** The literal that replaces a deleted member's id in the audit log. */
export const DELETED_ID = '[deleted]';

type Db = ReturnType<typeof getDatabase>;

/** What {@link eraseLocalFaceData} decided, for the caller to finish AFTER its commit. */
export interface LocalErasure {
  /** The member whose face data went: their face crops (lot A6) are deleted after the commit. */
  userId: string;
  /** The `face_crop_erasures` row that owes those crops' deletion until it is done. */
  cropErasure: number;
  /** Faces the member held or rejected (lot A4): re-decided after the commit, for someone else. */
  heldFaces: FaceKey[];
}

/**
 * The local half for `userId`, inside the caller's transaction: drop the profile
 * photo pointer, the grants the member GAVE (the ones on their own face photos - grants others
 * gave them are about other people's faces and stay), close the consent record, delete the sealed
 * reference templates and every match row. The file side (crops, the re-decision) is NOT done
 * here: a file error must not roll a withdrawal back, so the caller runs
 * {@link finishLocalErasure} after its COMMIT. Called for a withdrawal (the member's or an
 * admin's) and an account deletion.
 */
export function eraseLocalFaceData(
  db: Db,
  userId: string,
  reason: FaceErasureReason,
  now: number = Date.now()
): LocalErasure {
  log.info('erasing the local face data of a member', { reason });
  db.prepare(
    'UPDATE users SET photos_asset_id = NULL, photos_asset_source = NULL WHERE id_user = ?'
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
  // And what Canari was told or is yet to be told about their photos: the ledger, the open batch,
  // their entry in any unsent outbox batch (docs/wiki/canari-notices.md).
  eraseFaceNotices(db, userId);
  // The crops are files, deleted after the commit; the debt is written NOW, in this transaction.
  const cropErasure = Number(
    db
      .prepare('INSERT INTO face_crop_erasures (user_id, requested_at) VALUES (?, ?)')
      .run(userId, now).lastInsertRowid
  );
  log.info('face data erased locally', { reason, heldFaces: heldFaces.length });
  return { userId, cropErasure, heldFaces };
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
 * photo of lot A6 (never throws), and re-decide the faces the member held so they can go to the next member (best effort, logged: the erasure
 * itself is already complete). Every path that erases a member's face data ends here, so no crop
 * of theirs survives a withdrawal or an account deletion.
 */
export function finishLocalErasure(local: LocalErasure, db: Db = getDatabase()): void {
  settleCropErasure(db, local.cropErasure, local.userId);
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

/**
 * Replace a deleted member's id wherever the audit log names them - as the actor, or as the
 * target of a user event (whose details carry their name, so those go too). The events stay, so
 * the log still says WHAT happened; it no longer says to whom.
 */
export function anonymiseUserInLogs(db: Db, userId: string): void {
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
  log.info('audit log anonymised for a deleted account', {
    asActor: actor.changes,
    asTarget: target.changes,
    inDetails,
  });
}

/**
 * Delete account `userId` and everything that names it, in one transaction: its face data, its id and address in the audit log, its per-user album grants, then
 * the row - whose foreign keys take its sessions, favorites and remaining grants with it.
 * Returns false when there was no such account; throws LastAdminError, deleting nothing, when it
 * is the last administrator (admin-floor.ts).
 */
export function deleteUserAccount(db: Db, userId: string): boolean {
  const erasure = inTransaction(db, () => deleteUserAccountRows(db, userId));
  if (!erasure) {
    return false;
  }
  finishLocalErasure(erasure, db);
  log.info('account deleted');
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
  const row = db.prepare('SELECT 1 AS found FROM users WHERE id_user = ?').get(userId);
  if (!row) {
    log.debug('account deletion: no such account');
    return null;
  }
  // Throws LastAdminError, which rolls the whole deletion back (admin-floor.ts).
  assertAnotherAdminRemains(db, userId);
  const erasure = eraseLocalFaceData(db, userId, 'account_deletion');
  anonymiseUserInLogs(db, userId);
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

let workerStarted = false;

/**
 * Start the in-process retry loop: once shortly after boot (to pick up what a restart
 * interrupted), then every 15 minutes. It finishes the crop erasures still owed
 * ({@link drainCropErasures}); the first tick also removes the crops of the retired A1 layout,
 * keyed by an Immich person ({@link purgeLegacyPersonCrops}), which nothing can find by member
 * any more. A request that erases face data settles its own crops, so the timer only matters
 * after a crash or a file error.
 */
export function startFaceErasureWorker(): void {
  if (workerStarted) {
    return;
  }
  workerStarted = true;
  const tick = () => {
    try {
      drainCropErasures(getDatabase());
    } catch (e) {
      log.error('crop erasure pass failed', e);
    }
  };
  const first = setTimeout(() => {
    try {
      purgeLegacyPersonCrops();
    } catch (e) {
      log.error('legacy person crops purge failed', e);
    }
    tick();
  }, FIRST_TICK_MS);
  const interval = setInterval(tick, RETRY_INTERVAL_MS);
  registerShutdown('face erasure worker', async () => {
    clearTimeout(first);
    clearInterval(interval);
  });
  log.info('face erasure worker started');
}
