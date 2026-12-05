import { describe, it, expect } from 'vitest';
import { decodeFlow, encodeFlow, flowCookieName, FLOW_COOKIE_PREFIX } from '#lib/auth-flow.ts';

/** R8 of docs/wiki/responsive-readings.md: one cookie per sign-in flow, named by its state. */
describe('flowCookieName', () => {
  it('names the cookie after a state of the shape the login writes', () => {
    const state = 'A'.repeat(43);
    expect(flowCookieName(state)).toBe(`${FLOW_COOKIE_PREFIX}${state}`);
  });

  it('refuses a missing, short or foreign value: browser input never names a cookie freely', () => {
    expect(flowCookieName(null)).toBeNull();
    expect(flowCookieName('')).toBeNull();
    expect(flowCookieName('short')).toBeNull();
    expect(flowCookieName('a'.repeat(30) + '; Path=/')).toBeNull();
    expect(flowCookieName('a'.repeat(30) + '=x')).toBeNull();
  });
});

describe('encodeFlow / decodeFlow', () => {
  it('round-trips a flow', () => {
    const flow = { nonce: 'n0nce', returnTo: '/albums/1' };
    expect(decodeFlow(encodeFlow(flow))).toEqual(flow);
  });

  it('keeps "no destination" as null', () => {
    expect(decodeFlow(encodeFlow({ nonce: 'n', returnTo: null }))).toEqual({
      nonce: 'n',
      returnTo: null,
    });
  });

  it('drops a destination that leaves the site, the cookie being browser input', () => {
    const forged = Buffer.from(JSON.stringify({ nonce: 'n', returnTo: '//evil.com' })).toString(
      'base64url'
    );
    expect(decodeFlow(forged)).toEqual({ nonce: 'n', returnTo: null });
  });

  it('refuses a value that is not a flow', () => {
    expect(decodeFlow(undefined)).toBeNull();
    expect(decodeFlow('not-base64-json')).toBeNull();
    expect(decodeFlow(Buffer.from('{"returnTo":"/a"}').toString('base64url'))).toBeNull();
  });
});
