/**
 * Campus (docs/wiki/governance.md, "Campus"): the canonical ids and their normaliser, the claim
 * MiGallery reads at each sign-in (read, refreshed, NULL when absent, never guessed), and the
 * formation -> campus mapping the user_version 7 migration applies.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import {
  CAMPUSES,
  campusErrorMessage,
  campusName,
  campusesFromFormations,
  normaliseCampus,
  parseCampusList,
} from '#lib/campus.ts';
import { campusFromClaim } from '#lib/server/campus-claim.ts';
import { parseCampusFilter, campusesOwning } from '#lib/album-campus-filter.ts';

describe('the canonical campus ids', () => {
  it('are the two MiConnect emits, in the order the pickers list them', () => {
    expect([...CAMPUSES]).toEqual(['saint-etienne', 'gardanne']);
  });

  it('normaliser reads MiConnect values and an association city, never guesses', () => {
    expect(normaliseCampus('saint-etienne')).toBe('saint-etienne');
    expect(normaliseCampus('Saint-Etienne')).toBe('saint-etienne');
    expect(normaliseCampus('Saint-Étienne')).toBe('saint-etienne');
    expect(normaliseCampus(' St Etienne ')).toBe('saint-etienne');
    expect(normaliseCampus('GARDANNE')).toBe('gardanne');
    for (const other of ['Lyon', '', '   ', 'saint', 'gardanne-sud', null, undefined, 42, {}]) {
      expect(normaliseCampus(other)).toBeNull();
    }
  });

  it('a claim reads as a campus or as none; an unknown value is dropped', () => {
    expect(campusFromClaim('gardanne')).toBe('gardanne');
    expect(campusFromClaim(undefined)).toBeNull();
    expect(campusFromClaim(null)).toBeNull();
    expect(campusFromClaim('')).toBeNull();
    expect(campusFromClaim('atlantis')).toBeNull();
    expect(campusFromClaim(['gardanne'])).toBeNull();
  });

  it('names come from Paraglide in both languages', () => {
    expect(campusName('saint-etienne', 'fr')).toBe('Saint-Étienne');
    expect(campusName('gardanne', 'en')).toBe('Gardanne');
  });

  it('a list keeps canonical ids in the pickers order and refuses an unknown one', () => {
    expect(parseCampusList(['gardanne', 'saint-etienne', 'gardanne'])).toEqual([
      'saint-etienne',
      'gardanne',
    ]);
    expect(parseCampusList([])).toEqual([]);
    expect(parseCampusList(['gardanne', 'lyon'])).toBeNull();
    expect(parseCampusList('gardanne')).toBeNull();
  });

  it('words the campus refusal codes, and only those', () => {
    expect(campusErrorMessage({ error: 'campus_needs_publish' })).toMatch(/publier|publish/);
    expect(campusErrorMessage({ error: 'campus_invalid' })).toBeTruthy();
    expect(campusErrorMessage({ error: 'campus_label_required' })).toBeTruthy();
    expect(campusErrorMessage({ error: 'other' })).toBeNull();
    expect(campusErrorMessage(null)).toBeNull();
  });
});

describe('the formation -> campus mapping of the migration', () => {
  const map = (...f: string[]) => campusesFromFormations(f);

  it('ICM and FISA are Saint-Etienne, ISMIN is Gardanne, case and spaces ignored', () => {
    expect(map('ICM').campuses).toEqual(['saint-etienne']);
    expect(map('fisa').campuses).toEqual(['saint-etienne']);
    expect(map(' ICM ', 'FISA').campuses).toEqual(['saint-etienne']);
    expect(map('ISMIN').campuses).toEqual(['gardanne']);
    expect(map('ismin').unknown).toEqual([]);
  });

  it('both kinds -> both campuses, in the pickers order', () => {
    expect(map('ISMIN', 'ICM').campuses).toEqual(['saint-etienne', 'gardanne']);
  });

  it('no formation at all -> Saint-Etienne', () => {
    expect(map().campuses).toEqual(['saint-etienne']);
  });

  it('any other formation -> Saint-Etienne, and it is reported, not hidden', () => {
    expect(map('Master')).toEqual({ campuses: ['saint-etienne'], unknown: ['Master'] });
    // an unknown value next to ISMIN adds Saint-Etienne too (never a silent drop)
    expect(map('ISMIN', 'Autre')).toEqual({
      campuses: ['saint-etienne', 'gardanne'],
      unknown: ['Autre'],
    });
  });
});

describe('the campus filter of the album list', () => {
  it('spans only the campuses the listed albums carry', () => {
    expect(campusesOwning([['saint-etienne'], ['saint-etienne', 'gardanne'], []])).toEqual([
      'saint-etienne',
      'gardanne',
    ]);
    expect(campusesOwning([['gardanne']])).toEqual(['gardanne']);
  });

  it('exists only with two or more campuses, and ignores an unknown value', () => {
    const both = ['saint-etienne', 'gardanne'] as const;
    expect(parseCampusFilter('gardanne', both)).toBe('gardanne');
    expect(parseCampusFilter('gardanne', ['gardanne'])).toBeNull();
    expect(parseCampusFilter('lyon', both)).toBeNull();
    expect(parseCampusFilter(null, both)).toBeNull();
  });
});

describe('the sign-in mirror reads the campus claim', () => {
  let auth: typeof import('#lib/auth.ts');
  let users: typeof import('#lib/db/users.ts');
  let database: typeof import('#lib/db/database.ts');
  let dbDir: string;
  const SUB = 'campus-claim-subject';
  const login = (claims: Record<string, unknown>, custom: Record<string, unknown> = {}) =>
    auth.handleUserInDatabase({ sub: SUB, name: 'Camille', ...claims }, custom);

  beforeAll(async () => {
    dbDir = mkdtempSync(join(tmpdir(), 'migallery-campus-claim-'));
    process.env.DATABASE_PATH = join(dbDir, 'claim.db');
    process.env.BACKUP_DIR = join(dbDir, 'backups');
    auth = await import('#lib/auth.ts');
    users = await import('#lib/db/users.ts');
    database = await import('#lib/db/database.ts');
  });
  afterAll(() => {
    database.resetDatabase();
    removeTempDir(dbDir);
  });

  it('stores the campus of a first sign-in', () => {
    login({ campus: 'gardanne', promo: '2025', formation: 'ISMIN' });
    expect(users.getUserByCasId(SUB)?.campus).toBe('gardanne');
  });

  it('refreshes it at the next sign-in', () => {
    login({ campus: 'saint-etienne' });
    expect(users.getUserByCasId(SUB)?.campus).toBe('saint-etienne');
  });

  it('reads it from the id token claims when the userinfo does not carry it', () => {
    login({}, { campus: 'gardanne' });
    expect(users.getUserByCasId(SUB)?.campus).toBe('gardanne');
  });

  it('NULL when the claim is absent: the stored value is cleared, never kept', () => {
    login({ name: 'Camille' });
    expect(users.getUserByCasId(SUB)?.campus).toBeNull();
  });

  it('NULL for a value that is not a campus: never guessed', () => {
    login({ campus: 'saint-etienne' });
    login({ campus: 'atlantis' });
    expect(users.getUserByCasId(SUB)?.campus).toBeNull();
  });

  it('a new account with no claim starts with no campus, and the session carries it', () => {
    auth.handleUserInDatabase({ sub: 'campus-claim-none', name: 'Nobody' }, {});
    const row = users.getUserByCasId('campus-claim-none');
    expect(row?.campus).toBeNull();
    login({ campus: 'gardanne' });
    const fresh = users.getUserByCasId(SUB);
    expect(auth.toSessionUser(fresh as never).campus).toBe('gardanne');
  });
});
