/**
 * A DEFAULT profile photo for a member who has no valid one (owner, 2026-11-01,
 * docs/wiki/face-matching-option-c.md, "The default profile photo").
 *
 * WHY. Before lot A6 a member who never picked a photo still had an avatar: the route fell back to
 * Immich's thumbnail of their person, the face Immich FEATURED for it. A6 removed every person
 * call, so every member who never chose shows initials. This puts a real photo back, from the
 * member's own matches only.
 *
 * WHAT IS VALID. A profile photo is valid while it is a VISIBLE match of the member's
 * (`profileFace`) AND Immich still has the asset. A CHOSEN photo is replaced only when a direct
 * read says `trashed` (`assetPresence`: Immich answers one 400 for deleted, unseen and LOCKED, so a
 * 400 is unknown and the choice is kept). Otherwise - none set, the asset gone, the face rejected
 * or given to someone else - the default is the best of their visible matches by
 * `compareProfileCandidates`. (The one-off run of 2026-11 that could also use the face Immich
 * featured for the member's old person, and an export of every asset Immich held, is deleted with
 * `users.photos_id`, 2026-12-19: those persons no longer exist.)
 *
 * NEVER A CLAIM (lead, 2026-11-01). This runs unattended: it never writes `confirmed`, never
 * calls `claimFace`, never moves a face from another member.
 *
 * A CHOICE IS NEVER OVERWRITTEN. `users.photos_asset_source` says `chosen` (the member, or an admin
 * for them, through PUT /api/users/me/profile-photo) or `default`. A valid choice is kept as it
 * is; a valid default may be replaced by a better default; an INVALID choice (the photo is gone)
 * is replaced by a default, recorded as such, since there is nothing left to keep.
 *
 * Immich is read OUTSIDE the engine lock (network), the decision and the write inside it.
 */

import type { DatabaseInstance } from '#lib/db/database.ts';
import { FACE_MODEL, FACE_SELECTION_UNDONE } from '#lib/face-embedding.ts';
import { rankProfileCandidates, type ProfileCandidate } from '#lib/profile-photo-rank.ts';
import { runExclusive, type FaceEngine } from '#lib/server/face-engine.ts';
import { VISIBLE_MATCH_SQL, profileFace } from '#lib/server/face-photos.ts';
import { assetPresence, searchAssetsByIds } from '#lib/server/immich-search.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('profile-photo-default');

/** How many ranked candidates are checked against Immich (one request): the first alive wins. */
export const CANDIDATES_CHECKED = 25;

/** What one member's evaluation did (never an id). */
export type DefaultOutcome = 'kept_choice' | 'kept_default' | 'set_scored' | 'none';

/** The member's profile photo pointer and whether it was chosen. */
export function profilePhotoOf(
  db: DatabaseInstance,
  userId: string
): { assetId: string | null; source: 'chosen' | 'default' | null } {
  const row = db
    .prepare('SELECT photos_asset_id, photos_asset_source FROM users WHERE id_user = ?')
    .get(userId) as { photos_asset_id: string | null; photos_asset_source: string | null } | null;
  const assetId = row?.photos_asset_id || null;
  const source = row?.photos_asset_source;
  return {
    assetId,
    source: !assetId ? null : source === 'default' ? 'default' : 'chosen',
  };
}

/** Every visible face of the member with what the ranking reads (no capture date yet). */
export function profileCandidates(engine: FaceEngine, userId: string): ProfileCandidate[] {
  const rows = engine.db
    .prepare(
      `SELECT asset_id, face_index, state, distance FROM face_matches
        WHERE user_id = ? AND model = ? AND ${VISIBLE_MATCH_SQL}`
    )
    .all(userId, FACE_MODEL) as Array<{
    asset_id: string;
    face_index: number;
    state: string;
    distance: number;
  }>;
  const boxOf = engine.faceDb.prepare(
    `SELECT x1, y1, x2, y2, img_w, img_h, score FROM face_embeddings
      WHERE asset_id = ? AND face_index = ? AND model = ?`
  );
  const facesOn = engine.faceDb.prepare(
    'SELECT COUNT(*) AS n FROM face_embeddings WHERE asset_id = ? AND model = ?'
  );
  const out: ProfileCandidate[] = [];
  for (const r of rows) {
    const b = boxOf.get(r.asset_id, r.face_index, FACE_MODEL) as {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      img_w: number;
      img_h: number;
      score: number | null;
    } | null;
    if (!b) {
      // No box, no crop: the avatar could not be cut from it.
      continue;
    }
    const frame = b.img_w * b.img_h;
    out.push({
      assetId: r.asset_id,
      faceIndex: r.face_index,
      confirmed: r.state === 'confirmed',
      distance: r.distance,
      areaRatio: frame > 0 ? Math.max(0, ((b.x2 - b.x1) * (b.y2 - b.y1)) / frame) : 0,
      score: b.score,
      facesOnPhoto: (facesOn.get(r.asset_id, FACE_MODEL) as { n: number }).n,
      takenAt: null,
    });
  }
  return out;
}

