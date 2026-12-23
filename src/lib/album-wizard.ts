/**
 * The state and the rules of the album creation wizard, with no DOM in them so a test can drive
 * every case. The component (`AlbumWizard.svelte`) only renders this and forwards the user's
 * choices; the server (`POST /api/albums`) re-checks the same rules, so a client that skips this
 * module cannot do more than the wizard allows.
 *
 * Decisions (docs/wiki/governance.md, "One visibility question"):
 * - ONE question, three answers: everyone signed in (`authenticated`), whoever holds the link
 *   (`unlisted`), or A SELECTION (`private` plus rows). A new album starts on an EMPTY selection:
 *   private, only the owning associations. The summary says so in words before the creation;
 * - the selection is rows, each opening on its own (OR between rows): a campus, a whole formation,
 *   a whole promo, a formation AND promo pair, a named person (`#lib/album-selection.ts`);
 * - `authenticated` and `unlisted` need `publish_outside` in at least one chosen association where the
 *   creator is a member (the owners are ORed by the server, `mayActOnAlbum`);
 * - the ASSOCIATIONS field (S7 co-ownership): the album may belong to several, all equal. Any existing
 *   association may be added; at least one must be one the creator manages albums in (else they
 *   could not edit what they made). It defaults to the first of those;
 * - a campus row is wider than the rest, so it needs `publish_outside` like `authenticated` and
 *   `unlisted` do, and only applies to a private album (the route refuses it with
 *   `campus_needs_publish` otherwise). `POST /api/albums` refuses grants on a non-private album
 *   (`grants_need_private`), so a client that skips this module cannot create them either.
 */
import { m } from '#lib/paraglide/messages.js';
import { campusName, type Campus } from '#lib/campus.ts';
import { grantRule } from '#lib/album-rule.ts';
import {
  emptySelection,
  selectionRowCount,
  selectionToGrants,
  withCampusToggled,
  type AlbumSelection,
} from '#lib/album-selection.ts';
import { toggleOwner, ownerNames, type OwnerChoice } from '#lib/album-owner-field.ts';

/** The three visibilities an album can be born with. */
/** `private` is the answer "a selection" (possibly empty: only the owners). */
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
  /** The rows of "a selection"; empty = only the owning associations. Sent only on a private album. */
  selection: AlbumSelection;
  /** Shown in the gallery's list (`albums.visible`), independent of who may open it. */
  listed: boolean;
}

/** What the wizard says is wrong with a step, as a code the component turns into a sentence. */
export type WizardProblem = 'name_required' | 'owner_not_yours';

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

/** The visible steps: the associations step exists only when there is more than one to choose from. */
export function wizardSteps(catalogue: readonly OwnerChoice[]): WizardStepId[] {
  return catalogue.length > 1 ? ['info', 'owner', 'who', 'summary'] : ['info', 'who', 'summary'];
}

/**
 * The state a new wizard starts from: PRIVATE with an EMPTY selection (only the owning
 * association), owned by the first association offered (the creator's own).
 */
export function initialWizardState(input: {
  today: Date;
  associations: readonly WizardAssociation[];
}): WizardState {
  return {
    name: '',
    date: toDateInputValue(input.today),
    location: '',
    associationIds: input.associations[0] ? [input.associations[0].id] : [],
    visibility: 'private',
    selection: emptySelection(),
    listed: true,
  };
}

/** Change the album date. */
export function withDate(state: WizardState, date: string): WizardState {
  return { ...state, date };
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
    selection: rights.canPublishOutside ? state.selection : { ...state.selection, campuses: [] },
  };
  return next.visibility !== 'private' && !rights.canPublishOutside
    ? { ...next, visibility: 'private' }
    : next;
}

/** Toggle a campus in the selection (everyone of that campus). */
export function withCampusAccess(state: WizardState, campus: Campus): WizardState {
  return { ...state, selection: withCampusToggled(state.selection, campus) };
}

/** One entry of the visibility picker: whether it may be chosen, and why not. */
export interface VisibilityChoice {
  value: WizardVisibility;
  enabled: boolean;
  /** Set when disabled: the component shows the sentence explaining it. */
  disabledReason: 'publish_outside' | null;
}

