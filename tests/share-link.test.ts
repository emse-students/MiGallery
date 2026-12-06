/** The share link as the pages carry it to the media they ask for (`#lib/share-link.ts`). */
import { describe, it, expect } from 'vitest';
import { shareLinkUrl, withShareLink, withShareToken } from '#lib/share-link.ts';

describe('withShareToken', () => {
  it('adds the token to an album route, after any query it already has', () => {
    expect(withShareToken('/api/albums/a/assets-stream', 'tok')).toBe(
      '/api/albums/a/assets-stream?k=tok'
    );
    expect(withShareToken('/api/albums/a/asset-thumbnail/b/thumbnail?size=preview', 'tok')).toBe(
      '/api/albums/a/asset-thumbnail/b/thumbnail?size=preview&k=tok'
    );
  });

  it('adds nothing without a token, and encodes one that needs it', () => {
    expect(withShareToken('/x?a=1', null)).toBe('/x?a=1');
    expect(withShareToken('/x', undefined)).toBe('/x');
    expect(withShareToken('/x', 'a b&c')).toBe('/x?k=a%20b%26c');
  });
});

describe('withShareLink', () => {
  it('names the album and carries the token on a generic photo URL', () => {
    expect(
      withShareLink('/api/immich/assets/p/thumbnail?size=preview', {
        albumId: 'a',
        shareToken: 't',
      })
    ).toBe('/api/immich/assets/p/thumbnail?size=preview&album=a&k=t');
  });

  it('names the album alone for a viewer who has no token (an account, an old id link)', () => {
    expect(withShareLink('/api/immich/assets/p/original', { albumId: 'a' })).toBe(
      '/api/immich/assets/p/original?album=a'
    );
  });

  it('adds nothing outside an album: a token with no album opens nothing', () => {
    expect(withShareLink('/api/immich/assets/p/original', { shareToken: 't' })).toBe(
      '/api/immich/assets/p/original'
    );
    expect(withShareLink('/api/immich/assets/p/original', {})).toBe(
      '/api/immich/assets/p/original'
    );
  });
});

describe('shareLinkUrl', () => {
  it('is the album page with the token', () => {
    expect(shareLinkUrl('https://gallery.test', 'alb', 'tok')).toBe(
      'https://gallery.test/albums/alb?k=tok'
    );
  });
});