/** The assets Immich still serves among `ids` (not trashed, not deleted), with their capture date. */
async function aliveAssets(
  fetchFn: typeof fetch,
  ids: readonly string[]
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    return out;
  }
  for (const asset of await searchAssetsByIds(fetchFn, unique)) {
    const t = Date.parse(asset.fileCreatedAt ?? asset.localDateTime ?? '');
    out.set(asset.id, Number.isFinite(t) ? t : null);
  }
  return out;
}

/**
 * Give `userId` a default profile photo when they have no valid one (module header). A choice goes
 * only when its photo is in the trash. Throws when Immich cannot be read: nothing is written then.
 */
export async function ensureDefaultProfilePhoto(
  engine: FaceEngine,
  userId: string,
  fetchFn: typeof fetch,
  options: {
    /** Leave a member whose face selection an admin undid alone (checked inside the lock). */
    unlessUndone?: boolean;
  } = {}
): Promise<DefaultOutcome> {
  const { db } = engine;
  const current = profilePhotoOf(db, userId);
  const ranked = rankProfileCandidates(profileCandidates(engine, userId));
  const top = ranked.slice(0, CANDIDATES_CHECKED);
  log.debug('default profile photo: evaluating a member', { candidates: ranked.length });
  if (ranked.length === 0) {
    // No visible match at all (so no valid photo either): nothing to pick, nothing to ask Immich.
    return 'none';
  }
  const alive = await aliveAssets(fetchFn, [
    ...(current.assetId ? [current.assetId] : []),
    ...top.map((c) => c.assetId),
  ]);
  const stillTheirs = !!current.assetId && !!profileFace(db, userId, current.assetId);
  // A choice is kept unless its photo is KNOWN to be gone (module header); a default may go on
  // less (the search's answer).
  const currentValid = stillTheirs && (await currentStillThere());
  if (currentValid && current.source === 'chosen') {
    log.debug('profile photo kept: the member chose it and it is still theirs');
    return 'kept_choice';
  }

  return runExclusive((): DefaultOutcome => {
    if (options.unlessUndone) {
      const undone = db
        .prepare(
          'SELECT 1 FROM face_reference_selection WHERE user_id = ? AND model = ? AND version = ?'
        )
        .get(userId, FACE_MODEL, FACE_SELECTION_UNDONE);
      if (undone) {
        log.debug('default profile photo skipped: the selection was undone');
        return 'none';
      }
    }
    // The best of their visible matches that Immich still serves; ties read the capture date.
    const best = rankProfileCandidates(
      top
        .filter((c) => alive.has(c.assetId))
        .map((c) => ({ ...c, takenAt: alive.get(c.assetId) ?? null }))
    )[0];
    if (best) {
      return write(best.assetId, 'set_scored');
    }
    log.debug('no default profile photo: no visible match Immich still serves');
    return currentValid ? 'kept_default' : 'none';
  });

  /** Whether Immich still has the current photo, as far as the evidence for its source goes. */
  async function currentStillThere(): Promise<boolean> {
    const assetId = current.assetId as string;
    if (current.source !== 'chosen') {
      return alive.has(assetId);
    }
    if (alive.has(assetId)) {
      return true;
    }
    const presence = await assetPresence(fetchFn, assetId);
    if (presence === 'unknown') {
      log.info('chosen photo kept: Immich does not say it is gone');
    }
    return presence !== 'trashed';
  }

  /** Point the profile photo at `assetId` as a default (unless it already is, or a dry run). */
  function write(assetId: string, outcome: DefaultOutcome): DefaultOutcome {
    // Re-read inside the lock: a choice made while Immich answered is never overwritten.
    const now = profilePhotoOf(db, userId);
    if (now.source === 'chosen' && now.assetId && profileFace(db, userId, now.assetId)) {
      if (now.assetId !== current.assetId || currentValid) {
        return 'kept_choice';
      }
    }
    if (now.assetId === assetId && now.source === 'default') {
      return 'kept_default';
    }
    db.prepare(
      "UPDATE users SET photos_asset_id = ?, photos_asset_source = 'default' WHERE id_user = ?"
    ).run(assetId, userId);
    return outcome;
  }
}

/** The background re-evaluation of each member, while it runs. */
const inFlight = new Map<string, Promise<void>>();

/**
 * Re-evaluate one member's default in the background (the avatar found no valid photo). At most
 * one per member at a time; never awaited by the request; a failure is logged.
 */
export function scheduleDefaultProfilePhoto(
  engine: FaceEngine,
  userId: string,
  fetchFn: typeof fetch
): void {
  if (inFlight.has(userId)) {
    return;
  }
  const run = ensureDefaultProfilePhoto(engine, userId, fetchFn)
    .then((outcome) => log.info('default profile photo re-evaluated', { outcome }))
    .catch((e: unknown) =>
      log.error('default profile photo re-evaluation failed', { message: (e as Error).message })
    )
    .finally(() => inFlight.delete(userId));
  inFlight.set(userId, run);
}

/**
 * The end of every background re-evaluation running now. Never rejects. What a caller that must
 * see their results awaits (the tests), instead of a clock - and what a test awaits before the
 * next one, since a run left in flight makes the next schedule for that member a no-op.
 */
export async function defaultPhotosSettled(): Promise<void> {
  await Promise.all(inFlight.values());
}
