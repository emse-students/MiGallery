/** The six rights a member carries, as the column names of `association_members`. */
export const MEMBER_RIGHTS = [
  'can_upload',
  'can_manage_albums',
  'can_publish_outside',
  'can_moderate',
  'can_manage_members',
  'can_see_all',
] as const;

export type MemberRight = (typeof MEMBER_RIGHTS)[number];
export type MemberRights = Record<MemberRight, 0 | 1>;
