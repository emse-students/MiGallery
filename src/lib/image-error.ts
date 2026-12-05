import type { Attachment } from 'svelte/attachments';

/**
 * The ONE way an `<img>` reacts to a failed load: `{@attach onImageError(handler)}`, never an
 * `onerror={...}` attribute.
 *
 * Why: on an element the server renders, Svelte writes an `onerror` handler as an INLINE attribute
 * (`onerror="this.__e=event"`) so it can replay an error that happens before hydration. That is a
 * `script-src-attr` violation, reported by the content security policy on every full page load
 * (the header avatar did it on every page), and it would be blocked once the policy is enforced.
 * An attachment runs only in the browser, so nothing inline is written; an error that already
 * happened before it ran is caught by {@link isAlreadyBroken} instead of replayed.
 */
export function onImageError(
  handler: (img: HTMLImageElement) => void
): Attachment<HTMLImageElement> {
  return (img) => {
    const fail = () => {
      console.debug('[image] failed to load', img.currentSrc || img.src);
      handler(img);
    };
    if (isAlreadyBroken(img)) fail();
    img.addEventListener('error', fail);
    return () => img.removeEventListener('error', fail);
  };
}

/**
 * Whether an image finished loading WITHOUT a picture: the browser marks a failed load complete
 * with no natural size. An image with no source yet, or still loading, is not broken.
 */
export function isAlreadyBroken(
  img: Pick<HTMLImageElement, 'complete' | 'naturalWidth' | 'currentSrc'>
): boolean {
  return img.complete && img.naturalWidth === 0 && img.currentSrc !== '';
}
