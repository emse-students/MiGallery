import { holdsRight } from '#lib/rights.ts';

/**
 * May this viewer use the /photos-cv page: a member holding `moderate` manages the album, a member
 * with face matching enrolled has CV portraits of their own. The ONE predicate behind the page's
 * own gate and the redirect of the system album's ordinary address.
 */
export function mayUsePhotoCvPage(
  user: { rights?: readonly string[] | null; face_enrolled?: boolean | null } | null | undefined
): boolean {
  if (!user) {
    return false;
  }
  return holdsRight(user.rights, 'moderate') || Boolean(user.face_enrolled);
}
