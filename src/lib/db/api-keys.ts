import crypto from 'crypto';
import { getDatabase } from './database';
import { inTransaction } from './transaction';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('api-keys');

function hashKey(raw: string) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function generateRawKey() {
  return crypto
    .randomBytes(32)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * What a key may read of the albums, besides the scope it holds:
 *
 * - `open`: albums whose visibility is `authenticated` only;
 * - `list`: the albums named in `api_key_albums`, whatever their visibility;
 * - `preview`: no album content at all, only `GET /api/albums/[id]/preview` (name, date, place,
 *   visibility) of any album - what Canari's link-preview service needs and nothing more;
 * - `avatars`: no album content at all, only `GET /api/users/[id]/avatar` (a member's profile photo
 *   cut around their face) - what Canari needs to show MiGallery avatars and nothing more.
 *
 * A key with NO album scope (NULL) is "unscoped": it reads every album, as every key did before
 * scopes existed. The admin list names those keys so an admin can rescope them.
 */
export type AlbumScope = 'open' | 'list' | 'preview' | 'avatars';

export const ALBUM_SCOPES: readonly AlbumScope[] = ['open', 'list', 'preview', 'avatars'];

/** True for a value of {@link AlbumScope}. */
export function isAlbumScope(value: unknown): value is AlbumScope {
  return typeof value === 'string' && (ALBUM_SCOPES as readonly string[]).includes(value);
}

/** A verified key: who it is and how far it reaches. */
export interface ApiKeyGrant {
  id: number;
  scopes: string[];
  albumScope: AlbumScope | null;
  /** The albums of a `list` scope; empty otherwise. */
  albumIds: string[];
  ownerId: string | null;
  expiresAt: number | null;
  /** When the key was last recorded as used (epoch ms), NULL when never. */
  lastUsedAt: number | null;
}

interface KeyRowRaw {
  id: number;
  scopes: string | null;
  owner_id: string | null;
  expires_at: number | null;
  album_scope: string | null;
  last_used_at: number | null;
}

function parseScopes(raw: string | null): string[] {
  return (raw || '')
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean);
}

/**
 * The key `raw` names, when it is usable: it exists, is not revoked and has not expired. A key
 * whose stored album scope is not one this code knows is refused (fail closed), never read as
 * unscoped.
 */
export function resolveApiKey(raw?: string | null, now: number = Date.now()): ApiKeyGrant | null {
  if (!raw) {
    return null;
  }
  const db = getDatabase();
  const row = db
    .prepare(
      'SELECT id, scopes, owner_id, expires_at, album_scope, last_used_at FROM api_keys WHERE key_hash = ? AND revoked = 0 LIMIT 1'
    )
    .get(hashKey(raw)) as KeyRowRaw | undefined;
  if (!row) {
    return null;
  }
  if (row.expires_at !== null && row.expires_at <= now) {
    log.warn('api key refused: expired', { id: row.id });
    return null;
  }
  if (row.album_scope !== null && !isAlbumScope(row.album_scope)) {
    log.error('api key refused: unknown album scope', { id: row.id, scope: row.album_scope });
    return null;
  }
  const albumIds =
    row.album_scope === 'list'
      ? (
          db.prepare('SELECT album_id FROM api_key_albums WHERE key_id = ?').all(row.id) as Array<{
            album_id: string;
          }>
        ).map((r) => r.album_id)
      : [];
  return {
    id: row.id,
    scopes: parseScopes(row.scopes),
    albumScope: row.album_scope,
    albumIds,
    ownerId: row.owner_id,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
  };
}

/** A key's last use is written at most this often: once an hour, judged on the stored value. */
export const KEY_USE_WINDOW_MS = 60 * 60 * 1000;

/**
 * Whether a key's stored last use is due for a refresh: never recorded, or at least an hour old.
 * The hot path asks this of the value it ALREADY READ with the key, so a key used all day costs one
 * write an hour and a request inside the hour writes nothing.
 */
export function keyUseIsDue(lastUsedAt: number | null, now: number = Date.now()): boolean {
  return lastUsedAt === null || lastUsedAt <= now - KEY_USE_WINDOW_MS;
}

/**
 * Records that key `id` was just used, for the kind of reach `kind` ("admin", "read", "preview",
 * "avatars"...), and returns whether a row was written. The throttle is the DATABASE's own state:
 * one UPDATE that matches only when the stored `last_used_at` is empty or older than an hour, so it
 * holds across restarts and across processes and needs no in-memory timer. A call inside the hour
 * writes nothing, and so does not refresh `last_used_kind` either.
 */
