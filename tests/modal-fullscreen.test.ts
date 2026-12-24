/**
 * The full-screen rule of the shared modal: a `page` modal is a full-screen page on a phone and a
 * centered dialog elsewhere; a `dialog` is always a dialog. The rule and the history test are pure
 * (`#lib/modal-fullscreen.ts`); the call-site table below is the classification of EVERY `<Modal`
 * in the app, so a new modal cannot appear without somebody choosing its variant.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  PHONE_QUERY,
  historyEntryIsOurs,
  isFullScreen,
  handOffNavigation,
  navigationNeedsRelease,
} from '#lib/modal-fullscreen.ts';

describe('isFullScreen', () => {
  it('is full screen only for a page modal on a phone', () => {
    expect(isFullScreen('page', true)).toBe(true);
    expect(isFullScreen('page', false)).toBe(false);
    expect(isFullScreen('dialog', true)).toBe(false);
    expect(isFullScreen('dialog', false)).toBe(false);
  });

  it('uses the 640px phone breakpoint the dialog CSS already had', () => {
    expect(PHONE_QUERY).toBe('(max-width: 640px)');
  });
});

describe('historyEntryIsOurs (back closes the page)', () => {
  it("is ours only while the current entry names this modal's token", () => {
    expect(historyEntryIsOurs({ modalPage: 'a' }, 'a')).toBe(true);
    // popped: the entry below carries no token, or another modal's
    expect(historyEntryIsOurs({}, 'a')).toBe(false);
    expect(historyEntryIsOurs(null, 'a')).toBe(false);
    expect(historyEntryIsOurs(undefined, 'a')).toBe(false);
    expect(historyEntryIsOurs({ modalPage: 'b' }, 'a')).toBe(false);
    expect(historyEntryIsOurs('a', 'a')).toBe(false);
  });
});

const SRC = join(__dirname, '..', 'src');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.svelte') ? [path] : [];
  });
}

/** Every `<Modal ...>` opening tag of a file, with the variant it declares. */
function modalTags(file: string): Array<{ page: boolean }> {
  const text = readFileSync(file, 'utf8');
  return (
    [...text.matchAll(/<Modal\b[^>]*?(?:\n[^>]*?)*?>/g)]
      // `<Modal` only, never `<ModalSomething` or a Modal.svelte import
      .map((match) => ({ page: /variant="page"/.test(match[0]) }))
  );
}

/**
 * The classification (PR body): file -> [pages, dialogs]. A form or long content is a page; a short
 * confirmation or a one-off message stays a dialog.
 */
const CALL_SITES: Record<string, [number, number]> = {
  'lib/components/AlbumModal.svelte': [1, 0], // edit album: a long form
  'lib/components/AlbumWizard.svelte': [1, 0], // create album: a stepped form
  'lib/components/ChangePhotoModal.svelte': [1, 0], // a photo picker grid
  'lib/components/ConfirmHost.svelte': [0, 1], // every showConfirm
  'lib/components/PhotoModal.svelte': [0, 1], // viewer delete confirmation
  'lib/components/PhotosGrid.svelte': [0, 4], // delete, bulk delete, remove, download confirmations
  'routes/+layout.svelte': [0, 1], // leave while an upload runs
  'routes/admin/api-keys/+page.svelte': [2, 1], // create and re-scope forms; the one-time secret
  'routes/admin/associations/+page.svelte': [1, 0], // new association form
  'routes/admin/database/+page.svelte': [0, 1], // repair confirmation
  'routes/admin/medias/+page.svelte': [1, 0], // album picker with search and a list
  'routes/admin/users/+page.svelte': [2, 0], // trombinoscope PDF filters; a member's face data
  'routes/albums/[id]/+page.svelte': [0, 1], // confirmation
  'routes/parametres/+page.svelte': [0, 2], // delete account, unlink face: confirmations
};

describe('every modal call site is classified', () => {
  const found = new Map<string, [number, number]>();
  for (const file of sources(SRC)) {
    const tags = modalTags(file);
    if (tags.length > 0) {
      const rel = file.slice(SRC.length + 1).replaceAll('\\', '/');
      found.set(rel, [tags.filter((t) => t.page).length, tags.filter((t) => !t.page).length]);
    }
  }

  it('matches the table, so a new modal forces a choice', () => {
    // Modal.svelte itself has no <Modal tag; AlbumAudience etc. have none either
    expect(Object.fromEntries(found)).toEqual(CALL_SITES);
  });

  it('draws the page header only for the page variant', () => {
    const modal = readFileSync(join(SRC, 'lib/components/Modal.svelte'), 'utf8');
    expect(modal).toContain("variant = 'dialog'");
    expect(modal).toContain('isFullScreen(variant, phone)');
    expect(modal).toContain('env(safe-area-inset-top)');
    expect(modal).toContain('env(safe-area-inset-bottom)');
  });
});

