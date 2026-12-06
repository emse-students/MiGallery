import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { requireScope, type AuthResult } from '#lib/server/permissions.ts';
import { keyMayReadAvatar } from '#lib/server/key-album-scope.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('avatar-key');

/**
 * The gate of the two avatar routes (the avatar itself and the presence list that summarises it):
 * `read` for a session or a key, and a SCOPED key only when its scope is `avatars`. Every other
 * route keeps the default deny of `requireScope`, so an `avatars` key reaches these two and nothing
 * else (tests/api-key-avatars-scope.test.ts walks every route to prove it).
 */
export async function requireAvatarRead(event: RequestEvent): Promise<AuthResult> {
  const auth = await requireScope(event, 'read', { allowScopedKey: true });
  if (auth.apiKey && !keyMayReadAvatar(auth.apiKey)) {
    log.warn('avatar read refused: the key is scoped to something else', {
      key: auth.apiKey.id,
      scope: auth.apiKey.albumScope,
      path: event.url.pathname,
    });
    throw error(403, 'This key does not read avatars');
  }
  return auth;
}
