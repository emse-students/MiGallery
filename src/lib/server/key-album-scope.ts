import type { ApiKeyGrant } from '#lib/db/api-keys.ts';
import { effectiveVisibility } from '#lib/albums.ts';

/** Why a key may, or may not, read an album. */
export interface KeyAlbumAnswer {
  allowed: boolean;
  rule:
    | 'key_unscoped'
    | 'key_open'
    | 'key_list'
    | 'key_preview_only'
    | 'key_avatars_only'
    | 'key_denied';
}

/**
 * May the key `grant` read the content of `album`?
 *
 * - no album scope: yes, any album (the reach of every key made before scopes);
 * - `open`: only an `authenticated` album;
 * - `list`: only the albums the key names;
 * - `preview`: never - such a key reads the preview card route and nothing else (that route asks
 *   for it explicitly, {@link keyMayReadPreview});
 * - `avatars`: never - such a key reads the avatar route and nothing else ({@link keyMayReadAvatar}).
 *
 * An unlisted album is not read by a bare key either way unless the key is unscoped: a scoped key
 * holds no share link, and the link is what opens an unlisted album.
 */
export function keyMayReadAlbum(
  grant: ApiKeyGrant,
  album: { id: string; visibility?: string | null }
): KeyAlbumAnswer {
  switch (grant.albumScope) {
    case null:
      return { allowed: true, rule: 'key_unscoped' };
    case 'open':
      return effectiveVisibility(album.visibility) === 'authenticated'
        ? { allowed: true, rule: 'key_open' }
        : { allowed: false, rule: 'key_denied' };
    case 'list':
      return grant.albumIds.includes(album.id)
        ? { allowed: true, rule: 'key_list' }
        : { allowed: false, rule: 'key_denied' };
    case 'preview':
      return { allowed: false, rule: 'key_preview_only' };
    case 'avatars':
      return { allowed: false, rule: 'key_avatars_only' };
    default:
      // An unknown scope never reaches here (resolveApiKey refuses it), and if it did: deny.
      return { allowed: false, rule: 'key_denied' };
  }
}

/** May the key read the preview card (name, date, place, visibility) of any album? */
export function keyMayReadPreview(grant: ApiKeyGrant): boolean {
  return grant.albumScope === null || grant.albumScope === 'preview';
}

/** May the key read a member's avatar (`GET /api/users/[id]/avatar`)? Unscoped, or `avatars`. */
export function keyMayReadAvatar(grant: ApiKeyGrant): boolean {
  return grant.albumScope === null || grant.albumScope === 'avatars';
}
