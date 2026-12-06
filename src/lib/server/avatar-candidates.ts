/**
 * The photos a member may choose their Canari avatar among, and the square Canari cuts from one
 * (docs/wiki/face-matching-option-c.md, "The avatar candidates of Canari").
 *
 * WHY HERE. Canari's profile photo is a reference (photo id + a square) into this gallery, never an
 * uploaded copy, so nothing new needs moderating. Only this side knows which photos are the
 * member's own face-matched ones, so the three questions - which photos, the photo itself, the
 * cut - are answered here and nowhere else.
 *
 * ONE GATE FOR ALL THREE: `candidateFace`. A photo is offered, served or cut only while it is a
 * VISIBLE match of THAT member (`profileFace`: not rejected, not waiting for an answer, not given to
 * someone else, not deleted by a withdrawal). Anything else is `notfound`, and never says which of
 * those it was. The cut must also CONTAIN the member's whole face box, so a square can never be
 * aimed away from the member onto the people standing beside them.
 *
 * Nothing here returns a distance, a band, another member, or writes to disk: a crop is made per
 * request, so no copy outlives a withdrawal.
 */

import type { DatabaseInstance } from '#lib/db/database.ts';
import { FACE_MODEL } from '#lib/face-embedding.ts';
import { VISIBLE_MATCH_SQL, profileFace } from '#lib/server/face-photos.ts';
import { loadFaceBox, type FaceKey } from '#lib/server/face-store.ts';
import { fetchImmichImage, OUTPUT_SIZE, type FaceBox } from '#lib/server/face-crop.ts';
import sharp from '#lib/server/sharp-config.ts';
import { acquireSharp } from '#lib/server/sharp-limit.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('avatar-candidates');

/** At most this many photos are offered: a picker is a grid, not an archive. */
export const MAX_CANDIDATES = 60;

const WEBP_QUALITY = 68;

type FaceDb = Parameters<typeof loadFaceBox>[0];
type FetchFn = typeof fetch;

/** A candidate as Canari receives it: the photo and the member's face in it, as fractions of the image. */
export interface Candidate {
  asset_id: string;
  face: { x: number; y: number; w: number; h: number };
}

/** The member's face in a photo they may use, or null: the ONE visibility gate of this module. */
export function candidateFace(
  db: DatabaseInstance,
  faceDb: FaceDb,
  userId: string,
  assetId: string
): { face: FaceKey; box: FaceBox } | null {
  const face = profileFace(db, userId, assetId);
  if (!face) {
    log.debug('avatar candidate refused: not a visible match of the member');
    return null;
  }
  const box = loadFaceBox(faceDb, face);
  if (!box) {
    log.warn('avatar candidate refused: the face has no box in the store');
    return null;
  }
  return { face, box };
}

/**
 * The member's candidates, confirmed photos first, then by asset id, capped at
 * {@link MAX_CANDIDATES}. Empty when there is none (no matches, faces off, consent withdrawn).
 */
export function listCandidates(db: DatabaseInstance, faceDb: FaceDb, userId: string): Candidate[] {
  log.debug('avatar candidates asked');
  const rows = db
    .prepare(
      `SELECT asset_id, MAX(state = 'confirmed') AS confirmed FROM face_matches
        WHERE user_id = ? AND model = ? AND ${VISIBLE_MATCH_SQL}
        GROUP BY asset_id ORDER BY confirmed DESC, asset_id`
    )
    .all(userId, FACE_MODEL) as Array<{ asset_id: string }>;
  const out: Candidate[] = [];
  for (const row of rows) {
    if (out.length >= MAX_CANDIDATES) break;
    const held = candidateFace(db, faceDb, userId, row.asset_id);
    if (!held || !(held.box.imgW > 0) || !(held.box.imgH > 0)) continue;
    const { box } = held;
    out.push({
      asset_id: row.asset_id,
      face: {
        x: box.x1 / box.imgW,
        y: box.y1 / box.imgH,
        w: (box.x2 - box.x1) / box.imgW,
        h: (box.y2 - box.y1) / box.imgH,
      },
    });
  }
  log.debug('avatar candidates listed', { count: out.length });
  return out;
}

export type RectCheck =
  | { ok: true; region: { left: number; top: number; width: number; height: number } }
  | { ok: false };

/**
 * The pixel square for per-mille `x`, `y`, `s` on an image of `sw` x `sh` (left = x/1000 of the
 * width, top = y/1000 of the height, side = s/1000 of the SHORTER side), or `ok: false` when a
 * value is not an integer in 0..1000, the square leaves the image, or it does not contain the whole
 * face box (scaled from the detector's frame). Exported for tests.
 */
