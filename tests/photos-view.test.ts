import { describe, it, expect } from 'vitest';
import { photosView } from '#lib/photos-view.ts';

/**
 * R5 of docs/wiki/responsive-readings.md: the server render showed "0 photos, this album is empty"
 * because nothing distinguished "no load yet" from "loaded, nothing there".
 */
const base = { loading: false, hasLoaded: false, error: null, count: 0 };

describe('photosView', () => {
  it('is loading, not empty, before any load has run (the server render)', () => {
    expect(photosView(base)).toBe('loading');
  });

  it('is loading while the first load runs', () => {
    expect(photosView({ ...base, loading: true })).toBe('loading');
  });

  it('is empty only once a load has settled with no photo', () => {
    expect(photosView({ ...base, hasLoaded: true })).toBe('empty');
  });

  it('is an error, never "empty", after a failed load', () => {
    expect(photosView({ ...base, hasLoaded: true, error: 'down' })).toBe('error');
  });

  it('keeps showing the photos while a reload runs', () => {
    expect(photosView({ ...base, loading: true, hasLoaded: true, count: 3 })).toBe('grid');
  });

  it('shows photos streamed in before the first load settles', () => {
    expect(photosView({ ...base, loading: true, count: 1 })).toBe('grid');
  });
});
