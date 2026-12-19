/**
 * The wizard's campus rules: the label (at least one, default from the association's campus,
 * grants nothing) and the explicit opening to a whole campus (private only, publish_outside).
 */
import { describe, it, expect } from 'vitest';
import {
  audienceOf,
  campusAccessChoice,
  campusLabelLine,
  creationErrorMessage,
  creationPayload,
  creatorMayOpen,
  withAssociationOnly,
  initialWizardState,
  stepProblem,
  summaryLines,
  withAssociation,
  withCampusAccess,
  withCampusLabel,
  type WizardAssociation,
} from '#lib/album-wizard.ts';

const SE_ASSO: WizardAssociation = {
  id: 'mitv',
  name: 'MiTV',
  canPublishOutside: true,
  canSeeAll: true,
  defaultCampus: 'saint-etienne',
};
const GA_ASSO: WizardAssociation = {
  id: 'miprod',
  name: 'MiProd',
  canPublishOutside: false,
  canSeeAll: false,
  defaultCampus: 'gardanne',
};
const TODAY = new Date('2026-12-18T10:00:00');
const fresh = (associations = [SE_ASSO, GA_ASSO]) =>
  initialWizardState({ today: TODAY, formations: ['ICM'], associations });

describe('the campus label', () => {
  it('defaults to the first association campus, Saint-Etienne when it names none', () => {
    expect(fresh().campuses).toEqual(['saint-etienne']);
    expect(fresh([GA_ASSO]).campuses).toEqual(['gardanne']);
    expect(fresh([{ ...SE_ASSO, defaultCampus: undefined }]).campuses).toEqual(['saint-etienne']);
    expect(fresh([]).campuses).toEqual(['saint-etienne']);
  });

  it('follows the chosen association until the creator picks one by hand', () => {
    expect(withAssociation(fresh(), 'miprod', [SE_ASSO, GA_ASSO]).campuses).toEqual(['gardanne']);
    const edited = withCampusLabel(fresh(), 'gardanne');
    expect(edited.campuses).toEqual(['saint-etienne', 'gardanne']);
    expect(withAssociation(edited, 'miprod', [SE_ASSO, GA_ASSO]).campuses).toEqual([
      'saint-etienne',
      'gardanne',
    ]);
  });

  it('may carry both campuses, but never none: the info step blocks', () => {
    const both = withCampusLabel(fresh(), 'gardanne');
    expect(stepProblem('info', { ...both, name: 'Gala' })).toBeNull();
    const none = withCampusLabel(fresh(), 'saint-etienne');
    expect(none.campuses).toEqual([]);
    expect(stepProblem('info', { ...none, name: 'Gala' })).toBe('campus_required');
    // the name is asked first
    expect(stepProblem('info', none)).toBe('name_required');
    expect(() => creationPayload({ ...none, name: 'Gala' })).toThrow(/campus_required/);
  });

  it('is posted as a label and grants nothing: no campus access, no audience', () => {
    const state = {
      ...withAssociationOnly(withCampusLabel(fresh(), 'gardanne')),
      name: 'Gala',
    };
    const body = creationPayload(state);
    expect(body).toMatchObject({ campuses: ['saint-etienne', 'gardanne'], campusAccess: [] });
    expect(audienceOf(state)).toEqual({ kind: 'association_only' });
    expect(campusLabelLine(state)).toMatch(/Saint-Étienne, Gardanne/);
  });
});

describe('the opening to a whole campus', () => {
  it('is an explicit choice: off by default, posted only when chosen on a private album', () => {
    const base = { ...fresh(), name: 'Gala' };
    expect(creationPayload(base)).toMatchObject({ campusAccess: [] });
    const open = withCampusAccess(base, 'gardanne');
    expect(creationPayload(open)).toMatchObject({ campusAccess: ['gardanne'] });
    // switching a campus back off
    expect(withCampusAccess(open, 'gardanne').campusAccess).toEqual([]);
    // never sent beyond private (the route would refuse it)
    expect(creationPayload({ ...open, visibility: 'authenticated' })).toMatchObject({
      campusAccess: [],
    });
  });

  it('is gated like publishing beyond the association: shown disabled, with its reason', () => {
    expect(campusAccessChoice(SE_ASSO, { visibility: 'private' })).toEqual({
      enabled: true,
      disabledReason: null,
    });
    expect(campusAccessChoice(GA_ASSO, { visibility: 'private' })).toEqual({
      enabled: false,
      disabledReason: 'publish_outside',
    });
    expect(campusAccessChoice(null, { visibility: 'private' }).enabled).toBe(false);
    // on a non-private album it is off, without blaming the right
    expect(campusAccessChoice(SE_ASSO, { visibility: 'unlisted' })).toEqual({
      enabled: false,
      disabledReason: null,
    });
  });

  it('changing to an association that cannot publish closes it again', () => {
    const open = withCampusAccess(fresh(), 'gardanne');
    expect(withAssociation(open, 'miprod', [SE_ASSO, GA_ASSO]).campusAccess).toEqual([]);
    expect(withAssociation(open, 'mitv', [SE_ASSO, GA_ASSO]).campusAccess).toEqual(['gardanne']);
  });

  it('shows in the audience and the summary, in words', () => {
    const open = withCampusAccess(withCampusAccess(fresh(), 'saint-etienne'), 'gardanne');
    expect(audienceOf(open)).toMatchObject({
      kind: 'private',
      campuses: ['saint-etienne', 'gardanne'],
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

  it('words the three campus refusal codes', () => {
    expect(creationErrorMessage({ error: 'campus_needs_publish' })).toMatch(/publier/);
    expect(creationErrorMessage({ error: 'campus_invalid' })).toBeTruthy();
    expect(creationErrorMessage({ error: 'campus_label_required' })).toBeTruthy();
  });
});
