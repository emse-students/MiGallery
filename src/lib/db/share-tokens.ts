import crypto from 'crypto';
import { getDatabase } from '#lib/db/database.ts';
import { inTransaction } from '#lib/db/transaction.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('share-tokens');

/** How long a new share link lives unless the editor picks otherwise: it does not expire. */
export const SHARE_TOKEN_NO_EXPIRY = null;

/**
 * A share token as stored: only its SHA-256, so a copy of the database holds no usable link. The
 * link itself is shown once, when it is made ({@link createShareToken} returns it).
 */
export interface ShareTokenRow {
  id: number;
  album_id: string;
  created_by: string | null;
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
}

/** The stored form of a token. */
export function hashShareToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** 32 random bytes in URL-safe base64: a link secret nobody guesses. */
export function generateShareToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** The tokens a request may carry: the shape {@link generateShareToken} makes, nothing else. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/**
 * Whether `token` is a live share token of `albumId` at `now`: it exists for THIS album, is not
 * revoked and has not expired. A token of another album is not one of this album's.
 */
export function isShareTokenValid(
  albumId: string,
  token: string | null | undefined,
  now: number = Date.now()
): boolean {
  if (!token || !TOKEN_SHAPE.test(token)) {
    return false;
  }
  const row = getDatabase()
    .prepare(
      'SELECT expires_at, revoked_at FROM album_share_tokens WHERE album_id = ? AND token_hash = ? LIMIT 1'
    )
    .get(albumId, hashShareToken(token)) as
    | { expires_at: number | null; revoked_at: number | null }
    | undefined;
  if (!row) {
    return false;
  }
  if (row.revoked_at !== null) {
    log.debug('share token refused: revoked', { albumId });
    return false;
  }
  if (row.expires_at !== null && row.expires_at <= now) {
    log.debug('share token refused: expired', { albumId });
    return false;
  }
  return true;
}

/** The live (not revoked, not expired) tokens of an album, newest first. */
export function listLiveShareTokens(albumId: string, now: number = Date.now()): ShareTokenRow[] {
  log.debug('listing share tokens', { albumId });
  return getDatabase()
    .prepare(
      `SELECT id, album_id, created_by, created_at, expires_at, revoked_at
         FROM album_share_tokens
        WHERE album_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
        ORDER BY created_at DESC, id DESC`
    )
    .all(albumId, now) as ShareTokenRow[];
}

/**
 * Mints a share token for `albumId`. With `rotate`, every live token of the album is revoked in the
 * same transaction, and the album's bare-id link stops opening it (`legacy_link_open` cleared): a
 * rotation is the owner saying "the old links are over".
 */
export function createShareToken(input: {
  albumId: string;
  createdBy: string | null;
  expiresAt?: number | null;
  rotate?: boolean;
  now?: number;
}): ShareTokenRow & { token: string } {
  const now = input.now ?? Date.now();
  const db = getDatabase();
  const token = generateShareToken();
  log.info('share token minted', { albumId: input.albumId, rotate: !!input.rotate });
  return inTransaction(db, () => {
    if (input.rotate) {
      db.prepare(
        'UPDATE album_share_tokens SET revoked_at = ? WHERE album_id = ? AND revoked_at IS NULL'
      ).run(now, input.albumId);
    }
    db.prepare('UPDATE albums SET legacy_link_open = 0 WHERE id = ?').run(input.albumId);
    const info = db
      .prepare(
        'INSERT INTO album_share_tokens (album_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(input.albumId, hashShareToken(token), input.createdBy, now, input.expiresAt ?? null);
    return {
      id: Number(info.lastInsertRowid),
      album_id: input.albumId,
      token,
      created_by: input.createdBy,
      created_at: now,
      expires_at: input.expiresAt ?? null,
      revoked_at: null,
    };
  });
}

/**
 * Revokes every live token of an album and closes its bare-id link: the album has NO link afterwards
 * until one is minted. Returns how many tokens were revoked.
 */
export function revokeShareTokens(albumId: string, now: number = Date.now()): number {
  const db = getDatabase();
  return inTransaction(db, () => {
    const revoked = db
      .prepare(
        'UPDATE album_share_tokens SET revoked_at = ? WHERE album_id = ? AND revoked_at IS NULL'
      )
      .run(now, albumId).changes;
    db.prepare('UPDATE albums SET legacy_link_open = 0 WHERE id = ?').run(albumId);
    log.info('share tokens revoked', { albumId, revoked });
    return revoked;
  });
}

/** Whether the album still answers to its bare id as the link (an album made before share tokens). */
export function isLegacyLinkOpen(albumId: string): boolean {
  const row = getDatabase()
    .prepare('SELECT legacy_link_open FROM albums WHERE id = ?')
    .get(albumId) as { legacy_link_open: number } | undefined;
  return row?.legacy_link_open === 1;
}
