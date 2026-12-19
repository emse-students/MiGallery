/**
 * THE WORDS OF AN ASSOCIATION RIGHT, in ONE place: both member tables (the platform admin's and the
 * manager's "Mon association") name a right and say what it allows through these two maps. A `Record`
 * over `MemberRight`, so a seventh right is a compile error here and not a pill without a name.
 */
import type { MemberRight } from '#lib/association-rights.ts';
import { m } from '#lib/paraglide/messages.js';

/** The short name of each right (the pill's text). */
export const RIGHT_LABEL: Record<MemberRight, () => string> = {
  can_upload: () => m.assoc_right_can_upload(),
  can_manage_albums: () => m.assoc_right_can_manage_albums(),
  can_publish_outside: () => m.assoc_right_can_publish_outside(),
  can_moderate: () => m.assoc_right_can_moderate(),
  can_manage_members: () => m.assoc_right_can_manage_members(),
  can_see_all: () => m.assoc_right_can_see_all(),
};

/** What each right allows, in plain words (the pill's tooltip). */
export const RIGHT_HELP: Record<MemberRight, () => string> = {
  can_upload: () => m.myassoc_right_can_upload_help(),
  can_manage_albums: () => m.myassoc_right_can_manage_albums_help(),
  can_publish_outside: () => m.myassoc_right_can_publish_outside_help(),
  can_moderate: () => m.myassoc_right_can_moderate_help(),
  can_manage_members: () => m.myassoc_right_can_manage_members_help(),
  can_see_all: () => m.myassoc_right_can_see_all_help(),
};
