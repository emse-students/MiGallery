/**
 * "What an album holds" is cached for a minute in two places (`album-asset-access.ts`: the photos of
 * an album; `asset-access.ts`: the albums of a photo), because a grid asks hundreds of times. When
 * MiGallery ITSELF adds photos to an album or removes them, the answer changed at that moment, so the
 * caches are told: a photo removed from an album stops being served through it on the next request,
 * not up to a minute later. A change made in Immich directly still waits for the window.
 */
type Listener = (albumId: string, assetIds: readonly string[]) => void;

const listeners: Listener[] = [];

/** Registers a cache to be told of every album membership change made through MiGallery. */
export function onAlbumMembershipChanged(listener: Listener): void {
  listeners.push(listener);
}

/** Tells every registered cache that `assetIds` were added to or removed from `albumId`. */
export function albumMembershipChanged(albumId: string, assetIds: readonly string[]): void {
  for (const listener of listeners) {
    listener(albumId, assetIds);
  }
}
