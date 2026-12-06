import { createShareToken, revokeShareTokens } from '#lib/db/share-tokens.ts';
import { effectiveVisibility } from '#lib/albums.ts';
import type { AuthResult } from '#lib/server/permissions.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('album-links');

/** The values `albums.visibility` may hold. */
export const VISIBILITIES = ['private', 'authenticated', 'unlisted'] as const;

/** True for a visibility value this gallery defines. */
export function isVisibility(value: unknown): value is (typeof VISIBILITIES)[number] {
  return typeof value === 'string' && (VISIBILITIES as readonly string[]).includes(value);
}

/** Who a share-link change is attributed to: the staff member, or the key that did it. */
export function actorOf(auth: AuthResult): string | null {
  if (auth.user) {
    return auth.user.id_user;
  }
  return auth.apiKey ? `key:${auth.apiKey.id}` : null;
}

/**
 * Keeps an album's links in step with its visibility, after the visibility was written.
 *
 * - an album that BECOMES `unlisted` gets its first share token at once (it is born with a link
 *   that can expire and be rotated, never with the bare-id link);
 * - an album that STOPS being `unlisted` loses every link, so a later return to `unlisted` starts
 *   clean, never reviving a link somebody still holds.
 */
export function syncLinksToVisibility(input: {
  albumId: string;
  before: string | null | undefined;
  after: string | null | undefined;
  actor: string | null;
}): void {
  const was = effectiveVisibility(input.before) === 'unlisted';
  const is = effectiveVisibility(input.after) === 'unlisted';
  log.debug('links synced to visibility', { albumId: input.albumId, was, is });
  if (!was && is) {
    createShareToken({ albumId: input.albumId, createdBy: input.actor });
  } else if (was && !is) {
    const revoked = revokeShareTokens(input.albumId);
    log.info('album left unlisted: links closed', { albumId: input.albumId, revoked });
  }
}
