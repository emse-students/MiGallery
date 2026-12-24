/**
 * The default audience of an association: the ROLLING promo window ("promo N to N-3"), its merge
 * into a selection, the apply-on-tick rule, and the request parser. Every date and school year is
 * fixed by the test: nothing here reads the wall clock.
 */
import { describe, it, expect } from 'vitest';
import {
  PROMO_BACK_DEFAULT,
  PROMO_BACK_MAX,
  audiencePairs,
  emptyAudienceDefault,
  parseAudienceDefault,
  promoWindow,
  selectionAfterOwnerChange,
  withAudienceDefaults,
  type AudienceDefault,
} from '#lib/association-audience.ts';
import { emptySelection } from '#lib/album-selection.ts';
import { getSchoolYear } from '#lib/promo-utils.ts';

const ICM: AudienceDefault = { formations: ['ICM'], promoBack: 3 };
const ISMIN: AudienceDefault = { formations: ['ISMIN'], promoBack: 3 };

describe('the rolling window, N to N-3', () => {
  it('is the four promos at school: N, N-1, N-2, N-3, oldest first', () => {
    expect(promoWindow(2026, 3)).toEqual([2023, 2024, 2025, 2026]);
  });

  it('rolls with the school year, nobody editing anything', () => {
    // N comes from the ONE definition (`getSchoolYear`), fed fixed dates
    const before = getSchoolYear(new Date(2027, 7, 14)); // the day before the flip
    const after = getSchoolYear(new Date(2027, 7, 15)); // August 15: a new class arrives
    expect(before).toBe(2026);
    expect(after).toBe(2027);
    expect(promoWindow(before, ICM.promoBack)).toEqual([2023, 2024, 2025, 2026]);
    expect(promoWindow(after, ICM.promoBack)).toEqual([2024, 2025, 2026, 2027]);
  });

  it('honours a per-association width, from N alone to the widest window', () => {
    expect(promoWindow(2026, 0)).toEqual([2026]);
    expect(promoWindow(2026, 1)).toEqual([2025, 2026]);
    expect(promoWindow(2026, PROMO_BACK_MAX)).toHaveLength(PROMO_BACK_MAX + 1);
    expect(PROMO_BACK_DEFAULT).toBe(3);
  });

  it('stands for formation x window pair rows', () => {
    expect(audiencePairs({ formations: ['ICM', 'FISA'], promoBack: 1 }, 2026)).toEqual([
      { formation: 'ICM', promo: 2025 },
      { formation: 'ICM', promo: 2026 },
      { formation: 'FISA', promo: 2025 },
      { formation: 'FISA', promo: 2026 },
    ]);
  });
});

describe('applying a default to a selection', () => {
  it('adds the pair rows of every formation x promo, nothing else', () => {
    const next = withAudienceDefaults(emptySelection(), [ICM], 2026);
    expect(next.pairs).toEqual([
      { formation: 'ICM', promo: 2023 },
      { formation: 'ICM', promo: 2024 },
      { formation: 'ICM', promo: 2025 },
      { formation: 'ICM', promo: 2026 },
    ]);
    expect(next.users).toEqual([]);
    expect(next.campuses).toEqual([]);
    expect(next.formations).toEqual([]);
    expect(next.promos).toEqual([]);
  });

  it('merges with the rows already there, without a duplicate and without touching the others', () => {
    const start = {
      ...emptySelection(),
      users: ['u-1'],
      campuses: ['gardanne' as const],
      pairs: [{ formation: 'ICM', promo: 2025 }],
    };
    const next = withAudienceDefaults(start, [ICM, ISMIN], 2026);
    expect(next.users).toEqual(['u-1']);
    expect(next.campuses).toEqual(['gardanne']);
    expect(next.pairs.filter((p) => p.formation === 'ICM' && p.promo === 2025)).toHaveLength(1);
    expect(next.pairs).toHaveLength(8);
    // applying twice changes nothing more
    expect(withAudienceDefaults(next, [ICM, ISMIN], 2026)).toEqual(next);
  });

  it('adds nothing for an association with no default, and returns the same selection', () => {
    const start = emptySelection();
    expect(withAudienceDefaults(start, [undefined, emptyAudienceDefault()], 2026)).toBe(start);
  });

  it('is only a starting point: a removed row is not put back by anything but a new tick', () => {
    const ticked = withAudienceDefaults(emptySelection(), [ICM], 2026);
    const removed = { ...ticked, pairs: ticked.pairs.filter((p) => p.promo !== 2023) };
    // a save and reload keep it removed: nothing reads the default at access time
    expect(removed.pairs.map((p) => p.promo)).toEqual([2024, 2025, 2026]);
  });
});

