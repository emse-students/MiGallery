/**
 * A destructive confirmation (a purge, a revocation, a removal, a deletion) shows its confirm
 * button in the danger style: `showConfirm(..., danger = true)` reaches the store, the host passes
 * it to the modal, and each destructive call site asks for it. A server refusal is shown as a
 * translated sentence, the body going to the console. No DOM here, so call sites are read as source.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { get } from 'svelte/store';
import { confirmStore, showConfirm, resolveConfirm } from '#lib/confirm.ts';
import { serverFailure } from '#lib/admin/server-failure.ts';

const src = (p: string) =>
  readFileSync(join(__dirname, '../src', p), 'utf8').replace(/\r\n/g, '\n');

describe('showConfirm danger flag', () => {
  it('is off by default and on when asked', async () => {
    const plain = showConfirm('a');
    expect(get(confirmStore).danger).toBe(false);
    resolveConfirm(true);
    await plain;
    const risky = showConfirm('b', 't', 'ok', 'no', true);
    expect(get(confirmStore).danger).toBe(true);
    resolveConfirm(false);
    expect(await risky).toBe(false);
  });

  it('is handed to the modal by the host and drawn as a filled danger button', () => {
    expect(src('lib/components/ConfirmHost.svelte')).toContain(
      'confirmDanger={state.danger === true}'
    );
    expect(src('lib/components/Modal.svelte')).toContain("'btn danger solid'");
  });
});

describe('the destructive call sites', () => {
  it.each([
    ['lib/components/AssociationMembers.svelte', 'm.assoc_remove()'],
    ['routes/admin/api-keys/+page.svelte', 'm.apik_delete_title()'],
    ['routes/admin/corbeille/+page.svelte', 'm.trash_delete_perm(),\n      m.trash_delete_perm()'],
    ['routes/admin/users/+page.svelte', 'm.common_delete()'],
    ['routes/admin/database/+page.svelte', 'm.db_restore_title()'],
  ])('%s asks for the danger style', (file, anchor) => {
    const s = src(file);
    const at = s.indexOf(anchor);
    expect(at).toBeGreaterThan(-1);
    expect(s.slice(at, at + 120)).toContain('true');
  });
});

describe('a refused admin call', () => {
  it('reads as a translated sentence with the status, never the server body', async () => {
    const res = new Response('{"status":500,"message":"Internal Error"}', { status: 500 });
    const err = await serverFailure(res, 'test');
    expect(err.message).toContain('500');
    expect(err.message).not.toContain('Internal Error');
    expect(err.message).not.toContain('{');
  });
});
