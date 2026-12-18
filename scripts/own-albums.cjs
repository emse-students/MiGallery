/**
 * S5: give every album that has no owner row to MiTV, for the two scripts that insert albums
 * (`init-db.cjs`, `migrate-export-db.cjs`). Does nothing when the owner tables do not exist yet: a
 * file the app has not started on is backfilled at its first start (`backfillAlbumOwners`). Returns
 * how many albums were given an owner. The check is asserted: it throws when an album is still
 * ownerless afterwards while the tables exist, so no import leaves an orphan unnoticed.
 */
function ownEveryAlbum(db) {
  const has = (name) =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  if (!has('album_owners') || !has('associations')) {
    console.log('Owner tables absent: the first app start gives every album to MiTV.');
    return 0;
  }
  const added = db
    .prepare(
      `INSERT OR IGNORE INTO album_owners (album_id, association_id, created_at)
       SELECT a.id, m.id, ? FROM albums a, associations m
        WHERE m.id = 'mitv' AND NOT EXISTS (SELECT 1 FROM album_owners o WHERE o.album_id = a.id)`
    )
    .run(Date.now()).changes;
  const orphans = db
    .prepare(
      'SELECT COUNT(*) AS n FROM albums a WHERE NOT EXISTS (SELECT 1 FROM album_owners o WHERE o.album_id = a.id)'
    )
    .get().n;
  if (orphans > 0) {
    throw new Error(
      `${orphans} albums have no owning association (is the MiTV association missing?)`
    );
  }
  console.log(`Gave ${added} albums to MiTV.`);
  return added;
}

module.exports = { ownEveryAlbum };
