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
import { campusesOwning, parseCampusFilter } from '#lib/album-campus-filter.ts';
import { campusesByAlbum } from '#lib/server/album-campuses.ts';

export const load: PageServerLoad = async ({ parent, url }) => {
  const { session } = await parent();
  const user = session?.user as User | undefined;

  if (!user) {
    throw redirect(303, loginBounceTarget(url.pathname + url.search));
  }

  // Every album is a candidate; `isAlbumListed` keeps the hidden ones for the members who see all
  // of their owning association and for the platform admin only.
  const albums = getAllAlbums();

  // The owning associations ride with each album. They are named on the cards and offered as a
  // filter only when two or more own a LISTED album, so today's MiTV-only list is unchanged.
  const owners = ownersByAlbum(getDatabase());
  const listed = albums.filter((a) => isAlbumListed(user, a));
  const associations = associationsOwning(listed.map((a) => owners.get(String(a.id)) ?? []));
  const filter = parseAssociationFilter(url.searchParams.get('asso'), associations);

  const several = associations.length > 1;

  // The campus LABELS ride with each album (metadata: they open nothing). Chips, and the label on
  // the card, only when the albums listed to this viewer span two or more campuses.
  const labels = campusesByAlbum(getDatabase());
  const campuses = campusesOwning(listed.map((a) => labels.get(String(a.id)) ?? []));
  const campusFilter = parseCampusFilter(url.searchParams.get('campus'), campuses);
  const severalCampuses = campuses.length > 1;

  // The cover asset ships with the list: the grid renders every cover on first
  // paint instead of asking the server which asset each cover is.
  const allowed: Album[] = listed
    .filter((a) => !filter || (owners.get(String(a.id)) ?? []).some((o) => o.id === filter))
    .filter((a) => !campusFilter || (labels.get(String(a.id)) ?? []).includes(campusFilter))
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
      ...(severalCampuses ? { campuses: labels.get(String(a.id)) ?? [] } : {}),
    }));

  return {
    albums: allowed,
    associations: several ? associations : [],
    filter,
    campuses: severalCampuses ? campuses : [],
    campusFilter,
  };
};
