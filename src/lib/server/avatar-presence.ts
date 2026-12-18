import { createHash } from 'node:crypto';
import { getDatabase } from '#lib/db/database.ts';
import { getFaceDatabase } from '#lib/db/face-database.ts';
import { FACE_MODEL } from '#lib/face-embedding.ts';
import { VISIBLE_MATCH_SQL } from '#lib/server/face-photos.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('avatar-presence');

/**
 * The most ids one `GET /api/users/avatar-presence` may carry. Mirrors Canari's own profile batch
 * (`MAX_PROFILE_BATCH`), whose callers this answers: a longer list is refused, never truncated, so
 * a caller can never read a short answer as "the rest have no photo".
 */
export const MAX_AVATAR_PRESENCE_IDS = 100;

/** A `?ids=` value that is not a list this route will answer, said as the reason. */
export class AvatarPresenceRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AvatarPresenceRequestError';
  }
}

/**
 * The distinct, non-empty ids of a comma-separated `?ids=` value.
 *
 * @throws AvatarPresenceRequestError when nothing is named or more than
 *   {@link MAX_AVATAR_PRESENCE_IDS} distinct ids are.
 */
export function parseAvatarPresenceIds(raw: string | null): string[] {
  const ids = [
    ...new Set(
      (raw ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    ),
  ];
  if (ids.length === 0) throw new AvatarPresenceRequestError('ids is required');
  if (ids.length > MAX_AVATAR_PRESENCE_IDS) {
    throw new AvatarPresenceRequestError(
      `too many ids (${ids.length} > ${MAX_AVATAR_PRESENCE_IDS}) - split the request`
    );
  }
  return ids;
}

/**
 * Which of `ids` have a photo - the same fact `GET /api/users/<id>/avatar` answers with a 404 when
 * it is false (no row, no profile photo chosen, or a photo that is no longer one of the member's
 * own - lot A6: a face of theirs there, shown without a question), stated for a whole list in one
 * query.
 *
 * WHY IT EXISTS (Canari, Mi 9T, 2026-10-13): a client opening a salon asked the avatar of every
 * member and learned which ones have no photo by being refused - 37 404s in one walk, each a console
 * error line, for a fact this table already holds. Asking first costs one request for the list.
 *
 * What it does not promise: a photo Immich no longer serves still 404s on the avatar route. That is
 * rare, and the caller then learns it as before.
 */
export function usersWithPhoto(ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = getDatabase()
    .prepare(
      `SELECT id_user FROM users u WHERE id_user IN (${placeholders})
         AND photos_asset_id IS NOT NULL AND photos_asset_id != ''
         AND EXISTS (SELECT 1 FROM face_matches f WHERE f.user_id = u.id_user
           AND f.asset_id = u.photos_asset_id AND f.model = ? AND ${VISIBLE_MATCH_SQL})`
    )
    .all(...ids, FACE_MODEL) as { id_user: string }[];
  log.debug('avatar presence read', { asked: ids.length, withPhoto: rows.length });
  return rows.map((row) => row.id_user);
}

/** What the avatar route cuts: the stored box of one face, in pixels of the image the model saw. */
export interface AvatarCropBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  imgW: number;
  imgH: number;
}

/**
 * THE IDENTITY OF A CROP, and the one string both the avatar route's `ETag` and the presence
 * version are made of: the asset, the face on it and its stored box. The avatar is a crop around that
 * face, so a photo kept but a face re-detected (a new box, another face index) is a DIFFERENT image
 * and must be a different version - keying on the asset alone would pin the old crop immutably.
 */
export function avatarCropKey(assetId: string, faceIndex: number, box: AvatarCropBox): string {
  return `${assetId}:${String(faceIndex)}:${[box.x1, box.y1, box.x2, box.y2, box.imgW, box.imgH].map(String).join(',')}`;
}

/**
 * The version of a crop as a URL part: the first 16 hex of a SHA-256 over {@link avatarCropKey}.
 * HASHED so the answer states nothing a caller could reach Immich with, and equal keys give equal
 * versions, so a consumer holding the route's ETag (`"<cropKey>"`) derives the SAME version
 * ({@link avatarVersionOfEtag}) and can check a served body against the version it was asked for.
 */
