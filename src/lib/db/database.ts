import { readFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { createRequire } from 'module';
import { createLogger } from '#lib/server/logger.ts';
import { backfillLegacyConsents } from '#lib/server/face-consent.ts';
import { FACE_MAX_REFERENCES } from '#lib/face-embedding.ts';
import { upgradeAlbumAccess } from '#lib/db/access-migration.ts';
import { seedAssociations } from '#lib/db/association-migration.ts';
import { backfillAlbumOwners } from '#lib/db/album-owner-migration.ts';
import { catchUpMitvisteMemberships } from '#lib/db/membership-catchup-migration.ts';
import { retireMitvisteLabel } from '#lib/db/label-retirement-migration.ts';
import { labelAlbumCampuses } from '#lib/db/campus-migration.ts';

const DB_PATH = process.env.DATABASE_PATH || './data/migallery.db';
const log = createLogger('db');

type Statement = {
  /**
   * Returns `null` - NOT `undefined` - when no row matches. That is `bun:sqlite`'s contract and it
   * differs from better-sqlite3, which this used to be. Truthiness checks, `??` and `?.` behave
   * identically across the two; a strict `=== undefined` would not. There are none in `src/`, and
   * that was checked rather than assumed when the driver was swapped.
   */
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
  run: (...params: unknown[]) => { changes: number; lastInsertRowid: number };
};

export type DatabaseInstance = {
  prepare: (sql: string) => Statement;
  exec: (sql: string) => void;
  run?: (sql: string) => void;
  /**
   * `bun:sqlite` closes LAZILY by default: with prepared statements still outstanding, `close()`
   * returns having left the file open. Pass `true` to close immediately. On Windows that is the
   * difference between being able to delete the file and `EBUSY`; everywhere it is the difference
   * between releasing the handle and leaking it until GC.
   */
  close?: (throwOnError?: boolean) => void;
};

let db: DatabaseInstance | null = null;

/**
 * Reject an object bind whose keys are not sigil-prefixed, before it reaches the driver.
 *
 * better-sqlite3 accepted `@promo` in the SQL bound from `{ promo: 2025 }` and THREW when a named
 * parameter had no key. `bun:sqlite` does neither: the key must carry the same sigil as the
 * placeholder (`{ '@promo': 2025 }`), a bare key matches nothing and the statement runs having
 * bound NOTHING - `changes: 0`, no error - and a key that is merely absent binds NULL and reports
 * `changes: 1`. Both were measured. A driver swap therefore turns "this row was updated" into
 * "this row was silently skipped" or "this column was silently erased", with nothing logged.
 *
 * Nothing in `src/` binds by name any more, so this is not load-bearing today; it exists so that
 * reintroducing the pattern fails LOUDLY at the call site instead of corrupting a row months later.
 * Sigil-prefixed keys pass through untouched - the feature is available, just not by accident.
 */
const PARAM_SIGILS = ['@', ':', '$'];

function assertNoBareKeyedBind(sql: string, params: unknown[]): void {
  if (params.length !== 1) {
    return;
  }
  const only = params[0];
  if (only === null || typeof only !== 'object') {
    return;
  }
  // A single BLOB, Date or array argument is a positional value, not a bind map.
  if (Array.isArray(only) || ArrayBuffer.isView(only) || only instanceof Date) {
    return;
  }

  const bare = Object.keys(only).filter((key) => !PARAM_SIGILS.includes(key.charAt(0)));
  if (bare.length === 0) {
    return;
  }

  throw new Error(
    `SQLite bind rejected: keys [${bare.join(', ')}] have no '@', ':' or '$' prefix. ` +
      `bun:sqlite matches an object key to a placeholder only when the sigils match, and binds ` +
      `nothing at all otherwise - silently. Prefix the keys to match the SQL, or use positional ` +
      `'?' parameters. SQL: ${sql}`
  );
}

/**
 * Wrap a driver statement so every bind goes through {@link assertNoBareKeyedBind} first.
 */
function guardStatement(sql: string, stmt: Statement): Statement {
  return {
    get: (...params: unknown[]) => {
      assertNoBareKeyedBind(sql, params);
      return stmt.get(...params);
    },
    all: (...params: unknown[]) => {
      assertNoBareKeyedBind(sql, params);
      return stmt.all(...params);
    },
    run: (...params: unknown[]) => {
      assertNoBareKeyedBind(sql, params);
      return stmt.run(...params);
    },
  };
}

/**
 * Apply the canonical schema (src/lib/db/schema.sql) and run idempotent
 * column/table migrations. Safe to call repeatedly: every statement uses
 * CREATE TABLE IF NOT EXISTS / additive ALTERs guarded by PRAGMA checks.
 * Shared by getDatabase() (first-init) and the admin repair endpoint so the
 * two never drift apart.
 */
/**
 * Lot A1 created `face_embeddings` in this file; since lot A3 it lives in the face store's own
 * file (face-database.ts), which no backup copies. The A1 table was never written, so it is
 * dropped when EMPTY. A non-empty one is never dropped here: that would delete data this code did
 * not write, so it is reported, every start, until someone looks.
 */
function moveFaceEmbeddingsOut(dbInstance: DatabaseInstance): void {
  const exists = dbInstance
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'face_embeddings'")
    .get();
  if (!exists) {
    return;
  }
  const rows = (
    dbInstance.prepare('SELECT COUNT(*) AS n FROM face_embeddings').get() as { n: number }
  ).n;
  if (rows > 0) {
    log.error(
      'face_embeddings in migallery.db holds rows; it belongs in faces.db, left untouched',
      {
        rows,
      }
    );
    return;
  }
  dbInstance.exec('DROP TABLE face_embeddings');
  log.info('the empty A1 face_embeddings table left migallery.db for faces.db');
}

/**
 * Faces v2 (2026-11-01) on a database made before it: `face_references` gains where each reference
 * came from (`asset_id`, `face_index`) and its photo's capture date (`taken_at`), and its cap
 * trigger goes from 5 to 15. `CREATE ... IF NOT EXISTS` never changes what exists, so both are
 * guarded steps here: a column is added when missing, the trigger replaced when its stored SQL
 * does not hold the current cap. Existing rows keep NULLs (unknown origin, unknown date: renewal
 * ranks them oldest).
 */
function upgradeFaceReferences(dbInstance: DatabaseInstance): void {
  const cols = dbInstance
    .prepare('PRAGMA table_info(face_references)')
    .all()
    .map((c) => (c as { name: string }).name);
  for (const [name, type] of [
    ['asset_id', 'TEXT'],
    ['face_index', 'INTEGER'],
    ['taken_at', 'INTEGER'],
  ] as const) {
    if (!cols.includes(name)) {
      dbInstance.exec(`ALTER TABLE face_references ADD COLUMN ${name} ${type}`);
      log.info('face_references column added', { column: name });
    }
  }
  const trigger = dbInstance
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_face_references_cap'"
    )
    .get() as { sql: string } | null;
  if (trigger && !trigger.sql.includes(`>= ${FACE_MAX_REFERENCES}`)) {
    dbInstance.exec('DROP TRIGGER trg_face_references_cap');
    dbInstance.exec(`CREATE TRIGGER trg_face_references_cap
BEFORE INSERT ON face_references
WHEN (SELECT COUNT(*) FROM face_references WHERE user_id = NEW.user_id AND model = NEW.model) >= ${FACE_MAX_REFERENCES}
BEGIN
    SELECT RAISE(ABORT, 'face_references: at most ${FACE_MAX_REFERENCES} per member and model');
END`);
    log.info('face_references cap trigger replaced', { cap: FACE_MAX_REFERENCES });
  }
}

