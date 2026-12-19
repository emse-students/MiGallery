import type { DatabaseInstance } from '#lib/db/database.ts';

/**
 * Run `fn` in one SQLite transaction (`BEGIN IMMEDIATE`: the write lock is taken at once, so a
 * read-then-write inside cannot be raced by another writer). Rolled back if `fn` throws.
 */
export function inTransaction<T>(db: DatabaseInstance, fn: () => T): T {
  // Re-entrant: a helper that opens its own transaction (the share-link writers) and is called from
  // inside a bigger one joins it, so the two commit together or roll back together. An error from
  // the inner call propagates to the outer one, which rolls everything back.
  if (open.has(db)) {
    return fn();
  }
  db.exec('BEGIN IMMEDIATE');
  open.add(db);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    open.delete(db);
  }
}

/** The connections that are inside an `inTransaction` right now. */
const open = new WeakSet<object>();
