/**
 * The wizard's campus rules: the explicit opening to a whole campus (private only, publish_outside).
 * The campus LABEL is retired (`user_version` 10): the wizard posts no `campuses` any more.
 */
import { describe, it, expect } from 'vitest';
import {
  audienceOf,
  creationErrorMessage,
  creationPayload,
  creatorMayOpen,
  initialWizardState,
  stepProblem,
  summaryLines,
  withOwnerToggled,
  withCampusAccess,
  type WizardAssociation,
} from '#lib/album-wizard.ts';

const SE_ASSO: WizardAssociation = {
  id: 'mitv',
  name: 'MiTV',
  canPublishOutside: true,
  canSeeAll: true,
};
const GA_ASSO: WizardAssociation = {
  id: 'miprod',
  name: 'MiProd',
  canPublishOutside: false,
  canSeeAll: false,
};
const TODAY = new Date('2026-12-18T10:00:00');
const fresh = (associations = [SE_ASSO, GA_ASSO]) =>
  initialWizardState({ today: TODAY, associations });

describe('the retired campus label', () => {
  it('is never posted and has no state: grants nothing, asks nothing', () => {
    const state = { ...fresh(), name: 'Gala' };
    const body = creationPayload(state);
    expect(body).not.toHaveProperty('campuses');
    expect(body).toMatchObject({ selection: { campuses: [] } });
    expect(state).not.toHaveProperty('campuses');
    expect(audienceOf(state)).toEqual({ kind: 'association_only' });
    // the info step asks a name and nothing else
    expect(stepProblem('info', state)).toBeNull();
    expect(stepProblem('info', { ...state, name: ' ' })).toBe('name_required');
  });
});

describe('the opening to a whole campus', () => {
  it('is an explicit choice: off by default, posted only when chosen on a private album', () => {
    const base = { ...fresh(), name: 'Gala' };
    expect(creationPayload(base)).toMatchObject({ selection: { campuses: [] } });
    const open = withCampusAccess(base, 'gardanne');
    expect(creationPayload(open)).toMatchObject({ selection: { campuses: ['gardanne'] } });
    // switching a campus back off
    expect(withCampusAccess(open, 'gardanne').selection.campuses).toEqual([]);
    // never sent beyond private (the route would refuse it)
    expect(creationPayload({ ...open, visibility: 'authenticated' })).toMatchObject({
      selection: { campuses: [] },
    });
  });

  it('leaving only an association that cannot publish closes it again', () => {
    const open = withCampusAccess(fresh(), 'gardanne');
    const offered = [SE_ASSO, GA_ASSO];
    // MiProd added beside MiTV: MiTV still publishes, the opening stays
    const both = withOwnerToggled(open, 'miprod', offered);
    expect(both.selection.campuses).toEqual(['gardanne']);
    // MiTV unticked: only MiProd is left, which cannot publish, so the opening closes
    expect(withOwnerToggled(both, 'mitv', offered).selection.campuses).toEqual([]);
  });

  it('shows in the audience and the summary, in words', () => {
    const open = withCampusAccess(withCampusAccess(fresh(), 'saint-etienne'), 'gardanne');
    expect(audienceOf(open)).toMatchObject({
      kind: 'selection',
      selection: { campuses: ['saint-etienne', 'gardanne'] },
    });
    expect(summaryLines(open, 'MiTV').join('|')).toContain('Saint-Étienne, Gardanne');
    // and not "nobody": a campus is somebody
    expect(summaryLines(open, 'MiTV').join('|')).not.toMatch(/Personne en dehors/);
  });

  it('counts toward the creator opening their own album, by their campus; none opens nothing', () => {
    const open = withCampusAccess(fresh(), 'gardanne');
    const creator = { id_user: 'c', formation: null, promo: null, campus: 'gardanne' };
    expect(creatorMayOpen(open, creator, false)).toBe(true);
    expect(creatorMayOpen(open, { ...creator, campus: 'saint-etienne' }, false)).toBe(false);
    expect(creatorMayOpen(open, { ...creator, campus: null }, false)).toBe(false);
  });

  it('words the campus refusal codes', () => {
    expect(creationErrorMessage({ error: 'campus_needs_publish' })).toMatch(/publier/);
    expect(creationErrorMessage({ error: 'campus_invalid' })).toBeTruthy();
  });
});