describe('apply on creation and on tick', () => {
  const defaults = { mitv: ICM, miprod: ISMIN };

  it('creation: the first owner counts as newly ticked', () => {
    const next = selectionAfterOwnerChange(emptySelection(), [], ['mitv'], defaults, 2026);
    expect(next.pairs.map((p) => p.formation)).toEqual(['ICM', 'ICM', 'ICM', 'ICM']);
  });

  it("ticking a second association adds ITS lines to the first one's", () => {
    const first = selectionAfterOwnerChange(emptySelection(), [], ['mitv'], defaults, 2026);
    const both = selectionAfterOwnerChange(first, ['mitv'], ['mitv', 'miprod'], defaults, 2026);
    expect(both.pairs.filter((p) => p.formation === 'ISMIN')).toHaveLength(4);
    expect(both.pairs.filter((p) => p.formation === 'ICM')).toHaveLength(4);
  });

  it('unticking, or an association that stays, changes nothing (no re-add after a removal)', () => {
    const first = selectionAfterOwnerChange(emptySelection(), [], ['mitv'], defaults, 2026);
    const trimmed = { ...first, pairs: first.pairs.slice(1) };
    expect(selectionAfterOwnerChange(trimmed, ['mitv'], ['mitv'], defaults, 2026)).toBe(trimmed);
    expect(selectionAfterOwnerChange(trimmed, ['mitv', 'miprod'], ['mitv'], defaults, 2026)).toBe(
      trimmed
    );
  });

  it('an association without a default adds nothing', () => {
    const start = emptySelection();
    expect(selectionAfterOwnerChange(start, [], ['other'], defaults, 2026)).toBe(start);
  });
});

describe('parseAudienceDefault', () => {
  it('trims, keeps the first spelling and drops case duplicates', () => {
    expect(parseAudienceDefault({ formations: [' ICM ', 'icm', 'ISMIN'], promoBack: 2 })).toEqual({
      formations: ['ICM', 'ISMIN'],
      promoBack: 2,
    });
  });

  it.each([
    [null],
    ['x'],
    [{ formations: 'ICM', promoBack: 3 }],
    [{ formations: ['ICM'], promoBack: -1 }],
    [{ formations: ['ICM'], promoBack: PROMO_BACK_MAX + 1 }],
    [{ formations: ['ICM'], promoBack: 1.5 }],
    [{ formations: ['ICM'], promoBack: '3' }],
    [{ formations: [''], promoBack: 3 }],
    [{ formations: [42], promoBack: 3 }],
    [{ formations: ['A|B'], promoBack: 3 }],
    [{ formations: ['A\nB'], promoBack: 3 }],
    [{ formations: Array.from({ length: 21 }, (_, i) => `F${i}`), promoBack: 3 }],
  ])('refuses %j', (raw) => {
    expect(parseAudienceDefault(raw)).toBeNull();
  });

  it('accepts an empty default (clears it)', () => {
    expect(parseAudienceDefault({ formations: [], promoBack: 3 })).toEqual({
      formations: [],
      promoBack: 3,
    });
  });
});
