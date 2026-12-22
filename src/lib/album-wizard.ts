/**
 * The state and the rules of the album creation wizard, with no DOM in them so a test can drive
 * every case. The component (`AlbumWizard.svelte`) only renders this and forwards the user's
 * choices; the server (`POST /api/albums`) re-checks the same rules, so a client that skips this
 * module cannot do more than the wizard allows.
 *
 * Decisions (docs/wiki/governance.md, "The album creation wizard"):
 * - a new album is PRIVATE; it is opened to the promos on campus at the album's date, in EVERY
 *   formation the app knows, because the album rule needs a formation AND a promo grant (one
 *   alone opens nothing);
 * - `authenticated` and `unlisted` need `publish_outside` in at least one chosen association where the
 *   creator is a member (the owners are ORed by the server, `mayActOnAlbum`);
 * - the ASSOCIATIONS field (S7 co-ownership): the album may belong to several, all equal. Any existing
 *   association may be added; at least one must be one the creator manages albums in (else they
 *   could not edit what they made). It defaults to the first of those;
 * - the wizard never builds an album whose grants open it to nobody BY ACCIDENT: half a pair
 *   (promos without formations, or the reverse) blocks the step, and "only the association" is
 *   an explicit choice the summary names. `POST /api/albums` refuses the same two things with a
 *   code (`grants_half_pair`, `grants_need_private`), so a client that skips this module cannot
 *   create them either. The EDIT route does not hold that rule: it is unchanged;
 * - opening the album to a whole CAMPUS is an explicit choice that is wider than the promos, so it
 *   needs `publish_outside` like `authenticated` and `unlisted` do, and only applies to a private
 *   album (the route refuses it with `campus_needs_publish` otherwise). The campus LABEL is retired.
 */
import { m } from '#lib/paraglide/messages.js';
import { getDefaultPromos, parseAlbumDate } from '#lib/promo-utils.ts';
import { CAMPUSES, campusName, type Campus } from '#lib/campus.ts';
import { toggleOwner, ownerNames, type OwnerChoice } from '#lib/album-owner-field.ts';

/** The three visibilities an album can be born with. */
export type WizardVisibility = 'private' | 'authenticated' | 'unlisted';

/** The steps, in order. `owner` is skipped when only one association exists. */
export type WizardStepId = 'info' | 'owner' | 'who' | 'summary';

/** An association the creator may own the new album, as `GET /api/albums/permissions/options` says. */
export interface WizardAssociation {
  id: string;
  name: string;
  canPublishOutside: boolean;
  /** The creator holds `see_all` there: they open every album the association owns. */
  canSeeAll: boolean;
}

/** Everything the wizard collects before it creates the album. */
export interface WizardState {
  name: string;
  /** `YYYY-MM-DD`, as a date input holds it; empty means undated. */
  date: string;
  location: string;
  /** The owning associations, all equal; the first is the one the creator started from. */
  associationIds: string[];
  visibility: WizardVisibility;
  formations: string[];
  promos: number[];
  userIds: string[];
  /** Campuses the album is OPENED to (everyone of that campus): private only, needs publish_outside. */
  campusAccess: Campus[];
  /**
   * The creator changed formations or promos by hand: from then on a change of the album date no
   * longer recomputes the promos (it would overwrite a deliberate choice).
   */
  groupsEdited: boolean;
}

/** What the wizard says is wrong with a step, as a code the component turns into a sentence. */
export type WizardProblem =
  | 'name_required'
  | 'owner_not_yours'
  | 'promos_without_formation'
  | 'formations_without_promo';

