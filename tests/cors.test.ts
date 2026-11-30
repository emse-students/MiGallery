/** Which CORS headers an answer carries for a given Origin (src/lib/server/cors.ts). */
import { describe, it, expect } from 'vitest';
import { corsHeadersFor } from '#lib/server/cors.ts';

describe('corsHeadersFor', () => {
  it('echoes an allowed origin with credentials', () => {
    const h = corsHeadersFor('https://gallery.mitv.fr', true);
    expect(h['Access-Control-Allow-Origin']).toBe('https://gallery.mitv.fr');
    expect(h['Access-Control-Allow-Credentials']).toBe('true');
    expect(h.Vary).toBe('Origin');
  });

  it('gives a request without an Origin the wildcard', () => {
    expect(corsHeadersFor(null, false)['Access-Control-Allow-Origin']).toBe('*');
  });

  it('grants nothing to an origin off the list, the literal "null" included', () => {
    for (const origin of ['https://evil.example', 'null']) {
      const h = corsHeadersFor(origin, false);
      expect(Object.keys(h).filter((k) => k.startsWith('Access-Control'))).toEqual([]);
      expect(h.Vary).toBe('Origin');
    }
  });
});