export function checkSquare(
  box: FaceBox,
  sw: number,
  sh: number,
  x: number,
  y: number,
  s: number
): RectCheck {
  const ints = [x, y, s].every((n) => Number.isInteger(n) && n >= 0 && n <= 1000);
  if (!ints || s === 0 || !(box.imgW > 0) || !(box.imgH > 0)) {
    return { ok: false };
  }
  const left = (x / 1000) * sw;
  const top = (y / 1000) * sh;
  const side = (s / 1000) * Math.min(sw, sh);
  // One pixel of slack: per-mille values cannot name every pixel.
  if (left + side > sw + 1 || top + side > sh + 1) {
    return { ok: false };
  }
  const fx1 = (box.x1 / box.imgW) * sw;
  const fx2 = (box.x2 / box.imgW) * sw;
  const fy1 = (box.y1 / box.imgH) * sh;
  const fy2 = (box.y2 / box.imgH) * sh;
  if (fx1 < left - 1 || fy1 < top - 1 || fx2 > left + side + 1 || fy2 > top + side + 1) {
    return { ok: false };
  }
  const l = Math.max(0, Math.round(left));
  const t = Math.max(0, Math.round(top));
  const w = Math.max(1, Math.min(Math.round(side), sw - l, sh - t));
  return { ok: true, region: { left: l, top: t, width: w, height: w } };
}

export type ImageResult =
  | { ok: true; buffer: Buffer; contentType: string }
  | { ok: false; reason: 'notfound' | 'invalid' | 'busy' | 'config' | 'error' };

/** One image of a candidate photo, bytes as Immich serves them; `notfound` unless the member may use it. */
export async function candidateImage(
  db: DatabaseInstance,
  faceDb: FaceDb,
  userId: string,
  assetId: string,
  size: 'thumbnail' | 'preview',
  fetchFn: FetchFn
): Promise<ImageResult> {
  if (!candidateFace(db, faceDb, userId, assetId)) {
    return { ok: false, reason: 'notfound' };
  }
  try {
    const source = await fetchImmichImage(assetId, size, fetchFn);
    if (!source.ok) return { ok: false, reason: source.reason };
    return {
      ok: true,
      buffer: Buffer.from(await source.res.arrayBuffer()),
      contentType: source.res.headers.get('content-type') ?? 'image/jpeg',
    };
  } catch (e) {
    log.error('avatar candidate image failed', (e as Error).message);
    return { ok: false, reason: 'error' };
  }
}

/**
 * The 320 px WebP square of a candidate photo, cut at per-mille `x`, `y`, `s` ({@link checkSquare}).
 * `notfound` when the photo is not a visible match of the member or Immich lost it; `invalid` when
 * the square is out of the image or leaves the member's face out. The Sharp slot is taken before
 * the download, like every image endpoint.
 */
export async function cropCandidate(
  db: DatabaseInstance,
  faceDb: FaceDb,
  userId: string,
  assetId: string,
  x: number,
  y: number,
  s: number,
  fetchFn: FetchFn
): Promise<ImageResult> {
  log.debug('avatar crop asked');
  const held = candidateFace(db, faceDb, userId, assetId);
  if (!held) return { ok: false, reason: 'notfound' };
  const release = await acquireSharp();
  if (!release) {
    log.warn('avatar crop refused: the Sharp pool is full');
    return { ok: false, reason: 'busy' };
  }
  try {
    const source = await fetchImmichImage(assetId, 'preview', fetchFn);
    if (!source.ok) return { ok: false, reason: source.reason };
    const image = sharp(Buffer.from(await source.res.arrayBuffer()));
    const meta = await image.metadata();
    const sw = meta.width ?? 0;
    const sh = meta.height ?? 0;
    if (!sw || !sh) {
      log.error('avatar crop: the preview has no dimensions');
      return { ok: false, reason: 'error' };
    }
    const check = checkSquare(held.box, sw, sh, x, y, s);
    if (!check.ok) {
      log.info('avatar crop refused: the square is outside the photo or leaves the face out');
      return { ok: false, reason: 'invalid' };
    }
    const buffer = await image
      .extract(check.region)
      .resize(OUTPUT_SIZE, OUTPUT_SIZE, { fit: 'cover' })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
    return { ok: true, buffer, contentType: 'image/webp' };
  } catch (e) {
    log.error('avatar crop failed', (e as Error).message);
    return { ok: false, reason: 'error' };
  } finally {
    release();
  }
}
