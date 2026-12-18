/**
 * The pure helpers behind the long admin lists: paging, the member filters, the view-as slicing and
 * the dashboard tones. The pages and loads that use them are covered in admin-visibility and
 * admin-hub; here the edge cases (empty list, page past the end, accents, role labels) are pinned.
 */
import { describe, it, expect } from 'vitest';
import { PAGE_SIZE, listHref, paginate, parsePage } from '#lib/admin/paging.ts';
import { filterMembers, parseRoleFilter, roleCounts } from '#lib/admin/member-list.ts';
import { filterViewAs, parseViewAsShow, summarizeViewAs } from '#lib/admin/view-as.ts';
import type { ViewAsRow } from '#lib/admin/view-as.ts';
import { splitUptime, toneForCount } from '#lib/admin/dashboard.ts';
import { filterAlbums, matchesVisibilityFilter } from '#lib/admin/visibility-filter.ts';

describe('paging', () => {
  const rows = Array.from({ length: 120 }, (_, i) => i);

  it('cuts a list into pages of PAGE_SIZE and says how many there are', () => {
    const first = paginate(rows, 1);
    expect(first.items).toHaveLength(PAGE_SIZE);
    expect(first).toMatchObject({ page: 1, pages: 3, total: 120 });
    expect(paginate(rows, 3).items).toHaveLength(20);
  });

  it('clamps a page past the end and treats an empty list as one empty page', () => {
    expect(paginate(rows, 99).page).toBe(3);
    expect(paginate([], 5)).toMatchObject({ items: [], page: 1, pages: 1, total: 0 });
  });

  it('reads the page parameter as a positive integer, else page 1', () => {
    expect(parsePage('2')).toBe(2);
    for (const bad of [null, undefined, '', '0', '-3', '1.5', 'abc']) {
      expect(parsePage(bad)).toBe(1);
    }
  });

  it('builds a link that keeps the other parameters and resets the page on any other change', () => {
    const current = new URLSearchParams('q=ab&f=private&page=3');
    expect(listHref('/admin/visibilite', current, { page: 2 })).toBe(
      '/admin/visibilite?q=ab&f=private&page=2'
    );
    expect(listHref('/admin/visibilite', current, { f: 'unlisted' })).toBe(
      '/admin/visibilite?q=ab&f=unlisted'
    );
    expect(listHref('/admin/visibilite', current, { q: null, f: null })).toBe('/admin/visibilite');
    expect(listHref('/admin/visibilite', current, { page: 1 })).toBe(
      '/admin/visibilite?q=ab&f=private'
    );
  });
});

describe('the member list', () => {
  const members = [
    { id_user: '1', name: 'Zoé Étoile', role: 'user', promo: 2027, formation: 'ISMIN' },
    { id_user: '2', name: 'Paul Admin', role: 'admin', promo: null, formation: null },
    { id_user: '3', name: 'Mia Team', role: 'mitviste', promo: 2026, formation: 'ICM' }, // a label this gallery no longer defines
    { id_user: '4', name: 'Odd Role', role: 'weird', promo: null, formation: null },
  ];

  it('counts every role, a role the gallery does not define counting as a plain member', () => {
    expect(roleCounts(members)).toEqual({ all: 4, user: 3, admin: 1 });
  });

  it('filters by role, and the chip count equals the rows kept', () => {
    for (const role of ['user', 'admin'] as const) {
      expect(filterMembers(members, { role })).toHaveLength(roleCounts(members)[role]);
    }
    expect(parseRoleFilter('nope')).toBe('all');
    expect(parseRoleFilter('admin')).toBe('admin');
  });

  it('searches names, formation and promo regardless of accents and case', () => {
    expect(filterMembers(members, { q: 'zoe etoile' }).map((m) => m.id_user)).toEqual(['1']);
    expect(filterMembers(members, { q: 'icm' }).map((m) => m.id_user)).toContain('3');
    expect(filterMembers(members, { q: '2027' }).map((m) => m.id_user)).toContain('1');
    expect(filterMembers(members, { q: 'zzzzzz' })).toEqual([]);
  });

  it('combines a role and a search', () => {
    expect(filterMembers(members, { role: 'admin', q: 'zoe' })).toEqual([]);
    expect(filterMembers(members, { role: 'admin', q: 'paul' }).map((m) => m.id_user)).toEqual([
      '2',
    ]);
  });
});

describe('visibility filters', () => {
  const base = { liveLinks: 0, legacyLink: false };
  const rows = [
    { name: 'Gala Été', visibility: 'private' as const, ...base },
    { name: 'Open', visibility: 'authenticated' as const, ...base },
    { name: 'Linked', visibility: 'unlisted' as const, liveLinks: 1, legacyLink: false },
    { name: 'Old', visibility: 'unlisted' as const, liveLinks: 0, legacyLink: true },
    { name: 'Dead', visibility: 'unlisted' as const, ...base },
  ];

  it('a tile and the rows it filters to share one predicate', () => {
    expect(rows.filter((r) => matchesVisibilityFilter(r, 'unlisted'))).toHaveLength(3);
    expect(filterAlbums(rows, { filter: 'legacy' }).map((r) => r.name)).toEqual(['Old']);
    expect(filterAlbums(rows, { filter: 'nolink' }).map((r) => r.name)).toEqual(['Dead']);
  });

  it('searches the album name, accents ignored', () => {
    expect(filterAlbums(rows, { q: 'ete' }).map((r) => r.name)).toEqual(['Gala Été']);
  });
});

describe('view as slicing', () => {
  const row = (id: string, visibility: ViewAsRow['visibility'], allowed: boolean) =>
    ({ id, name: `Album ${id}`, visibility, allowed, listed: allowed, rule: 'staff' }) as ViewAsRow;
  const rows = [
    row('a', 'private', false),
    row('b', 'authenticated', true),
    row('c', 'unlisted', false),
  ];

  it('counts open and total, overall and per visibility', () => {
    expect(summarizeViewAs(rows)).toEqual({
      open: 1,
      total: 3,
      byVisibility: {
        private: { open: 0, total: 1 },
        authenticated: { open: 1, total: 1 },
        unlisted: { open: 0, total: 1 },
      },
    });
  });

  it('keeps the open or the closed ones, and searches the name', () => {
    expect(filterViewAs(rows, { show: 'open' }).map((r) => r.id)).toEqual(['b']);
    expect(filterViewAs(rows, { show: 'closed' }).map((r) => r.id)).toEqual(['a', 'c']);
    expect(filterViewAs(rows, { q: 'album c' }).map((r) => r.id)).toEqual(['c']);
    expect(parseViewAsShow('bogus')).toBe('all');
  });
});

describe('dashboard helpers', () => {
  it('reads a count as calm, a warning or unknown', () => {
    expect(toneForCount(0)).toBe('ok');
    expect(toneForCount(3)).toBe('warn');
    expect(toneForCount(null)).toBe('neutral');
  });

  it('splits an uptime into days, hours and minutes', () => {
    expect(splitUptime(90061)).toEqual({ days: 1, hours: 1, minutes: 1 });
    expect(splitUptime(-5)).toEqual({ days: 0, hours: 0, minutes: 0 });
  });
});