/** Today as a date input value (local time). */
export function toDateInputValue(day: Date): string {
  const y = day.getFullYear();
  const mo = String(day.getMonth() + 1).padStart(2, '0');
  const d = String(day.getDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

/**
 * The formations the app knows, trimmed and without duplicates that differ only by case (the
 * album rule compares them lower-cased, so `ICM` and `icm` are one formation). The first spelling
 * wins, the order is kept.
 */
export function uniqueFormations(formations: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of formations) {
    const f = String(raw ?? '').trim();
    const key = f.toLowerCase();
    if (f && !seen.has(key)) {
      seen.add(key);
      out.push(f);
    }
  }
  return out;
}

/**
 * THE rule of "the promos currently at school": the promos on campus at the album's date. A promo
 * is named after the year its class arrived and the school year flips on 15 August
 * (`promo-utils.ts`), so from 2026-08-15 to 2027-08-14 these are 2023, 2024, 2025 and 2026. It
 * follows the ALBUM date, not the day the form is filled: an album about last year's gala is
 * opened to the class that was there. An empty or invalid date reads as today.
 */
export function promosOnCampus(dateValue: string): number[] {
  return getDefaultPromos(parseAlbumDate(dateValue));
}

/** The visible steps: the associations step exists only when there is more than one to choose from. */
export function wizardSteps(catalogue: readonly OwnerChoice[]): WizardStepId[] {
  return catalogue.length > 1 ? ['info', 'owner', 'who', 'summary'] : ['info', 'who', 'summary'];
}

/**
 * The state a new wizard starts from: private, opened to the promos on campus at `today`, in every
 * known formation, no named member, owned by the first association offered (the creator's own).
 */
export function initialWizardState(input: {
  today: Date;
  formations: readonly string[];
  associations: readonly WizardAssociation[];
}): WizardState {
  const date = toDateInputValue(input.today);
  return {
    name: '',
    date,
    location: '',
    associationIds: input.associations[0] ? [input.associations[0].id] : [],
    visibility: 'private',
    formations: uniqueFormations(input.formations),
    promos: promosOnCampus(date),
    userIds: [],
    campusAccess: [],
    groupsEdited: false,
  };
}

/** Change the album date; the promos follow it unless the creator chose them by hand. */
export function withDate(state: WizardState, date: string): WizardState {
  return {
    ...state,
    date,
    promos: state.groupsEdited ? state.promos : promosOnCampus(date),
  };
}

/** Put back the default opening: the promos on campus at the date, every known formation. */
export function withCurrentPromos(state: WizardState, knownFormations: readonly string[]) {
  return {
    ...state,
    formations: uniqueFormations(knownFormations),
    promos: promosOnCampus(state.date),
    groupsEdited: false,
  };
}

/** Close the album to the association alone, on purpose: no formation, no promo, no named member. */
export function withAssociationOnly(state: WizardState): WizardState {
  return { ...state, formations: [], promos: [], userIds: [], groupsEdited: true };
}

/** What the creator holds across the chosen owners (ORed, as `mayActOnAlbum` does). */
export interface OwnerRights {
  canPublishOutside: boolean;
  canSeeAll: boolean;
  /** At least one chosen association is one the creator manages albums in. */
  manages: boolean;
}

/** The creator's rights over the chosen owners; `offered` are the associations they manage albums in. */
export function ownerRights(
  associationIds: readonly string[],
  offered: readonly WizardAssociation[]
): OwnerRights {
  const mine = offered.filter((a) => associationIds.includes(a.id));
  return {
    canPublishOutside: mine.some((a) => a.canPublishOutside),
    canSeeAll: mine.some((a) => a.canSeeAll),
    manages: mine.length > 0,
  };
}

/**
 * Tick or untick an owning association (never the last one). What the creator can no longer do
 * with the new set falls back: a non-private visibility goes back to private, and a campus opening
 * is closed, when no chosen association grants `publish_outside`.
 */
export function withOwnerToggled(
  state: WizardState,
  id: string,
  offered: readonly WizardAssociation[]
): WizardState {
  const associationIds = toggleOwner(state.associationIds, id);
  const rights = ownerRights(associationIds, offered);
  const next: WizardState = {
    ...state,
    associationIds,
    campusAccess: rights.canPublishOutside ? state.campusAccess : [],
  };
  return next.visibility !== 'private' && !rights.canPublishOutside
    ? { ...next, visibility: 'private' }
    : next;
}

/** Toggle a campus in the album's OPENING (everyone of that campus). */
export function withCampusAccess(state: WizardState, campus: Campus): WizardState {
  const has = state.campusAccess.includes(campus);
  const next = has
    ? state.campusAccess.filter((c) => c !== campus)
    : [...state.campusAccess, campus];
  return { ...state, campusAccess: CAMPUSES.filter((c) => next.includes(c)) };
}

/**
 * May the creator open the album to a whole campus in `association`? Only on a private album (the
 * grant means nothing elsewhere) and with `publish_outside` there. The component shows the choice
 * disabled with `disabledReason` instead of hiding it.
 */
export function campusAccessChoice(
  association: Pick<OwnerRights, 'canPublishOutside'> | null,
  state: Pick<WizardState, 'visibility'>
): { enabled: boolean; disabledReason: 'publish_outside' | null } {
  const canPublish = association?.canPublishOutside === true;
  return {
    enabled: canPublish && state.visibility === 'private',
    disabledReason: canPublish ? null : 'publish_outside',
  };
}

/** One entry of the visibility picker: whether it may be chosen, and why not. */
export interface VisibilityChoice {
  value: WizardVisibility;
  enabled: boolean;
  /** Set when disabled: the component shows the sentence explaining it. */
  disabledReason: 'publish_outside' | null;
}

/**
 * The visibility options for `association`. Private is always open; `authenticated` and `unlisted`
 * need `publish_outside` there (the same right the server asks), so without it they stay on
 * screen but disabled, with a reason, rather than vanishing.
 */
export function visibilityChoices(
  association: Pick<OwnerRights, 'canPublishOutside'> | null
): VisibilityChoice[] {
  const canPublish = association?.canPublishOutside === true;
  return (['private', 'authenticated', 'unlisted'] as const).map((value) => ({
    value,
    enabled: value === 'private' || canPublish,
    disabledReason: value === 'private' || canPublish ? null : 'publish_outside',
  }));
}

/** The pair of grants is half-filled: it would open the album to nobody, which nobody asked for. */
export function groupsProblem(state: WizardState): WizardProblem | null {
  if (state.visibility !== 'private') {
    return null;
  }
  if (state.promos.length > 0 && state.formations.length === 0) {
    return 'promos_without_formation';
  }
  if (state.formations.length > 0 && state.promos.length === 0) {
    return 'formations_without_promo';
  }
  return null;
}

/** What blocks leaving `step`, or null when the creator may go on. */
export function stepProblem(
  step: WizardStepId,
  state: WizardState,
  offered: readonly WizardAssociation[] | null = null
): WizardProblem | null {
  if (step === 'info') {
    return state.name.trim() ? null : 'name_required';
  }
  if (step === 'owner') {
    // Only checkable when the offered list is known (the component passes it; the payload check has it too).
    return offered === null || ownerRights(state.associationIds, offered).manages
      ? null
      : 'owner_not_yours';
  }
  if (step === 'who') {
    return groupsProblem(state);
  }
  return null;
}

/** Who, beyond the owning association's team, will be able to open the album. */
export type WizardAudience =
  | { kind: 'association_only' }
  | { kind: 'authenticated' }
  | { kind: 'unlisted' }
  | {
      kind: 'private';
      formations: string[];
      promos: number[];
      named: number;
      campuses: Campus[];
    };

/** {@link WizardAudience} of a state. A half-filled pair counts as no grant (the step blocks it first). */
export function audienceOf(state: WizardState): WizardAudience {
  if (state.visibility === 'authenticated') return { kind: 'authenticated' };
  if (state.visibility === 'unlisted') return { kind: 'unlisted' };
  const pair = state.formations.length > 0 && state.promos.length > 0;
  const named = state.userIds.length;
  const campuses = CAMPUSES.filter((c) => state.campusAccess.includes(c));
  if (!pair && named === 0 && campuses.length === 0) {
    return { kind: 'association_only' };
  }
  return {
    kind: 'private',
    formations: pair ? uniqueFormations(state.formations) : [],
    promos: pair ? [...state.promos].sort((a, b) => a - b) : [],
    named,
    campuses,
  };
}

/** The part of the signed-in creator the album rule reads. */
export interface WizardCreator {
  id_user: string;
  formation?: string | null;
  promo?: number | null;
  campus?: string | null;
}

/**
 * Will the creator be able to OPEN the album they are about to create? The album rule
 * (`explainAlbumAccess`) opens it to a member holding `see_all` in the owning association, to a
 * named member, to a formation AND promo that both match, and to everyone signed in when it is
 * `authenticated`; an `unlisted` album opens with its link, which the creator is not carrying.
 * A creator holding `manage_albums` without `see_all` can therefore create an album they cannot
 * open, and the wizard says so (and does not send them to its page afterwards).
 */
export function creatorMayOpen(
  state: WizardState,
  creator: WizardCreator | null,
  canSeeAll: boolean
): boolean {
  if (canSeeAll) return true;
  if (state.visibility === 'authenticated') return true;
  if (state.visibility === 'unlisted' || !creator) return false;
  if (state.userIds.includes(creator.id_user)) return true;
  if (creator.campus && (state.campusAccess as string[]).includes(creator.campus)) return true;
  const formation = (creator.formation ?? '').trim().toLowerCase();
  return (
    formation !== '' &&
    typeof creator.promo === 'number' &&
    state.promos.includes(creator.promo) &&
    state.formations.some((f) => f.trim().toLowerCase() === formation)
  );
}

/** The sentence key of a refusal of `POST /api/albums`, by the code it carries (never by its text). */
export function creationErrorMessage(body: unknown): string {
  const code =
    typeof body === 'object' && body !== null && 'error' in body
      ? String((body as { error: unknown }).error)
      : '';
  switch (code) {
    case 'grants_need_private':
      return m.wz_err_grants_need_private();
    case 'grants_half_pair':
      return m.wz_err_grants_half_pair();
    case 'owner_cannot_publish':
      return m.wz_err_cannot_publish();
    case 'campus_needs_publish':
      return m.wz_err_campus_needs_publish();
    case 'campus_invalid':
      return m.wz_err_campus_invalid();
    case 'owner_last':
      return m.wz_err_owner_last();
    case 'owner_no_right':
    case 'owner_not_offered':
    case 'owner_unknown':
    case 'owner_invalid':
      return m.wz_error_owner();
    default:
      return m.am_create_error();
  }
}

/**
 * The summary, in plain words, of who will be able to see the album: the team that always can, then
 * each opening. It reuses the wording of the admin visibility audit (`vis_who_*`) for the cases
 * that audit already states, so the wizard and the audit say the same thing.
 */
export function summaryLines(
  state: WizardState,
  associationName: string,
  creatorCannotOpen = false
): string[] {
  const lines = [m.wz_sum_team({ association: associationName })];
  const audience = audienceOf(state);
  switch (audience.kind) {
    case 'association_only':
      lines.push(m.wz_sum_nobody());
      break;
    case 'authenticated':
      lines.push(m.vis_who_authenticated());
      break;
    case 'unlisted':
      lines.push(m.vis_who_unlisted(), m.wz_sum_unlisted_link());
      break;
    case 'private':
      if (audience.formations.length > 0) {
        lines.push(
          m.wz_sum_groups({
            formations: audience.formations.join(', '),
            promos: audience.promos.join(', '),
          })
        );
      }
      if (audience.named > 0) {
        lines.push(m.vis_who_named({ users: audience.named }));
      }
      if (audience.campuses.length > 0) {
        lines.push(
          m.wz_sum_campus_access({
            campuses: audience.campuses.map((c) => campusName(c)).join(', '),
          })
        );
      }
      break;
  }
  if (creatorCannotOpen) {
    lines.push(m.wz_sum_creator_locked({ association: associationName }));
  }
  return lines;
}

/** The summary's "Associations: ..." fact: the owners, by name, in the order chosen. */
export function ownersLine(state: WizardState, catalogue: readonly OwnerChoice[]): string {
  return m.wz_sum_owner({ associations: ownerNames(catalogue, state.associationIds).join(', ') });
}

/** The body of `POST /api/albums` for a valid state. Throws on a state a step would have refused. */
export function creationPayload(
  state: WizardState,
  offered: readonly WizardAssociation[] | null = null
): Record<string, unknown> {
  const problem =
    stepProblem('info', state) ?? stepProblem('owner', state, offered) ?? stepProblem('who', state);
  if (problem) {
    throw new Error(`album wizard state is not valid: ${problem}`);
  }
  const isPrivate = state.visibility === 'private';
  const pair = state.formations.length > 0 && state.promos.length > 0;
  return {
    albumName: state.name.trim(),
    date: state.date || null,
    location: state.location.trim() || null,
    visibility: state.visibility,
    visible: true,
    // Grants only mean something on a private album (AlbumModal shows them for private alone).
    formations: isPrivate && pair ? uniqueFormations(state.formations) : [],
    promos: isPrivate && pair ? [...state.promos] : [],
    allowedUsers: isPrivate ? [...state.userIds] : [],
    campusAccess: isPrivate ? [...state.campusAccess] : [],
    ...(state.associationIds.length > 0 ? { associationIds: [...state.associationIds] } : {}),
  };
}