export function recordKeyUse(id: number, kind: string, now: number = Date.now()): boolean {
  const info = getDatabase()
    .prepare(
      'UPDATE api_keys SET last_used_at = ?, last_used_kind = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)'
    )
    .run(now, kind, id, now - KEY_USE_WINDOW_MS);
  return info.changes > 0;
}

/** Whether a key holds `required`; `admin` holds every scope. */
export function keyHasScope(grant: ApiKeyGrant, required: string): boolean {
  return grant.scopes.includes('admin') || grant.scopes.includes(required);
}

export interface NewApiKeyOptions {
  ownerId?: string | null;
  expiresAt?: number | null;
  albumScope?: AlbumScope | null;
  albumIds?: string[];
  /** Which service or script uses the key (words, for the admin). */
  usedBy?: string | null;
  /** Where the secret is stored, or anything the next admin should know. */
  note?: string | null;
}

/**
 * A scoped key reads and nothing else: the album scope narrows READS, so a `write` or `admin`
 * scope next to it would be a promise this code does not keep. Returns the refusal, or null.
 */
export function scopeRefusal(
  scopes: readonly string[],
  albumScope: AlbumScope | null | undefined,
  albumIds: readonly string[] = []
): string | null {
  if (!albumScope) {
    return null;
  }
  if (scopes.length !== 1 || scopes[0] !== 'read') {
    return 'An album-scoped key holds the read scope only';
  }
  if (albumScope === 'list' && albumIds.length === 0) {
    return 'A list scope names at least one album';
  }
  if (albumScope !== 'list' && albumIds.length > 0) {
    return 'Only a list scope names albums';
  }
  return null;
}

export function createApiKey(label?: string, scopes?: string[], options: NewApiKeyOptions = {}) {
  const db = getDatabase();
  const raw = generateRawKey();
  const keyHash = hashKey(raw);
  const now = Date.now();
  const albumScope = options.albumScope ?? null;
  log.info('api key created', { label: label ?? null, albumScope, owner: options.ownerId ?? null });
  const id = inTransaction(db, () => {
    const info = db
      .prepare(
        'INSERT INTO api_keys (key_hash, label, scopes, revoked, created_at, owner_id, expires_at, album_scope, used_by, note) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        keyHash,
        label || null,
        scopes ? scopes.join(',') : null,
        now,
        options.ownerId ?? null,
        options.expiresAt ?? null,
        albumScope,
        options.usedBy ?? null,
        options.note ?? null
      );
    const keyId = Number(info.lastInsertRowid);
    for (const albumId of options.albumIds ?? []) {
      db.prepare('INSERT OR IGNORE INTO api_key_albums (key_id, album_id) VALUES (?, ?)').run(
        keyId,
        albumId
      );
    }
    return keyId;
  });
  return { id, rawKey: raw };
}

/**
 * Narrows (or widens) the album reach and the expiry of an existing key. Returns false for a key
 * that does not exist. The caller has already checked {@link scopeRefusal} against the key's own
 * scopes.
 */
export function rescopeApiKey(
  id: number,
  change: { albumScope: AlbumScope | null; albumIds?: string[]; expiresAt?: number | null }
): boolean {
  const db = getDatabase();
  // `expiresAt` undefined KEEPS the stored expiry; null is the explicit "no end date" choice.
  const keepExpiry = change.expiresAt === undefined;
  log.info('api key rescoped', {
    id,
    albumScope: change.albumScope,
    expiry: keepExpiry ? 'kept' : change.expiresAt === null ? 'cleared' : 'set',
  });
  return inTransaction(db, () => {
    const info = keepExpiry
      ? db.prepare('UPDATE api_keys SET album_scope = ? WHERE id = ?').run(change.albumScope, id)
      : db
          .prepare('UPDATE api_keys SET album_scope = ?, expires_at = ? WHERE id = ?')
          .run(change.albumScope, change.expiresAt, id);
    if (info.changes === 0) {
      return false;
    }
    db.prepare('DELETE FROM api_key_albums WHERE key_id = ?').run(id);
    for (const albumId of change.albumIds ?? []) {
      db.prepare('INSERT OR IGNORE INTO api_key_albums (key_id, album_id) VALUES (?, ?)').run(
        id,
        albumId
      );
    }
    return true;
  });
}

/** What the admin list says of a key whose owner is not an account: made by a script or by a key. */
export const OWNER_SCRIPT = 'script, sans propriétaire';

