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

/** Same reading as `normaliseCampus` (src/lib/campus.ts) for an association city; null when unknown. */
function campusOfCity(city) {
  const s = String(city || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s === 'saint-etienne' || s === 'st-etienne') return 'saint-etienne';
  if (s === 'gardanne') return 'gardanne';
  return null;
}

/**
 * Campus chantier: give every album with no campus label its default one (the city campus of EACH owning
 * association, else Saint-Etienne), for the two scripts that insert albums. Runs only on a file
 * already at `user_version` 7 or above: below it the label migration (`labelAlbumCampuses`) labels
 * the albums at the first start, from their formation grants, and a default written here would
 * be added to its result. Asserted: it throws when an album is left unlabelled while the table exists.
 * Returns how many albums were labelled.
 */
function labelEveryAlbum(db) {
  const has = (name) =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  if (!has('album_campuses')) {
    console.log('Campus table absent: the first app start labels every album.');
    return 0;
  }
  if (db.prepare('PRAGMA user_version').get().user_version < 7) {
    console.log('Campus labels come from the first app start (user_version below 7).');
    return 0;
  }
  const unlabelled = db
    .prepare(
      'SELECT a.id AS id FROM albums a WHERE NOT EXISTS (SELECT 1 FROM album_campuses c WHERE c.album_id = a.id)'
    )
    .all();
  // Every OWNER's city campus (an album may have several owners, S7): no owner is privileged, the
  // label is metadata, so the union loses nothing. None known: Saint-Etienne.
  const owned = has('album_owners') && has('associations');
  const cities = owned
    ? db.prepare(
        `SELECT m.city AS city FROM album_owners o JOIN associations m ON m.id = o.association_id
          WHERE o.album_id = ?`
      )
    : null;
  const insert = db.prepare(
    'INSERT OR IGNORE INTO album_campuses (album_id, campus) VALUES (?, ?)'
  );
  for (const { id } of unlabelled) {
    const rows = cities ? cities.all(id) : [];
    const found = new Set(rows.map((r) => campusOfCity(r.city)).filter(Boolean));
    if (found.size === 0) found.add('saint-etienne');
    for (const campus of found) insert.run(id, campus);
  }
  const left = db
    .prepare(
      'SELECT COUNT(*) AS n FROM albums a WHERE NOT EXISTS (SELECT 1 FROM album_campuses c WHERE c.album_id = a.id)'
    )
    .get().n;
  if (left > 0) {
    throw new Error(`${left} albums have no campus label`);
  }
  console.log(`Labelled ${unlabelled.length} albums with their default campus.`);
  return unlabelled.length;
}

module.exports = { ownEveryAlbum, labelEveryAlbum };
