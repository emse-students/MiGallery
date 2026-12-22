import { json } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { getDatabase } from '#lib/db/database.ts';
import { associationsForNewAlbum } from '#lib/db/memberships.ts';
import { requireRight } from '#lib/server/permissions.ts';
import { getDefaultPromos } from '#lib/promo-utils.ts';
import { CAMPUSES } from '#lib/campus.ts';
import { listAllAssociations } from '#lib/server/album-owners.ts';

const DEFAULT_FORMATIONS = ['ICM', 'ISMIN', 'FISA', 'Autre'];

export const GET: RequestHandler = async (event) => {
  const auth = await requireRight(event, 'manage_albums');

  const db = getDatabase();

  const userRows = db
    .prepare(
      `SELECT id_user, name, first_name, last_name, formation, promo
			 FROM users
			 ORDER BY name ASC, first_name ASC`
    )
    .all() as {
    id_user: string;
    name: string | null;
    first_name: string | null;
    last_name: string | null;
    formation: string | null;
    promo: number | null;
  }[];

  const formationsFromUsers = userRows
    .map((u) => (u.formation || '').trim())
    .filter((f) => f.length > 0);
  const formations = [...new Set([...DEFAULT_FORMATIONS, ...formationsFromUsers])].sort((a, b) =>
    a.localeCompare(b)
  );

  const promosFromUsers = userRows
    .map((u) => u.promo)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
  const promos = [...new Set([...getDefaultPromos(new Date()), ...promosFromUsers])].sort(
    (a, b) => a - b
  );

  const users = userRows.map((u) => ({
    id_user: u.id_user,
    name: u.name || [u.first_name, u.last_name].filter(Boolean).join(' '),
    first_name: u.first_name,
    last_name: u.last_name,
    formation: u.formation,
    promo: u.promo,
  }));

  return json({
    success: true,
    formations,
    promos,
    // The campuses a campus grant may name (canonical ids; names are Paraglide's).
    campuses: CAMPUSES,
    users,
    // The associations the creator holds manage_albums in, with the publish right there: at least one
    // of the owners of a new album must come from this list.
    associations: associationsForNewAlbum(auth.user),
    // EVERY association, for the "Associations" field (all owners are equal: any may be added).
    allAssociations: listAllAssociations(db),
    // Who is asking, so the wizard can tell the creator whether they will be able to open the album.
    viewerId: auth.user?.id_user ?? null,
  });
};