/**
 * The three answers of the visibility question, in the order they are asked (everyone signed in,
 * the link, a selection). A selection is always open; `authenticated` and `unlisted` need
 * `publish_outside` (the same right the server asks), so without it they stay on screen but
 * disabled, with a reason, rather than vanishing. An album that ALREADY has one (`saved`, the
 * editor) keeps it selectable: a plain save must not be refused.
 */
export function visibilityChoices(
  association: Pick<OwnerRights, 'canPublishOutside'> | null,
  saved: string | null = null
): VisibilityChoice[] {
  const canPublish = association?.canPublishOutside === true;
  return (['authenticated', 'unlisted', 'private'] as const).map((value) => {
    const enabled = value === 'private' || canPublish || value === saved;
    return { value, enabled, disabledReason: enabled ? null : 'publish_outside' };
  });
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
  return null;
}

/** Who, beyond the owning association's team, will be able to open the album. */
export type WizardAudience =
  | { kind: 'association_only' }
  | { kind: 'authenticated' }
  | { kind: 'unlisted' }
  | { kind: 'selection'; selection: AlbumSelection };

/** {@link WizardAudience} of a state. */
export function audienceOf(state: WizardState): WizardAudience {
  if (state.visibility === 'authenticated') return { kind: 'authenticated' };
  if (state.visibility === 'unlisted') return { kind: 'unlisted' };
  if (selectionRowCount(state.selection) === 0) return { kind: 'association_only' };
  return { kind: 'selection', selection: state.selection };
}

/** The part of the signed-in creator the album rule reads. */
export interface WizardCreator {
  id_user: string;
  formation?: string | null;
  promo?: number | null;
  campus?: string | null;
}

/**
 * Will the creator be able to OPEN the album they are about to create? Asked of THE album rule
 * (`grantRule`, the pure half of `explainAlbumAccess`), in the order of the code: a member holding
 * `see_all` in the owning association (staff) opens ANY album, whatever its visibility; otherwise
 * everyone signed in opens an `authenticated` album; an `unlisted` album opens with its link,
 * which a creator without `see_all` is not carrying (false); a private one opens when a row matches
 * (named, formation, promo, pair or campus). A creator holding `manage_albums` without `see_all` can
 * therefore create an album they cannot open, and the wizard says so (and does not send them to its
 * page afterwards).
 */
export function creatorMayOpen(
  state: WizardState,
  creator: WizardCreator | null,
  canSeeAll: boolean
): boolean {
  if (canSeeAll) return true;
  if (state.visibility === 'authenticated') return true;
  if (state.visibility === 'unlisted' || !creator) return false;
  return grantRule(creator, 'private', false, selectionToGrants(state.selection)).allowed;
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
    case 'selection': {
      const sel = audience.selection;
      if (sel.pairs.length > 0) {
        lines.push(
          m.wz_sum_pairs({
            pairs: sel.pairs
              .map((p) => m.sel_row_pair({ formation: p.formation, promo: p.promo }))
              .join(', '),
          })
        );
      }
      if (sel.formations.length > 0) {
        lines.push(m.wz_sum_formations({ formations: sel.formations.join(', ') }));
      }
      if (sel.promos.length > 0) {
        lines.push(m.wz_sum_promos({ promos: sel.promos.join(', ') }));
      }
      if (sel.users.length > 0) {
        lines.push(m.vis_who_named({ users: sel.users.length }));
      }
      if (sel.campuses.length > 0) {
        lines.push(
          m.wz_sum_campus_access({ campuses: sel.campuses.map((c) => campusName(c)).join(', ') })
        );
      }
      break;
    }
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
  return {
    albumName: state.name.trim(),
    date: state.date || null,
    location: state.location.trim() || null,
    visibility: state.visibility,
    visible: state.listed,
    // Rows only mean something on a private album (a selection): the others carry none.
    selection: isPrivate ? state.selection : emptySelection(),
    ...(state.associationIds.length > 0 ? { associationIds: [...state.associationIds] } : {}),
  };
}
