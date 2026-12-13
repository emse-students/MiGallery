/**
 * A signed cover URL: how a trusted service (Canari's link cards) shows the cover of a PRIVATE album
 * to its own users, who hold no session here. `GET /api/albums/[id]/preview` (key-gated) returns a
 * `coverUrl` carrying `?sig=`; `cover` and `og-cover` accept the signature in place of a session.
 *
 * `sig = base64url(HMAC-SHA256(AVATAR_SIGNING_KEY, "cover\n" + albumId))`: it opens that album's
 * cover and nothing else. It never expires (a card stored in a conversation must keep its image);
 * rotating the key invalidates every URL at once. Pure, so tests/cover-access.test.ts pins it.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** The signature of `albumId`'s cover under `key`. */
export function computeCoverSignature(key: string, albumId: string): string {
  return createHmac('sha256', key).update(`cover\n${albumId}`, 'utf8').digest('base64url');
}

/** True when `sig` signs `albumId`'s cover; false for an empty key (no key, no signed URL). */
export function isCoverSignatureValid(key: string, albumId: string, sig: string): boolean {
  if (!key || !sig) {
    return false;
  }
  const expected = Buffer.from(computeCoverSignature(key, albumId), 'utf8');
  const given = Buffer.from(sig, 'utf8');
  return expected.length === given.length && timingSafeEqual(expected, given);
}
