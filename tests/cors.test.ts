/** Which CORS headers an answer carries for a given Origin (src/lib/server/cors.ts). */
import { describe, it, expect } from 'vitest';
import { appendVary, corsHeadersFor } from '#lib/server/cors.ts';

describe('corsHeadersFor', () => {
  it('echoes an allowed origin with credentials', () => {
    const h = corsHeadersFor('https://gallery.mitv.fr', true);
    expect(h['Access-Control-Allow-Origin']).toBe('https://gallery.mitv.fr');
    expect(h['Access-Control-Allow-Credentials']).toBe('true');
  });

  it('gives a request without an Origin the wildcard', () => {
    expect(corsHeadersFor(null, false)['Access-Control-Allow-Origin']).toBe('*');
  });

  it('grants nothing to an origin off the list, the literal "null" included', () => {
    for (const origin of ['https://evil.example', 'null']) {
      const h = corsHeadersFor(origin, false);
      expect(Object.keys(h).filter((k) => k.startsWith('Access-Control'))).toEqual([]);
    }
  });
});

describe('appendVary', () => {
  it('adds the field to what a route already set, never replacing it', () => {
    const h = new Headers({ Vary: 'Accept-Encoding' });
    appendVary(h, 'Origin');
    expect(h.get('Vary')).toBe('Accept-Encoding, Origin');
  });
  it('sets it when absent, and does not repeat a listed field or touch *', () => {
    const h = new Headers();
    appendVary(h, 'Origin');
    appendVary(h, 'origin');
    expect(h.get('Vary')).toBe('Origin');
    const star = new Headers({ Vary: '*' });
    appendVary(star, 'Origin');
    expect(star.get('Vary')).toBe('*');
  });
});
