/**
 * Information text lives behind an (i) pill (owner, 2026-12-23): the placement of the popover, the
 * component's accessibility contract, and a static guard so a hint paragraph does not creep back.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { placeInfoTip } from '#lib/popover-position.ts';
import { keepKeyInside, watchInfoTip, type InfoTipWatch } from '#lib/info-tip-events.ts';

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

describe('watchInfoTip (what closes an open pill)', () => {
  const PILL = new EventTarget();
  const TIP = new EventTarget();
  const BACKDROP = new EventTarget();
  const OTHER = new EventTarget();
  const ANCESTOR = new EventTarget();

  /** A window stand-in holding the listeners, so a test can hand them hand-made events. */
  function fakeWindow() {
    const handlers = new Map<string, Set<(e: Event) => void>>();
    const win = {
      addEventListener: (t: string, h: (e: Event) => void) => {
        handlers.set(t, (handlers.get(t) ?? new Set()).add(h));
      },
      removeEventListener: (t: string, h: (e: Event) => void) => {
        handlers.get(t)?.delete(h);
      },
    } as unknown as EventTarget;
    return { win, handlers };
  }

  function setup() {
    const { win, handlers } = fakeWindow();
    const closed: boolean[] = [];
    const w: InfoTipWatch = {
      win,
      isInside: (n) => n === PILL || n === TIP,
      isBackdrop: (n) => n === BACKDROP,
      scrollMovesPill: (n) => n === ANCESTOR,
      close: (returnFocus) => closed.push(returnFocus),
    };
    const stop = watchInfoTip(w);
    /** Hands every listener of `type` an event with the given fields and reports its fate. */
    const fire = (type: string, fields: Record<string, unknown>) => {
      const e = { type, stopped: false, prevented: false, ...fields } as Record<string, unknown>;
      e.stopPropagation = () => (e.stopped = true);
      e.preventDefault = () => (e.prevented = true);
      for (const h of [...(handlers.get(type) ?? [])]) h(e as unknown as Event);
      return { stopped: e.stopped as boolean, prevented: e.prevented as boolean };
    };
    return { closed, stop, fire, handlers };
  }

  it('Escape closes the tip, returns focus to the pill and is kept from the dialog', () => {
    const { closed, fire } = setup();
    const r = fire('keydown', { key: 'Escape' });
    expect(closed).toEqual([true]);
    expect(r.stopped).toBe(true);
    expect(r.prevented).toBe(true);
    fire('keydown', { key: 'a' });
    expect(closed).toEqual([true]);
  });

  it('a press outside closes it without taking focus; a press on the pill or tip does not close it', () => {
    const { closed, fire } = setup();
    fire('pointerdown', { target: PILL });
    fire('pointerdown', { target: TIP });
    expect(closed).toEqual([]);
    const r = fire('pointerdown', { target: OTHER });
    expect(closed).toEqual([false]);
    expect(r.stopped).toBe(false);
  });

  it('a press on a dialog backdrop closes ONLY the tip (the modal never sees it)', () => {
    const { closed, fire } = setup();
    const r = fire('pointerdown', { target: BACKDROP });
    expect(closed).toEqual([false]);
    expect(r.stopped).toBe(true);
  });

  it('closes when focus leaves both pill and popover, not when it moves between them', () => {
    const { closed, fire } = setup();
    fire('focusout', { relatedTarget: TIP });
    fire('focusout', { relatedTarget: PILL });
    fire('focusout', { relatedTarget: null });
    expect(closed).toEqual([]);
    fire('focusout', { relatedTarget: OTHER });
    expect(closed).toEqual([false]);
  });

  it('closes on resize and on the scroll of an ancestor only', () => {
    const { closed, fire } = setup();
    fire('scroll', { target: OTHER });
    expect(closed).toEqual([]);
    fire('scroll', { target: ANCESTOR });
    fire('resize', {});
    expect(closed).toEqual([false, false]);
  });

  it('cleanup removes every listener', () => {
    const { closed, stop, fire, handlers } = setup();
    stop();
    fire('keydown', { key: 'Escape' });
    fire('pointerdown', { target: OTHER });
    fire('focusout', { relatedTarget: OTHER });
    fire('resize', {});
    fire('scroll', { target: ANCESTOR });
    expect(closed).toEqual([]);
    expect([...handlers.values()].every((set) => set.size === 0)).toBe(true);
  });
});

describe('keepKeyInside', () => {
  it('stops Enter (and any key) from reaching the dialog handler around the popover', () => {
    let reached = true;
    keepKeyInside({ stopPropagation: () => (reached = false) });
    expect(reached).toBe(false);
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
    expect(src).not.toMatch(/\stitle=\{label\}/);
    // A screen reader cannot follow aria-controls: focus moves to the popover and back.
    expect(src).toContain('tabindex="-1"');
    // Source assertions only: the repo cannot render the component, so these do not prove the ORDER.
    expect(src).toContain('tip?.focus(');
    expect(src).toContain('onkeydown={keepKeyInside}');
    expect(src).toContain('if (!open) return; // closed again');
    expect(src).toContain('trigger?.focus()');
    expect(src).not.toContain('console.');
    expect(src).toContain('m.common_more_info()');
  });

  it('closes on Escape (without closing the dialog around it) and on an outside press', () => {
    expect(src).toContain('watchInfoTip(');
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
      'mpw_hint', // the waiting page's own status text: nothing else is on it
      'person_picker_hint', // the open list's state line ("type 2 letters"), like its loading state
      'apikc_note', // the label of the key's "Note" field, not an explanation
      'param_face_note_before', // the biometric consent's context: read before the box is ticked
    ]);
    const found: string[] = [];
    // Any text container (p, span, small, div, li, label) whose content starts with a mustache that
    // holds a hint-like message, including inside a ternary or an `{#if}` branch of it.
    const CONTAINER =
      /<(?:p|span|small|div|li|label)\b[^>]*>\s*\{[^}]*\bm\.(\w*(?:hint|_desc|_note|_help|_sub|_summary)\w*)\(/g;
    for (const file of svelteFiles(join(process.cwd(), 'src'))) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(CONTAINER)) {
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
