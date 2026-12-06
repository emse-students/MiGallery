/**
 * The purposes the guided key creation offers. The admin picks what the key is FOR; the scopes and
 * the reach follow, so nobody types `read,write` or learns what an album scope is.
 */
export interface KeyPreset {
  id: 'avatars' | 'preview' | 'open' | 'list' | 'everything' | 'admin';
  scopes: string[];
  albumScope: 'open' | 'list' | 'preview' | 'avatars' | null;
  /** The reach names albums, so the form asks for them. */
  needsAlbums: boolean;
  /** A broad key: the form shows a warning before it is made. */
  risky: boolean;
}

export const KEY_PRESETS: readonly KeyPreset[] = [
  { id: 'avatars', scopes: ['read'], albumScope: 'avatars', needsAlbums: false, risky: false },
  { id: 'preview', scopes: ['read'], albumScope: 'preview', needsAlbums: false, risky: false },
  { id: 'open', scopes: ['read'], albumScope: 'open', needsAlbums: false, risky: false },
  { id: 'list', scopes: ['read'], albumScope: 'list', needsAlbums: true, risky: false },
  { id: 'everything', scopes: ['read'], albumScope: null, needsAlbums: false, risky: true },
  { id: 'admin', scopes: ['admin'], albumScope: null, needsAlbums: false, risky: true },
];

/** The expiries offered at creation, in days; `null` is "jamais" (never offered for an admin key). */
export function expiryChoices(preset: KeyPreset): Array<number | null> {
  return preset.id === 'admin' ? [7, 30] : [30, 90, 365, null];
}

/** The expiry a preset starts on: 30 days for an admin key, a year for the others. */
export function defaultExpiryDays(preset: KeyPreset): number {
  return preset.id === 'admin' ? 30 : 365;
}