/** One row of the admin list. A key with no album scope and no owner is flagged for rescoping. */
export interface ApiKeyListRow {
  id: number;
  label: string | null;
  scopes: string | null;
  revoked: number;
  created_at: number;
  owner_id: string | null;
  /** Who made the key, for a person: the display name, or {@link OWNER_SCRIPT}. */
  owner_name: string;
  expires_at: number | null;
  album_scope: AlbumScope | null;
  album_ids: string[];
  /** Which service or script uses the key, in the admin's words. */
  used_by: string | null;
  /** Where the secret is stored, in the admin's words. */
  note: string | null;
  /** When the key was last used (epoch ms, at most an hour stale), or null when it never was. */
  last_used_at: number | null;
  /** The kind of reach that use took: the album scope, else the scope the route asked for. */
  last_used_kind: string | null;
  /** True for a key with no album scope: it reads every album. */
  unscoped: boolean;
}

/** The words for a key's owner: an account's name, "script" for none, never a bare id. */
export function ownerDisplayName(
  ownerId: string | null,
  user: { name: string | null; first_name: string | null; last_name: string | null } | undefined
): string {
  if (!ownerId) {
    return OWNER_SCRIPT;
  }
  if (ownerId.startsWith('key:')) {
    return `clé n°${ownerId.slice(4)}`;
  }
  if (!user) {
    return 'compte supprimé';
  }
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  return full || user.name || 'compte sans nom';
}

function selectKeyRows(where: string, ...params: number[]): ApiKeyListRow[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT k.id, k.label, k.scopes, k.revoked, k.created_at, k.owner_id, k.expires_at, k.album_scope, k.last_used_at, k.last_used_kind, k.used_by, k.note,
              u.name AS u_name, u.first_name AS u_first, u.last_name AS u_last
         FROM api_keys k LEFT JOIN users u ON u.id_user = k.owner_id
        WHERE ${where}
        ORDER BY k.created_at DESC`
    )
    .all(...params) as Array<
    Omit<ApiKeyListRow, 'album_ids' | 'unscoped' | 'owner_name'> & {
      u_name: string | null;
      u_first: string | null;
      u_last: string | null;
    }
  >;
  const albums = db.prepare('SELECT key_id, album_id FROM api_key_albums').all() as Array<{
    key_id: number;
    album_id: string;
  }>;
  return rows.map(({ u_name, u_first, u_last, ...row }) => ({
    ...row,
    // users.name is NOT NULL, so a null name means the LEFT JOIN found no account.
    owner_name: ownerDisplayName(
      row.owner_id,
      u_name === null ? undefined : { name: u_name, first_name: u_first, last_name: u_last }
    ),
    album_ids: albums.filter((a) => a.key_id === row.id).map((a) => a.album_id),
    unscoped: row.album_scope === null,
  }));
}

/**
 * The keys the admin list shows: REVOKED keys never come back (they open nothing, and a row that
 * cannot be acted on is noise). Each row names its owner in words.
 */
export function listApiKeys(): ApiKeyListRow[] {
  return selectKeyRows('k.revoked = 0');
}

/**
 * One key by id, revoked or not: PATCH and DELETE must still reach a revoked key (it can be deleted
 * for good), which the list hides.
 */
export function getApiKeyRow(id: number): ApiKeyListRow | undefined {
  return selectKeyRows('k.id = ?', id)[0];
}

/** Sets the two free-text fields of a key; a value left out is kept. Returns false for no such key. */
export function setKeyNotes(
  id: number,
  change: { usedBy?: string | null; note?: string | null }
): boolean {
  log.info('api key notes changed', {
    id,
    usedBy: change.usedBy !== undefined,
    note: change.note !== undefined,
  });
  const db = getDatabase();
  const row = db.prepare('SELECT used_by, note FROM api_keys WHERE id = ?').get(id) as
    | { used_by: string | null; note: string | null }
    | undefined;
  if (!row) {
    return false;
  }
  db.prepare('UPDATE api_keys SET used_by = ?, note = ? WHERE id = ?').run(
    change.usedBy === undefined ? row.used_by : change.usedBy,
    change.note === undefined ? row.note : change.note,
    id
  );
  return true;
}

export function deleteApiKey(id: number) {
  const db = getDatabase();
  const info = db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
  return info.changes;
}

/**
 * Whether `raw` is a usable key holding `requiredScope` (or `admin`). Kept for callers that ask a
 * yes or no; the request path uses {@link resolveApiKey} once and reads the grant.
 */
export function verifyRawKeyWithScope(raw?: string, requiredScope?: string): boolean {
  const grant = resolveApiKey(raw);
  if (!grant) {
    return false;
  }
  return requiredScope ? keyHasScope(grant, requiredScope) : true;
}
