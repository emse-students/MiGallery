import type { PageServerLoad } from './$types';
import { getAllAlbums, isAlbumListed } from '#lib/albums.ts';
import type { Album, User } from '#lib/types/api.ts';
import { redirect } from '@sveltejs/kit';
import { loginBounceTarget } from '#lib/auth-redirect.ts';
import { getDatabase } from '#lib/db/database.ts';
import {
  associationsOwning,
  ownersByAlbum,
  parseAssociationFilter,
} from '#lib/album-associations.ts';

export const load: PageServerLoad = async ({ parent, url }) => {
  const { session } = await parent();
  const user = session?.user as User | undefined;

  if (!user) {
    throw redirect(303, loginBounceTarget(url.pathname + url.search));
  }

  // Every album is a candidate; `isAlbumListed` keeps the hidden ones for the members who see all
  // of their owning association and for the platform admin only.
  const albums = getAllAlbums();

  // The owning associations ride with each album (a co-owned album names all of them and shows
  // under each one's chip). They are named on the cards and offered as a filter only when two or
  // more own a LISTED album, so today's MiTV-only list is unchanged.
  const owners = ownersByAlbum(getDatabase());
  const listed = albums.filter((a) => isAlbumListed(user, a));
  const associations = associationsOwning(listed.map((a) => owners.get(String(a.id)) ?? []));
  const filter = parseAssociationFilter(url.searchParams.get('asso'), associations);

  const several = associations.length > 1;

  // The cover asset ships with the list: the grid renders every cover on first
  // paint instead of asking the server which asset each cover is.
  const allowed: Album[] = listed
    .filter((a) => !filter || (owners.get(String(a.id)) ?? []).some((o) => o.id === filter))
    .map((a) => ({
      id: String(a.id),
      name: a.name,
      date: a.date,
      location: a.location,
      visibility: a.visibility,
      visible: a.visible,
      coverAssetId: a.cover_asset_id ?? null,
      coverAssetType: a.cover_asset_type ?? null,
      // Names only when there are several: today's single-association list stays byte-lean.
      ...(several ? { associations: (owners.get(String(a.id)) ?? []).map((o) => o.name) } : {}),
    }));

  return {
    albums: allowed,
    associations: several ? associations : [],
    filter,
  };
};
