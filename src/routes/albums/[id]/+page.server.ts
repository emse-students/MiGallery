import type { PageServerLoad } from './$types';
import type { SeoMeta } from '#lib/seo.ts';
import { m } from '#lib/paraglide/messages.js';
import { getDatabase } from '#lib/db/database.ts';
import { effectiveVisibility, explainAlbumAccess } from '#lib/albums.ts';
import { albumRightsOf } from '#lib/db/memberships.ts';
import type { User, Album } from '#lib/types/api.ts';
import type { MemberRight } from '#lib/rights.ts';
import { redirect } from '@sveltejs/kit';
import { loginBounceTarget } from '#lib/auth-redirect.ts';
import { resolveCover } from '#lib/server/album-cover.ts';
import { withShareToken } from '#lib/share-link.ts';
import { createLogger } from '#lib/server/logger.ts';
import { isSystemAlbumId } from '#lib/server/system-album-guard.ts';
import { holdsRight } from '#lib/rights.ts';

const log = createLogger('album-page');

/** The `og:image` URL of an album page, or null for a private album (no preview depends on it). */
function ogImageOf(visibility: string, albumId: string, url: URL): string | null {
  if (visibility === 'private') {
    return null;
  }
  const cover = `${url.origin}/api/albums/${albumId}/og-cover`;
  return visibility === 'unlisted' ? withShareToken(cover, url.searchParams.get('k')) : cover;
}

/** Formate la date et le lieu en description OG lisible (ex. "15 mai 2024 · Paris"). */
function buildOgDescription(date?: string | null, location?: string | null): string {
  const parts: string[] = [];
  if (date) {
    try {
      const d = new Date(`${date}T12:00:00`);
      parts.push(d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }));
    } catch {
      parts.push(date);
    }
  }
  if (location) {
    parts.push(location);
  }
  return parts.join(' · ') || 'Album photo · MiGallery';
}

export const load: PageServerLoad = async ({ params, parent, url, fetch }) => {
  const paramId = params.id;
  if (!paramId) {
    throw redirect(303, '/');
  }

  const db = getDatabase();

  let albumRow = db.prepare('SELECT * FROM albums WHERE id = ? LIMIT 1').get(paramId) as
    | Album
    | undefined;
  if (!albumRow) {
    const num = Number(paramId);
    if (!isNaN(num)) {
      albumRow = db.prepare('SELECT * FROM albums WHERE id = ? LIMIT 1').get(num) as
        | Album
        | undefined;
    }
  }

  if (!albumRow) {
    throw redirect(303, '/albums');
  }

  // A system album (PhotoCV) is not an ordinary album: its page is /photos-cv. Who may use that
  // page is sent there; everyone else gets the answer of any album they cannot reach.
  if (isSystemAlbumId(String(albumRow.id))) {
    const { session: systemSession } = await parent();
    const systemUser = systemSession?.user as User | undefined;
    if (!systemUser) {
      throw redirect(303, loginBounceTarget(url.pathname + url.search));
    }
    const mayUsePhotoCv = holdsRight(systemUser.rights, 'moderate') || systemUser.face_enrolled;
    log.info('album page is a system album', {
      albumId: albumRow.id,
      viewer: systemUser.id_user,
      to: mayUsePhotoCv ? '/photos-cv' : '/',
    });
    throw redirect(303, mayUsePhotoCv ? '/photos-cv' : '/');
  }

  const album: Album = {
    id: String(albumRow.id),
    name: albumRow.name,
    date: albumRow.date,
    location: albumRow.location,
    visibility: albumRow.visibility,
    // The page's hero and blurred background (ui-redesign D10, D11). The persisted cover is the
    // answer; an album with none gets one from `resolveCover`, which asks Immich for the album's
    // own thumbnail or its first photo and PERSISTS the answer - a data default, the same one
    // the album list shows, not a second code path.
    coverAssetId:
      (albumRow as { cover_asset_id?: string | null }).cover_asset_id ??
      (await resolveCover(String(albumRow.id), fetch))?.assetId ??
      null,
  };

  // The link-preview card for this album, rendered by the root layout.
  //
  // A PRIVATE album gets no image (its cover endpoints stay open as a known exception, see legacy-compatibility). An
  // `authenticated` album's cover stays open to the unfurler that fetches the og:image with no
  // cookie, and an UNLISTED album's og:image carries the link's own token, so the exact URL emitted
  // here is anonymously fetchable. The rest of the card is the album's own name, date and place.
  const seo: SeoMeta = {
    title: album.name || m.albumd_default_title(),
    description: buildOgDescription(album.date, album.location),
    image: ogImageOf(effectiveVisibility(album.visibility), album.id, url),
    imageAlt: m.albumd_cover_alt(),
    // The og-cover endpoint renders a fixed 1200x630 WebP, so these describe THIS image.
    imageWidth: 1200,
    imageHeight: 630,
    imageType: 'image/webp',
  };

  // The link in the address bar: its `k` (a share token), or - for an album made before tokens -
  // the album id itself. The token travels to the page so its photos are asked with it.
  const shareToken = url.searchParams.get('k');
  if (
    effectiveVisibility(album.visibility) === 'unlisted' &&
    explainAlbumAccess(null, album, { shareToken, namedInUrl: true }).allowed
  ) {
    return { album, seo, shareToken, albumRights: [] as MemberRight[] };
  }

  const { session } = await parent();
  const user = session?.user as User | undefined;

  // A shared album link is the whole point of this page: send an anonymous
  // visitor home CARRYING it, so signing in lands them on the album.
  if (!user) {
    throw redirect(303, loginBounceTarget(url.pathname + url.search));
  }

  // Signed in and still refused is a different answer: no destination, or the
  // login would return them here to be refused again.
  const verdict = explainAlbumAccess(user, album, { shareToken, namedInUrl: true });
  if (!verdict.allowed) {
    log.warn('album page refused', { albumId: album.id, viewer: user.id_user, rule: verdict.rule });
    throw redirect(303, '/');
  }

  // The rights THIS album's owning associations give the viewer: the controls match its routes.
  return {
    album,
    seo,
    shareToken: null as string | null,
    albumRights: albumRightsOf(user, album.id),
  };
};
