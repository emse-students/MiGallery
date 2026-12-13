/**
 * The share link of an unlisted album, as the pages carry it to the media they ask for.
 *
 * A link is the album page with `?k=<token>`. Everything the page then loads - thumbnails, the
 * preview, the video, the album's photo stream, a download - presents the same credential, because
 * a bare photo id opens nothing through an unlisted album (docs/wiki/albums-and-permissions.md,
 * "Share links"). PURE, so `tests/share-link.test.ts` pins it.
 */

/** What a page knows of the link it was opened with. */
export interface ShareLink {
  /** The album the media belong to. */
  albumId?: string | null;
  /** The `k` of the link; absent for a viewer who opened the album by an account, or an old id link. */
  shareToken?: string | null;
}

function join(url: string, parts: string[]): string {
  if (parts.length === 0) {
    return url;
  }
  return `${url}${url.includes('?') ? '&' : '?'}${parts.join('&')}`;
}

/**
 * Adds the token to a URL of the album's own routes (`/api/albums/<id>/...`), which already name the
 * album in their path.
 */
export function withShareToken(url: string, shareToken?: string | null): string {
  return join(url, shareToken ? [`k=${encodeURIComponent(shareToken)}`] : []);
}

/**
 * Adds the link to a URL of the generic photo proxy (`/api/immich/assets/<id>/...`), which names no
 * album: the link must name it (`album`) and carry the token (`k`). Without an album, nothing is added.
 */
export function withShareLink(url: string, link: ShareLink): string {
  if (!link.albumId) {
    return url;
  }
  const parts = [`album=${encodeURIComponent(link.albumId)}`];
  if (link.shareToken) {
    parts.push(`k=${encodeURIComponent(link.shareToken)}`);
  }
  return join(url, parts);
}

/** The address a person is handed to share an album: the album page carrying the link's token. */
export function shareLinkUrl(origin: string, albumId: string, token: string): string {
  return `${origin}/albums/${encodeURIComponent(albumId)}?k=${encodeURIComponent(token)}`;
}