/**
 * The sign-in handoff (2026-11) on a database made before it: `sessions` gains `via_handoff`, the
 * mark of a session a Canari handoff opened. Additive, default 0: every existing session is an
 * OIDC one, which is what it was.
 */
function markHandoffSessions(dbInstance: DatabaseInstance): void {
  const cols = dbInstance
    .prepare('PRAGMA table_info(sessions)')
    .all()
    .map((c) => (c as { name: string }).name);
  if (!cols.includes('via_handoff')) {
    dbInstance.exec('ALTER TABLE sessions ADD COLUMN via_handoff INTEGER NOT NULL DEFAULT 0');
    log.info('sessions column added', { column: 'via_handoff' });
  }
}

export function ensureSchema(dbInstance: DatabaseInstance): void {
  const schemaPath = join(process.cwd(), 'src/lib/db/schema.sql');
  const schema = readFileSync(schemaPath, 'utf-8');
  dbInstance.exec(schema);
  moveFaceEmbeddingsOut(dbInstance);
  upgradeFaceReferences(dbInstance);
  markHandoffSessions(dbInstance);
  upgradeAlbumAccess(dbInstance);

  try {
    const cols = dbInstance
      .prepare('PRAGMA table_info(users)')
      .all()
      .map((c) => (c as { name: string }).name);
    const hasPrenom = cols.includes('prenom');
    const hasNom = cols.includes('nom');
    const hasEmail = cols.includes('email');
    const hasIdPhotos = cols.includes('id_photos');
    const hasPromoYear = cols.includes('promo_year');
    if (!cols.includes('name')) {
      dbInstance.prepare('ALTER TABLE users ADD COLUMN name TEXT').run();
      if (hasPrenom || hasNom) {
        dbInstance
          .prepare(
            "UPDATE users SET name = trim(COALESCE(prenom, '') || ' ' || COALESCE(nom, '')) WHERE name IS NULL OR name = ''"
          )
          .run();
      }
      if (hasEmail) {
        dbInstance
          .prepare(
            "UPDATE users SET name = COALESCE(name, email, id_user) WHERE name IS NULL OR name = ''"
          )
          .run();
      } else {
        dbInstance
          .prepare(
            "UPDATE users SET name = COALESCE(name, id_user) WHERE name IS NULL OR name = ''"
          )
          .run();
      }
    }
    if (!cols.includes('first_name')) {
      dbInstance.prepare('ALTER TABLE users ADD COLUMN first_name TEXT').run();
      if (hasPrenom) {
        dbInstance
          .prepare(
            'UPDATE users SET first_name = prenom WHERE first_name IS NULL AND prenom IS NOT NULL'
          )
          .run();
      }
    }
    if (!cols.includes('last_name')) {
      dbInstance.prepare('ALTER TABLE users ADD COLUMN last_name TEXT').run();
      if (hasNom) {
        dbInstance
          .prepare('UPDATE users SET last_name = nom WHERE last_name IS NULL AND nom IS NOT NULL')
          .run();
      }
    }
    if (!cols.includes('photos_id')) {
      dbInstance.prepare('ALTER TABLE users ADD COLUMN photos_id TEXT').run();
      if (hasIdPhotos) {
        dbInstance
          .prepare(
            'UPDATE users SET photos_id = id_photos WHERE photos_id IS NULL AND id_photos IS NOT NULL'
          )
          .run();
      }
    }
    if (!cols.includes('role')) {
      dbInstance.prepare("ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'user'").run();
    }
    if (!cols.includes('promo')) {
      dbInstance.prepare('ALTER TABLE users ADD COLUMN promo INTEGER').run();
      if (hasPromoYear) {
        dbInstance
          .prepare(
            'UPDATE users SET promo = promo_year WHERE promo IS NULL AND promo_year IS NOT NULL'
          )
          .run();
      }
    }
    if (!cols.includes('formation')) {
      dbInstance.prepare('ALTER TABLE users ADD COLUMN formation TEXT').run();
    }
    // The campus MiConnect names for the person, refreshed at each sign-in (src/lib/campus.ts).
    if (!cols.includes('campus')) {
      dbInstance.prepare('ALTER TABLE users ADD COLUMN campus TEXT').run();
    }
    // `first_login` gated a modal that asked the user for their own graduation year. Authentik
    // carries that claim for every account it describes - 277 of the 280 on prod - and for the
    // staff accounts it does not describe, the modal wrote NULL over NULL: its only effect was
    // to stop showing itself. It was also the one place where a user could CHOOSE a promo, and
    // a promo is an album-access key, so removing it leaves the SSO as its only writer.
    if (cols.includes('first_login')) {
      dbInstance.prepare('ALTER TABLE users DROP COLUMN first_login').run();
    }
    if (!cols.includes('locale')) {
      dbInstance.prepare('ALTER TABLE users ADD COLUMN locale TEXT').run();
    }
    if (!cols.includes('photos_asset_id')) {
      dbInstance.prepare('ALTER TABLE users ADD COLUMN photos_asset_id TEXT').run();
    }
    // Whether the profile photo was CHOSEN by the member (or an admin for them) or picked by
    // default (profile-photo-default.ts): a default may be replaced by a better one, a choice never.
    // Every photo set before this column existed was a choice.
    if (!cols.includes('photos_asset_source')) {
      dbInstance.prepare('ALTER TABLE users ADD COLUMN photos_asset_source TEXT').run();
      const chosen = dbInstance
        .prepare(
          "UPDATE users SET photos_asset_source = 'chosen' WHERE photos_asset_id IS NOT NULL AND photos_asset_id != ''"
        )
        .run().changes;
      log.info('profile photo source column added', { chosen });
    }
    // One spelling of an Immich person id, lowercase (face-access.ts normalisePersonId): SQLite's
    // `=` is case-sensitive, Immich is not, so a second spelling would be a second owner.
    const respelled = dbInstance
      .prepare(
        'UPDATE users SET photos_id = lower(photos_id) WHERE photos_id IS NOT NULL AND photos_id != lower(photos_id)'
      )
      .run().changes;
    if (respelled > 0) {
      log.info('person ids normalised to lowercase', { rows: respelled });
    }
    // One person, one member - now that there is one spelling, the database says so itself, which
    // also closes the read-then-write race of two links at once. A pre-existing duplicate is NOT
    // resolved here (which member it belongs to is a human's call): it is reported, by person
    // id, and the index waits until it is gone.
    try {
      const duplicates = dbInstance
        .prepare(
          'SELECT photos_id, COUNT(*) AS n FROM users WHERE photos_id IS NOT NULL GROUP BY photos_id HAVING n > 1'
        )
        .all() as Array<{ photos_id: string; n: number }>;
      if (duplicates.length > 0) {
        log.error('a person is linked to several members; the unique index is NOT created', {
          persons: duplicates.map((d) => d.photos_id),
        });
      } else {
        dbInstance.exec(
          'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_photos_id_unique ON users(photos_id) WHERE photos_id IS NOT NULL'
        );
      }
    } catch (e) {
      log.error('unique index on users.photos_id failed', (e as Error).message);
    }
    // Links that predate the consent table were consented to by another means (owner decision
    // 2026-10-16): one `legacy` row each, the owner keeps the proof.
    backfillLegacyConsents(dbInstance as never);
    try {
      const acols = dbInstance
        .prepare('PRAGMA table_info(albums)')
        .all()
        .map((c) => (c as { name: string }).name);
      if (acols.length > 0 && !acols.includes('visible')) {
        dbInstance
          .prepare('ALTER TABLE albums ADD COLUMN visible INTEGER NOT NULL DEFAULT 1')
          .run();
      }
      // Persisted album cover: resolved once from the media backend, then
      // read from here. NULL rows are resolved lazily on first request.
      if (acols.length > 0 && !acols.includes('cover_asset_id')) {
        dbInstance.prepare('ALTER TABLE albums ADD COLUMN cover_asset_id TEXT').run();
      }
      if (acols.length > 0 && !acols.includes('cover_asset_type')) {
        dbInstance.prepare('ALTER TABLE albums ADD COLUMN cover_asset_type TEXT').run();
      }
    } catch (_e) {
      try {
        log.warn('migration (albums.visible) notice', (_e as Error).message);
      } catch {
        void _e;
      }
    }
    try {
      const apiKeysExist = dbInstance
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='api_keys'")
        .get();
      if (!apiKeysExist) {
        dbInstance
          .prepare(
            `CREATE TABLE api_keys (
									id INTEGER PRIMARY KEY,
          key_hash TEXT NOT NULL UNIQUE,
          label TEXT,
          scopes TEXT,
          revoked INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        )`
          )
          .run();
      }
    } catch (_e) {
      try {
        log.warn('migration (api_keys) notice', (_e as Error).message);
      } catch {
        void _e;
      }
    }
    // Unified album permissions (replaces the 4 album_*_permissions tables).
    // user_version 1: one-time backfill from the legacy tables, gated so
    // permissions deleted afterwards are not resurrected on restart.
    // user_version 2 (WP-3a): drop the now-unused legacy tables.
    try {
      dbInstance.exec(
        `CREATE TABLE IF NOT EXISTS album_permissions (
					album_id TEXT NOT NULL,
					kind TEXT NOT NULL,
					value TEXT NOT NULL,
					PRIMARY KEY (album_id, kind, value),
					FOREIGN KEY(album_id) REFERENCES albums(id) ON DELETE CASCADE
				)`
      );
      const uv = (dbInstance.prepare('PRAGMA user_version').get() as { user_version: number })
        .user_version;
      if (uv < 1) {
        const legacyExists = (name: string) =>
          !!dbInstance
            .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?")
            .get(name);
        if (legacyExists('album_user_permissions')) {
          dbInstance.exec(
            "INSERT OR IGNORE INTO album_permissions (album_id, kind, value) SELECT album_id, 'user', id_user FROM album_user_permissions"
          );
        }
        if (legacyExists('album_tag_permissions')) {
          dbInstance.exec(
            "INSERT OR IGNORE INTO album_permissions (album_id, kind, value) SELECT album_id, 'tag', tag FROM album_tag_permissions"
          );
        }
        if (legacyExists('album_formation_permissions')) {
          dbInstance.exec(
            "INSERT OR IGNORE INTO album_permissions (album_id, kind, value) SELECT album_id, 'formation', formation FROM album_formation_permissions"
          );
        }
        if (legacyExists('album_promo_permissions')) {
          dbInstance.exec(
            "INSERT OR IGNORE INTO album_permissions (album_id, kind, value) SELECT album_id, 'promo', CAST(promo_year AS TEXT) FROM album_promo_permissions"
          );
        }
        dbInstance.exec('PRAGMA user_version = 1');
      }
      // Phase 2 (WP-3a): the backfill above (user_version >= 1) made
      // album_permissions the sole source of truth; no runtime code reads the
      // legacy tables anymore. Drop them once.
      if (uv < 2) {
        dbInstance.exec(
          `DROP TABLE IF EXISTS album_user_permissions;
					DROP TABLE IF EXISTS album_tag_permissions;
					DROP TABLE IF EXISTS album_formation_permissions;
					DROP TABLE IF EXISTS album_promo_permissions;`
        );
        dbInstance.exec('PRAGMA user_version = 2');
      }
    } catch (_e) {
      try {
        log.warn('migration (album_permissions) notice', (_e as Error).message);
      } catch {
        void _e;
      }
    }
  } catch (_e) {
    void _e;
    try {
      log.warn('migration notice', (_e as Error).message);
    } catch {
      void 0;
    }
  }

  // S3: after the user_version 1 and 2 steps above, so a fresh file reaches 3 in one start.
  try {
    seedAssociations(dbInstance);
  } catch (e) {
    log.error(
      'association seed failed, rolled back; retried at the next start',
      (e as Error).message
    );
  }

  // S4: after the seed (it needs MiTV), so a fresh file reaches 4 in one start.
  try {
    backfillAlbumOwners(dbInstance);
  } catch (e) {
    log.error(
      'album owner backfill failed, rolled back; retried at the next start',
      (e as Error).message
    );
  }

  // S5: after the owner backfill, so a fresh file reaches 5 in one start.
  try {
    catchUpMitvisteMemberships(dbInstance);
  } catch (e) {
    log.error(
      'membership catch-up failed, rolled back; retried at the next start',
      (e as Error).message
    );
  }

  // S5b: after the catch-up (every mitviste is a member), so a fresh file reaches 6 in one start.
  try {
    retireMitvisteLabel(dbInstance);
  } catch (e) {
    log.error(
      'label retirement failed, rolled back; retried at the next start',
      (e as Error).message
    );
  }

  // Campus labels: after the label retirement, so a fresh file reaches 7 in one start.
  try {
    labelAlbumCampuses(dbInstance);
  } catch (e) {
    log.error(
      'album campus labelling failed, rolled back; retried at the next start',
      (e as Error).message
    );
  }
}