describe('a navigation that changes the state under an open page', () => {
  const base = { pushed: true, navigationType: 'goto', willUnload: false, token: 'a' };

  it('releases the entry first when a goto starts while ours is on top', () => {
    expect(navigationNeedsRelease({ ...base, state: { modalPage: 'a' } })).toBe(true);
    expect(
      navigationNeedsRelease({ ...base, navigationType: 'link', state: { modalPage: 'a' } })
    ).toBe(true);
  });

  it('leaves alone a popstate, an unload, a modal with no entry, and a state that is no longer ours', () => {
    expect(
      navigationNeedsRelease({ ...base, navigationType: 'popstate', state: { modalPage: 'a' } })
    ).toBe(false);
    expect(navigationNeedsRelease({ ...base, willUnload: true, state: { modalPage: 'a' } })).toBe(
      false
    );
    expect(navigationNeedsRelease({ ...base, pushed: false, state: { modalPage: 'a' } })).toBe(
      false
    );
    expect(navigationNeedsRelease({ ...base, state: {} })).toBe(false);
    expect(navigationNeedsRelease({ ...base, state: { modalPage: 'b' } })).toBe(false);
  });

  it('a Back during a save pushes the entry again (the modal keeps its entry while it processes)', () => {
    const modal = readFileSync(join(SRC, 'lib/components/Modal.svelte'), 'utf8');
    expect(modal).toContain('entry pushed again');
  });
});

describe('handOffNavigation: cancel, back, replay once', () => {
  function setup(overrides: { state?: unknown; pushed?: boolean; type?: string } = {}) {
    const calls: string[] = [];
    let onPop: (() => void) | null = null;
    const url = new URL('http://gallery.test/albums/42');
    const nav = {
      to: { url },
      type: overrides.type ?? 'goto',
      willUnload: false,
      cancel: () => calls.push('cancel'),
    };
    let gotoResult: Promise<unknown> = Promise.resolve();
    const warnings: unknown[] = [];
    const env = {
      pushed: overrides.pushed ?? true,
      token: 'a',
      state: 'state' in overrides ? overrides.state : { modalPage: 'a' },
      back: () => calls.push('back'),
      afterNextPop: (cb: () => void) => {
        onPop = cb;
      },
      goto: (u: URL) => {
        calls.push(`goto ${u.pathname}`);
        return gotoResult;
      },
      debug: () => {},
      warn: (message: string) => warnings.push(message),
    };
    return {
      calls,
      nav,
      env,
      warnings,
      pop: () => onPop?.(),
      failGoto: () => (gotoResult = Promise.reject(new Error('boom'))),
    };
  }

  it('cancels, goes back, and replays the navigation once after the pop', () => {
    const t = setup();
    expect(handOffNavigation(t.nav, t.env)).toBe(true);
    expect(t.calls).toEqual(['cancel', 'back']);
    t.pop();
    expect(t.calls).toEqual(['cancel', 'back', 'goto /albums/42']);
  });

  it('does not replay before the pop', () => {
    const t = setup();
    handOffNavigation(t.nav, t.env);
    expect(t.calls.some((c) => c.startsWith('goto'))).toBe(false);
  });

  it('logs a replay that fails instead of swallowing it', async () => {
    const t = setup();
    t.failGoto();
    handOffNavigation(t.nav, t.env);
    t.pop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(t.warnings).toEqual(['[modal] the replayed navigation failed']);
  });

  it.each([
    ['our entry is not on top', { state: { modalPage: 'b' } }],
    ['no entry was pushed', { pushed: false }],
    ['the user pressed Back (popstate)', { type: 'popstate' }],
  ])('leaves the navigation alone when %s', (_name, overrides) => {
    const t = setup(overrides);
    expect(handOffNavigation(t.nav, t.env)).toBe(false);
    t.pop();
    expect(t.calls).toEqual([]);
  });
});
