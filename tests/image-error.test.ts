import { describe, it, expect, vi } from 'vitest';
import { isAlreadyBroken, onImageError } from '#lib/image-error.ts';

/**
 * An `onerror={...}` attribute on a server-rendered image is written inline by Svelte and reported
 * by the content security policy; the attachment replaces it, and must still see an error that
 * happened before hydration.
 */
describe('isAlreadyBroken', () => {
  it('is true for a load that finished without a picture', () => {
    expect(isAlreadyBroken({ complete: true, naturalWidth: 0, currentSrc: '/a.jpg' })).toBe(true);
  });

  it('is false for a loaded picture', () => {
    expect(isAlreadyBroken({ complete: true, naturalWidth: 96, currentSrc: '/a.jpg' })).toBe(false);
  });

  it('is false while the image still loads', () => {
    expect(isAlreadyBroken({ complete: false, naturalWidth: 0, currentSrc: '/a.jpg' })).toBe(false);
  });

  it('is false for an image with no source', () => {
    expect(isAlreadyBroken({ complete: true, naturalWidth: 0, currentSrc: '' })).toBe(false);
  });
});

/** A stand-in image: the listeners it holds, and a way to fire its error event. */
function fakeImage(state: { complete: boolean; naturalWidth: number; currentSrc: string }) {
  const listeners = new Set<() => void>();
  return {
    ...state,
    src: state.currentSrc,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    fireError: () => listeners.forEach((fn) => fn()),
    listeners,
  };
}

describe('onImageError', () => {
  it('calls the handler at once for an image that broke before hydration', () => {
    const handler = vi.fn();
    const img = fakeImage({ complete: true, naturalWidth: 0, currentSrc: '/a.jpg' });
    onImageError(handler)(img as unknown as HTMLImageElement);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('calls the handler on a later error, and not after it is detached', () => {
    const handler = vi.fn();
    const img = fakeImage({ complete: false, naturalWidth: 0, currentSrc: '/a.jpg' });
    const detach = onImageError(handler)(img as unknown as HTMLImageElement);
    expect(handler).not.toHaveBeenCalled();
    img.fireError();
    expect(handler).toHaveBeenCalledTimes(1);
    if (typeof detach === 'function') detach();
    img.fireError();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