export function avatarVersionOfKey(cropKey: string): string {
  return createHash('sha256').update(cropKey).digest('hex').slice(0, 16);
}

/**
 * {@link avatarVersionOfKey} from the avatar route's `ETag` value: the weak marker and the quotes
 * a proxy may add or keep are removed first, so the two spellings of one validator agree.
 */
export function avatarVersionOfEtag(etag: string): string {
  return avatarVersionOfKey(etag.replace(/^W\//, '').replace(/^"|"$/g, ''));
}

/** The answer of {@link avatarPresenceOf}: who has a photo, and the version of each crop it can state. */
export interface AvatarPresence {
  withPhoto: string[];
  /** Only members of `withPhoto` whose stored box was read; the others are simply not versioned. */
  versions: Map<string, string>;
}

/**
 * `withPhoto` AND `versions` FROM ONE READING of the members, so the two can never disagree: the
 * same rows decide who has a photo and which face of it is cut (the lowest visible face index, as
 * `profileFace` does), and the box of that face is then read from the face store in one more query.
 * A member whose box cannot be read stays in `withPhoto` (what the list always said) with no version:
 * their address revalidates, never pins. A face store that cannot be read at all is logged and leaves
 * every version out - the list is still answered.
 */
export function avatarPresenceOf(ids: readonly string[]): AvatarPresence {
  const out: AvatarPresence = { withPhoto: [], versions: new Map() };
  if (ids.length === 0) return out;
  const placeholders = ids.map(() => '?').join(',');
  const rows = getDatabase()
    .prepare(
      `SELECT id_user, photos_asset_id, face_index FROM (
         SELECT u.id_user AS id_user, u.photos_asset_id AS photos_asset_id,
                (SELECT MIN(f.face_index) FROM face_matches f WHERE f.user_id = u.id_user
                   AND f.asset_id = u.photos_asset_id AND f.model = ? AND ${VISIBLE_MATCH_SQL}) AS face_index
           FROM users u WHERE u.id_user IN (${placeholders})
            AND u.photos_asset_id IS NOT NULL AND u.photos_asset_id != ''
       ) WHERE face_index IS NOT NULL`
    )
    .all(FACE_MODEL, ...ids) as { id_user: string; photos_asset_id: string; face_index: number }[];
  out.withPhoto = rows.map((row) => row.id_user);
  if (rows.length > 0) {
    try {
      const boxes = readBoxes(rows.map((r) => r.photos_asset_id));
      for (const row of rows) {
        const box = boxes.get(`${row.photos_asset_id}:${String(row.face_index)}`);
        if (box) {
          out.versions.set(
            row.id_user,
            avatarVersionOfKey(avatarCropKey(row.photos_asset_id, row.face_index, box))
          );
        }
      }
    } catch (e) {
      log.warn('avatar presence: the face store could not be read - no version stated', {
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  log.debug('avatar presence read', {
    asked: ids.length,
    withPhoto: out.withPhoto.length,
    versioned: out.versions.size,
  });
  return out;
}

/** The stored boxes of the given assets' faces, by `<assetId>:<faceIndex>`. */
function readBoxes(assetIds: readonly string[]): Map<string, AvatarCropBox> {
  const distinct = [...new Set(assetIds)];
  const marks = distinct.map(() => '?').join(',');
  const found = getFaceDatabase()
    .prepare(
      `SELECT asset_id, face_index, x1, y1, x2, y2, img_w, img_h FROM face_embeddings
        WHERE model = ? AND asset_id IN (${marks})`
    )
    .all(FACE_MODEL, ...distinct) as Array<{
    asset_id: string;
    face_index: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    img_w: number;
    img_h: number;
  }>;
  return new Map(
    found.map((r) => [
      `${r.asset_id}:${String(r.face_index)}`,
      { x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2, imgW: r.img_w, imgH: r.img_h },
    ])
  );
}
