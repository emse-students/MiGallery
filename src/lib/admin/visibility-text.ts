import { m } from '#lib/paraglide/messages.js';
import type { AlbumAccessRule } from '#lib/albums.ts';

/** The facts {@link describeAlbumReach} reads (a subset of the server's `VisibilityRow`). */
export interface ReachFacts {
  visibility: 'private' | 'authenticated' | 'unlisted';
  liveLinks: number;
  legacyLink: boolean;
  namedUsers: number;
  namedFormations: number;
  namedPromos: number;
  /** Formation AND promo rows (`pair`). Absent reads as none. */
  namedPairs?: number;
  /** Campuses the album is opened to (a campus grant). Absent reads as none. */
  namedCampuses?: number;
}

export interface AlbumReach {
  /** Who can open the album, in one plain sentence. */
  who: string;
  /** What deserves a look: an old link still open, an unlisted album with no link. */
  flags: string[];
}

/** Who may open an album, in plain words, and what to check about it. Pure. */
export function describeAlbumReach(row: ReachFacts, locale = 'fr'): AlbumReach {
  const o = { locale } as never;
  const flags: string[] = [];
  let who: string;
  const named =
    row.namedUsers > 0 ||
    row.namedFormations > 0 ||
    row.namedPromos > 0 ||
    (row.namedPairs ?? 0) > 0
      ? m.vis_who_named({ users: row.namedUsers }, o)
      : '';
  if (row.visibility === 'authenticated') {
    who = m.vis_who_authenticated({}, o);
  } else if (row.visibility === 'unlisted') {
    who = m.vis_who_unlisted({}, o);
    if (row.legacyLink) {
      flags.push(m.vis_flag_legacy({}, o));
    }
    if (row.liveLinks === 0 && !row.legacyLink) {
      flags.push(m.vis_flag_no_link({}, o));
    }
  } else {
    who = m.vis_who_private({}, o);
  }
  if (named && row.visibility !== 'authenticated') {
    who = `${who} ${named}`;
  }
  if ((row.namedCampuses ?? 0) > 0 && row.visibility !== 'authenticated') {
    who = `${who} ${m.vis_who_campus({}, o)}`;
  }
  return { who, flags };
}

/** The words for the rule that answered "may this member open this album" (`explainAlbumAccess`). */
export function ruleText(rule: AlbumAccessRule, locale = 'fr'): string {
  const o = { locale } as never;
  switch (rule) {
    case 'share_token':
      return m.vis_rule_share_token({}, o);
    case 'legacy_link':
      return m.vis_rule_legacy_link({}, o);
    case 'legacy_listed':
      return m.vis_rule_legacy_listed({}, o);
    case 'staff':
      return m.vis_rule_staff({}, o);
    case 'user_grant':
      return m.vis_rule_user_grant({}, o);
    case 'formation_and_promo':
      return m.vis_rule_formation_and_promo({}, o);
    case 'formation_grant':
      return m.vis_rule_formation_grant({}, o);
    case 'promo_grant':
      return m.vis_rule_promo_grant({}, o);
    case 'campus_grant':
      return m.vis_rule_campus_grant({}, o);
    case 'authenticated':
      return m.vis_rule_authenticated({}, o);
    case 'denied_anonymous':
      return m.vis_rule_denied_anonymous({}, o);
    case 'denied_link_required':
      return m.vis_rule_denied_link_required({}, o);
    case 'denied_no_grant':
      return m.vis_rule_denied_no_grant({}, o);
  }
}
