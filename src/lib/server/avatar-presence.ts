import { createHash } from 'node:crypto';
import { getDatabase } from '#lib/db/database.ts';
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

/**
 * The version of a photo as a URL part: the first 16 hex of a SHA-256 over the asset id, which is
 * what the avatar route keys its `ETag` on (`"<assetId>"`). HASHED so the answer never hands out the
 * asset id itself (the id reaches Immich; the hash reaches nothing and is not enumerable from it), and
 * equal ids give equal versions, so a consumer holding the route's ETag derives the SAME version
 * ({@link avatarVersionOfEtag}) and can check a served body against the version it was asked for.
 */
export function avatarVersionOfAsset(assetId: string): string {
  return createHash('sha256').update(assetId).digest('hex').slice(0, 16);
}

/**
 * {@link avatarVersionOfAsset} from the avatar route's `ETag` value: the weak marker and the quotes
 * a proxy may add or keep are removed first, so the two spellings of one validator agree.
 */
export function avatarVersionOfEtag(etag: string): string {
  return avatarVersionOfAsset(etag.replace(/^W\//, '').replace(/^"|"$/g, ''));
}

/**
 * The ids of `ids` that have a photo, each with its {@link avatarVersionOfAsset}: the same members
 * {@link usersWithPhoto} lists, read in the same query, so the two answers can never disagree.
 * The version changes exactly when the member's chosen photo does, and a member who loses their
 * photo leaves the map - nothing here outlives a withdrawal.
 */
export function usersWithPhotoVersions(ids: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const placeholders = ids.map(() => '?').join(',');
  const rows = getDatabase()
    .prepare(
      `SELECT id_user, photos_asset_id FROM users u WHERE id_user IN (${placeholders})
         AND photos_asset_id IS NOT NULL AND photos_asset_id != ''
         AND EXISTS (SELECT 1 FROM face_matches f WHERE f.user_id = u.id_user
           AND f.asset_id = u.photos_asset_id AND f.model = ? AND ${VISIBLE_MATCH_SQL})`
    )
    .all(...ids, FACE_MODEL) as { id_user: string; photos_asset_id: string }[];
  for (const row of rows) out.set(row.id_user, avatarVersionOfAsset(row.photos_asset_id));
  log.debug('avatar presence versions read', { asked: ids.length, withPhoto: out.size });
  return out;
}