/** How long a statement waits for another connection's lock before failing (SQLITE_BUSY). */
export const SQLITE_BUSY_TIMEOUT_MS = 5000;

/**
 * Open a SQLite file the way every database of this server is opened: the bind guard on every
 * statement, foreign keys on, and `secure_delete` on so a deleted row is overwritten in the file
 * (a withdrawn member's face data must not linger in free pages). Used for `migallery.db` and for
 * the face store's own file (face-database.ts).
 */
export function openSqliteFile(path: string): DatabaseInstance {
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  // `createRequire` rather than a static import: `bun:sqlite` is a runtime builtin with no file
  // on disk, and a static import would make vite try to resolve and bundle it at build time.
  // Requiring it keeps the resolution where it belongs - in the runtime that provides it.
  const require = createRequire(import.meta.url);
  const { Database } = require('bun:sqlite') as {
    Database: new (path: string) => DatabaseInstance;
  };
  const driver: DatabaseInstance = new Database(path) as DatabaseInstance;
  // Every statement in the app is prepared through here, so the bind guard has no way around it.
  const instance: DatabaseInstance = {
    ...driver,
    prepare: (sql: string) => guardStatement(sql, driver.prepare(sql)),
    exec: (sql: string) => driver.exec(sql),
    close: (throwOnError?: boolean) => driver.close?.(throwOnError ?? true),
  };

  try {
    instance.exec('PRAGMA foreign_keys = ON');
  } catch (e) {
    // The cascade that erases face_references (sealed templates) on an account deletion depends on it.
    log.error('foreign_keys could not be enabled; cascades will NOT run', (e as Error).message);
  }

  try {
    // Another connection to the same file (the test suite's own handle, a backup, a second process)
    // holding the write lock made a write fail AT ONCE with "database is locked". The lock is held
    // for milliseconds, so a write waits for it instead.
    instance.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
  } catch (e) {
    log.error(
      'busy_timeout could not be set; a write meeting a lock fails at once',
      (e as Error).message
    );
  }

  try {
    instance.exec('PRAGMA secure_delete = ON');
  } catch (e) {
    log.error('secure_delete could not be enabled', (e as Error).message);
  }
  return instance;
}

export function getDatabase(): DatabaseInstance {
  if (!db) {
    const dbInstance = openSqliteFile(DB_PATH);
    ensureSchema(dbInstance);
    db = dbInstance;
  }

  return db;
}

export function resetDatabase() {
  if (db) {
    try {
      if (db.close) {
        // `true`: close now rather than when the last statement is collected. A lazy close here
        // means the next getDatabase() can open a second handle to a file the first still holds.
        db.close(true);
      }
    } catch (e) {
      log.error('error closing database', e);
    }
    db = null;
  }
}
