/**
 * Information text lives behind an (i) pill (owner, 2026-12-23): the placement of the popover, the
 * component's accessibility contract, and a static guard so a hint paragraph does not creep back.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { placeInfoTip } from '#lib/popover-position.ts';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

function svelteFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return svelteFiles(path);
    return name.endsWith('.svelte') ? [path] : [];
  });
}

describe('placeInfoTip', () => {
  const phone = { left: 0, top: 0, right: 360, bottom: 640 };

  it('stays inside a 360px viewport whatever the pill position', () => {
    for (const x of [0, 10, 180, 340, 352]) {
      const anchor = { left: x, right: x + 24, top: 100, bottom: 124 };
      const p = placeInfoTip(anchor, 80, phone);
      expect(p.left).toBeGreaterThanOrEqual(8);
      expect(p.left + p.width).toBeLessThanOrEqual(360 - 8);
    }
  });

  it('shrinks the width when the bounds are narrower than the preferred one', () => {
    const narrow = { left: 0, top: 0, right: 200, bottom: 400 };
    const p = placeInfoTip({ left: 90, right: 114, top: 50, bottom: 74 }, 60, narrow);
    expect(p.width).toBe(200 - 16);
    expect(p.left).toBe(8);
  });

  it('is relative to the dialog corner when the bounds are a dialog', () => {
    const dialog = { left: 100, top: 50, right: 500, bottom: 450 };
    const anchor = { left: 300, right: 324, top: 120, bottom: 144 };
    const p = placeInfoTip(anchor, 60, dialog);
    // Centred on the pill (312 - 100 = 212), 288 wide, then clamped inside 400 - 8.
    expect(p.left).toBe(212 - 144);
    expect(p.top).toBe(144 - 50 + 6);
  });

  it('flips above the pill near the bottom of its bounds', () => {
    const anchor = { left: 100, right: 124, top: 600, bottom: 624 };
    const p = placeInfoTip(anchor, 120, phone);
    expect(p.above).toBe(true);
    expect(p.top + 120).toBeLessThanOrEqual(600);
  });
});

describe('InfoTip component contract', () => {
  const src = read('src/lib/components/InfoTip.svelte');

  it('is a keyboard-reachable button with the expanded state and its controlled popover', () => {
    expect(src).toContain('<button');
    expect(src).toContain('type="button"');
    expect(src).toContain('aria-expanded={open}');
    expect(src).toContain('aria-controls=');
    expect(src).toContain('aria-label={label}');
    expect(src).toContain('m.common_more_info()');
  });

  it('closes on Escape (without closing the dialog around it) and on an outside press', () => {
    expect(src).toContain("e.key !== 'Escape'");
    expect(src).toContain('e.stopPropagation()');
    expect(src).toContain("addEventListener('pointerdown'");
  });

  it('is moved into the open dialog, which sits in the top layer', () => {
    expect(src).toContain("closest<HTMLElement>('dialog[open]')");
  });

  it('has its label in both languages', () => {
    for (const lang of ['fr', 'en']) {
      expect(JSON.parse(read(`messages/${lang}.json`)).common_more_info).toBeTruthy();
    }
  });
});

describe('no hint paragraph in front of the reader', () => {
  it('the album audience editor and the wizard render InfoTips, no hint paragraph for them', () => {
    const audience = read('src/lib/components/AlbumAudience.svelte');
    const wizard = read('src/lib/components/AlbumWizard.svelte');
    expect(audience).toContain('<InfoTip');
    expect(wizard).toContain('<InfoTip');
    for (const key of [
      'aud_rows_hint',
      'aud_add_hint',
      'wz_campus_access_hint',
      'aud_all_desc',
      'aud_sel_desc',
      'aud_link_desc',
    ]) {
      expect(audience).toContain(`m.${key}()`);
      expect(audience).not.toMatch(new RegExp(`<p[^>]*>\\s*\\{[^}]*m\\.${key}\\(`));
    }
    for (const key of ['wz_info_hint', 'wz_owner_hint', 'wz_who_hint', 'am_visible_hint']) {
      expect(wizard).toContain(`m.${key}()`);
      expect(wizard).not.toMatch(new RegExp(`<p[^>]*>\\s*\\{[^}]*m\\.${key}\\(`));
    }
  });

  it('every page and component states its explanations through InfoTip, not a <p>', () => {
    /** The exceptions kept visible on purpose, one reason each (the PR body repeats them). */
    const KEPT = new Set([
      'home_welcome_sub', // the sign-in card's own sentence: the card has nothing else
      'db_danger_note', // a destructive warning: read before acting
      'logs_subtitle', // a count of the list, data not explanation
      'cgu_subtitle', // legal page heading
      'param_face_note_before', // the biometric consent's context: read before the box is ticked
    ]);
    const found: string[] = [];
    for (const file of svelteFiles(join(process.cwd(), 'src'))) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(
        /<p[^>]*>\s*\{m\.(\w*(?:hint|_desc|_note|_help|_sub|_summary)\w*)\(/g
      )) {
        if (!KEPT.has(m[1])) found.push(`${file}: ${m[1]}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('the page headers carry their subtitle in an InfoTip', () => {
    for (const f of ['PageHeader', 'AdminPage']) {
      const text = read(`src/lib/components/${f}.svelte`);
      expect(text).toContain('<InfoTip text={subtitle}');
      expect(text).not.toMatch(/<p class="[^"]*subtitle/);
    }
  });
});
