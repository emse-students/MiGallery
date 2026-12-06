import type { ApiKeyGrant } from '#lib/db/api-keys.ts';
import { effectiveVisibility } from '#lib/albums.ts';

/** Why a key may, or may not, read an album. */
export interface KeyAlbumAnswer {
  allowed: boolean;
  rule: 'key_unscoped' | 'key_open' | 'key_list' | 'key_preview_only' | 'key_denied';
}

/**
 * May the key `grant` read the content of `album`?
 *
 * - no album scope: yes, any album (the reach of every key made before scopes);
 * - `open`: only an `authenticated` album;
 * - `list`: only the albums the key names;
 * - `preview`: never - such a key reads the preview card route and nothing else (that route asks
 *   for it explicitly, {@link keyMayReadPreview}).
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
    default:
      return { allowed: false, rule: 'key_preview_only' };
  }
}

/** May the key read the preview card (name, date, place, visibility) of any album? */
export function keyMayReadPreview(grant: ApiKeyGrant): boolean {
  return grant.albumScope === null || grant.albumScope === 'preview';
}
