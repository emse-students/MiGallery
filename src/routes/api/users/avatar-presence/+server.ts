import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireAvatarRead } from '#lib/server/avatar-key.ts';
import {
  AvatarPresenceRequestError,
  parseAvatarPresenceIds,
  avatarPresenceOf,
} from '#lib/server/avatar-presence.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('users-avatar-presence');

/**
 * GET /api/users/avatar-presence?ids=<a>,<b>,<c>
 * Which of the named users have a profile photo, in one request: `{ withPhoto: [...] }`. Every id
 * not listed has none - `/api/users/<id>/avatar` would answer it 404. `versions` (added 2026-12-17,
 * beside `withPhoto`, which older callers keep reading) maps each listed id to a hash of the crop it is on
 * (asset, face and stored box), which changes exactly when the image does (`avatarCropKey`).
 * Requires: authentication (session cookie, auth provider, or API key with 'read' scope), like the
 * avatar route it summarises; a scoped key only when its scope is `avatars` (Canari's core-service
 * asks this route with the same key as the avatars).
 */
export const GET: RequestHandler = async (event) => {
  await requireAvatarRead(event);
  let ids: string[];
  try {
    ids = parseAvatarPresenceIds(event.url.searchParams.get('ids'));
  } catch (e) {
    if (e instanceof AvatarPresenceRequestError) return json({ error: e.message }, { status: 400 });
    throw e;
  }
  // ONE READING for both fields (`avatarPresenceOf`): the list and the versions cannot disagree.
  const { withPhoto, versions } = avatarPresenceOf(ids);
  log.debug('avatar presence', { asked: ids.length, withPhoto: withPhoto.length });
  return json({ withPhoto, versions: Object.fromEntries(versions) });
};
