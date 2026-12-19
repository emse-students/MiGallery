/**
 * The keys page as summary cards (slice D of the admin rework): every card says what its key is
 * FOR (the lesson of the day Canari's two-purpose key was narrowed and its avatars went dark), the
 * "A verifier" section comes first, creation starts from a purpose, the secret is shown once with
 * ShareLinkPanel's wording, and the rescope form warns that narrowing breaks whatever else uses the
 * key. `describeKey` is pure and read directly; the page, having no DOM environment here, is read as
 * source (the convention of admin-logs-page.test.ts). The expiry rules are read from the REAL routes.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { describeKey, type KeyFacts, STALE_AFTER_DAYS } from '#lib/api-key-describe.ts';
import { KEY_PRESETS, expiryChoices, defaultExpiryDays } from '#lib/api-key-presets.ts';
import { expiryForNewKey, expiryForRescope } from '#lib/server/api-key-input.ts';
import { removeTempDir } from './test-helpers';

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 6);

const facts = (over: Partial<KeyFacts> = {}): KeyFacts => ({
  scopes: 'read',
  album_scope: null,
  album_ids: [],
  created_at: NOW - 10 * DAY,
  expires_at: NOW + 200 * DAY,
  last_used_at: NOW - DAY,
  last_used_kind: 'read',
  used_by: 'Canari',
  note: 'coffre',
  ...over,
});
const d = (over: Partial<KeyFacts> = {}) => describeKey(facts(over), NOW, 'fr');

describe('describeKey says what a key is for, in plain French', () => {
  it('has one sentence per reach', () => {
    expect(d({ album_scope: 'avatars' }).purpose).toContain('photos de profil');
    expect(d({ album_scope: 'avatars' }).purpose).toContain("Rien d'autre");
    expect(d({ album_scope: 'preview' }).purpose).toContain("cartes d'aperçu");
    expect(d({ album_scope: 'open' }).purpose).toContain('ouverts à tous les connectés');
    expect(d({ album_scope: 'list', album_ids: ['a', 'b'] }).purpose).toContain('2 albums');
    expect(d({ album_scope: 'list', album_ids: ['a'] }).purpose).toContain('1 album ');
    expect(d({}).purpose).toContain('privés compris');
    expect(d({ scopes: 'read,write' }).purpose).toContain('modifier');
    expect(d({ scopes: 'admin' }).purpose).toContain('administrateur');
  });

  it('tones a narrow key ok, a read-everything key warn, a writing or admin key danger', () => {
    expect(d({ album_scope: 'avatars' }).tone).toBe('ok');
    expect(d({}).tone).toBe('warn');
    expect(d({ scopes: 'read,write' }).tone).toBe('danger');
    expect(d({ scopes: 'admin' }).tone).toBe('danger');
  });

  it('says the kind of reach of the last use, and "Jamais utilisée" for none', () => {
    expect(d({ last_used_kind: 'avatars' }).lastUse.text).toContain('photos de profil');
    expect(d({ last_used_kind: 'preview' }).lastUse.text).toContain("cartes d'aperçu");
    expect(d({ last_used_at: null, last_used_kind: null }).lastUse.text).toBe('Jamais utilisée');
  });

  it('reads the expiry: ok, soon, ended, never', () => {
    expect(d({}).expiry.tone).toBe('ok');
    expect(d({ expires_at: NOW + 3 * DAY }).expiry.tone).toBe('warn');
    expect(d({ expires_at: NOW - DAY }).expiry.text).toContain('Expirée le');
    expect(d({ expires_at: null }).expiry.text).toBe("N'expire jamais");
  });
});

describe('the "A verifier" reasons', () => {
  it('a narrow, bounded, known, recently used key has none', () => {
    expect(d({ album_scope: 'avatars' }).review).toEqual([]);
  });

  it('flags each of: never expires, expired, never used for a month, stale, unknown user, reads everything', () => {
    const has = (over: Partial<KeyFacts>, text: string) =>
      expect(d(over).review.join('|')).toContain(text);
    has({ album_scope: 'avatars', expires_at: null }, "N'expire jamais");
    has({ album_scope: 'avatars', expires_at: NOW - DAY }, 'Est expirée');
    has({ album_scope: 'avatars', last_used_at: null, created_at: NOW - 40 * DAY }, 'jamais servi');
    has(
      { album_scope: 'avatars', last_used_at: NOW - (STALE_AFTER_DAYS + 1) * DAY },
      'Pas utilisée depuis'
    );
    has({ album_scope: 'avatars', used_by: null }, 'On ne sait pas qui');
    has({}, 'tous les albums privés');
  });

  it('a key made yesterday and not yet used is not flagged for never being used', () => {
    expect(
      d({ album_scope: 'avatars', last_used_at: null, created_at: NOW - DAY }).review.join('|')
    ).not.toContain('jamais servi');
  });
});

describe('the guided creation presets', () => {
  it('every preset is a reach the server accepts, and an admin key never offers "jamais"', async () => {
    const { scopeRefusal } = await import('#lib/db/api-keys.ts');
    for (const p of KEY_PRESETS) {
      expect(scopeRefusal(p.scopes, p.albumScope, p.needsAlbums ? ['an-album'] : [])).toBeNull();
    }
    const admin = KEY_PRESETS.find((p) => p.id === 'admin')!;
    expect(expiryChoices(admin)).not.toContain(null);
    expect(Math.max(...(expiryChoices(admin) as number[]))).toBeLessThanOrEqual(30);
    expect(defaultExpiryDays(admin)).toBe(30);
    const avatars = KEY_PRESETS.find((p) => p.id === 'avatars')!;
    expect(defaultExpiryDays(avatars)).toBe(365);
    expect(expiryChoices(avatars)).toContain(null);
  });
});

describe('the expiry rules', () => {
  it('a new key: a year by default, 30 days for an admin key, "jamais" only for the others', () => {
    const at = (r: ReturnType<typeof expiryForNewKey>) =>
      'expiresAt' in r ? r.expiresAt : r.error;
    expect(at(expiryForNewKey(undefined, false, NOW))).toBe(NOW + 365 * DAY);
    expect(at(expiryForNewKey(undefined, true, NOW))).toBe(NOW + 30 * DAY);
    expect(at(expiryForNewKey(null, false, NOW))).toBeNull();
    expect(expiryForNewKey(null, true, NOW)).toHaveProperty('error');
    expect(expiryForNewKey(31, true, NOW)).toHaveProperty('error');
    expect(at(expiryForNewKey(30, true, NOW))).toBe(NOW + 30 * DAY);
    expect(expiryForNewKey(0, false, NOW)).toHaveProperty('error');
  });

  it('a rescope: absent keeps, null clears (not for admin), a number sets', () => {
    expect(expiryForRescope(undefined, true, NOW, NOW + DAY)).toEqual({ expiresAt: undefined });
    expect(expiryForRescope(null, false, NOW)).toEqual({ expiresAt: null });
    expect(expiryForRescope(null, true, NOW)).toHaveProperty('error');
    expect(expiryForRescope(90, true, NOW)).toHaveProperty('error');
    expect(expiryForRescope(90, false, NOW)).toEqual({ expiresAt: NOW + 90 * DAY });
    // an admin key with no end, or a far one, is clamped when no days are given
    expect(expiryForRescope(undefined, true, NOW, null)).toEqual({ expiresAt: NOW + 30 * DAY });
    expect(expiryForRescope(undefined, true, NOW, NOW + 60 * DAY)).toEqual({
      expiresAt: NOW + 30 * DAY,
    });
    expect(expiryForRescope(undefined, true, NOW, NOW + 10 * DAY)).toEqual({
      expiresAt: undefined,
    });
    expect(expiryForRescope(undefined, false, NOW, null)).toEqual({ expiresAt: undefined });
  });
});

describe('the routes apply those rules, and the notes', () => {
  let dbDir: string;
  let keys: typeof import('#lib/db/api-keys.ts');
  let post: typeof import('../src/routes/api/admin/api-keys/+server');
  let patch_: typeof import('../src/routes/api/admin/api-keys/[id]/+server');
  let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;
  let adminKey: string;

  const event = (path: string, params: Record<string, string>, body: unknown, method: string) => {
    const url = new URL(`http://gallery.test${path}`);
    return {
      request: new Request(url, {
        method,
        headers: { 'x-api-key': adminKey, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      url,
      params,
      locals: {},
      cookies: { get: () => undefined },
      fetch,
      getClientAddress: () => '203.0.113.1',
    } as unknown as RequestEvent;
  };
  const create = async (body: unknown) => {
    const res = await post.POST(event('/api/admin/api-keys', {}, body, 'POST') as never);
    return { status: res.status, json: (await res.json()) as { id?: number; error?: string } };
  };
  const row = (id: number) =>
    db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as Record<string, unknown>;

  beforeAll(async () => {
    dbDir = mkdtempSync(join(tmpdir(), 'migallery-key-cards-'));
    process.env.DATABASE_PATH = join(dbDir, 'keys.db');
    db = (await import('#lib/db/database.ts')).getDatabase();
    keys = await import('#lib/db/api-keys.ts');
    post = await import('../src/routes/api/admin/api-keys/+server');
    patch_ = await import('../src/routes/api/admin/api-keys/[id]/+server');
    adminKey = keys.createApiKey('admin for tests', ['admin']).rawKey;
  });
  afterAll(async () => {
    (await import('#lib/db/database.ts')).resetDatabase();
    removeTempDir(dbDir);
  });

  it('POST: a key with no days expires in about a year; null is refused for admin', async () => {
    const plain = await create({ label: 'a', scopes: ['read'], albumScope: 'avatars' });
    expect(plain.status).toBe(200);
    const left = (row(plain.json.id!).expires_at as number) - Date.now();
    expect(Math.round(left / DAY)).toBe(365);
    expect((await create({ label: 'n', scopes: ['read'], expiresInDays: null })).status).toBe(200);
    expect((await create({ label: 'x', scopes: ['admin'], expiresInDays: null })).status).toBe(400);
    expect((await create({ label: 'y', scopes: ['admin'], expiresInDays: 90 })).status).toBe(400);
    const admin = await create({ label: 'z', scopes: ['admin'] });
    expect(Math.round(((row(admin.json.id!).expires_at as number) - Date.now()) / DAY)).toBe(30);
  });

  it('POST and PATCH keep the "used by" and the note; a PATCH without a reach keeps the reach', async () => {
    const made = await create({
      label: 'noted',
      scopes: ['read'],
      albumScope: 'preview',
      usedBy: 'Canari',
      note: 'vault',
    });
    const id = made.json.id!;
    expect(row(id)).toMatchObject({ used_by: 'Canari', note: 'vault', album_scope: 'preview' });
    const res = await patch_.PATCH(
      event(`/api/admin/api-keys/${id}`, { id: String(id) }, { note: 'moved' }, 'PATCH') as never
    );
    expect(res.status).toBe(200);
    expect(row(id)).toMatchObject({ used_by: 'Canari', note: 'moved', album_scope: 'preview' });
    const bad = await patch_.PATCH(
      event(
        `/api/admin/api-keys/${id}`,
        { id: String(id) },
        { note: 'x'.repeat(301) },
        'PATCH'
      ) as never
    );
    expect(bad.status).toBe(400);
  });

  it('POST refuses scopes that are not exact names, so none can dodge the admin cap', async () => {
    for (const scopes of [
      ['admin '],
      ['read,admin'],
      ['Admin'],
      ['root'],
      'admin',
      [1],
      [' read'],
    ]) {
      const out = await create({ label: 'evade', scopes, expiresInDays: null });
      expect(out.status, JSON.stringify(scopes)).toBe(400);
    }
    // the parsed form is what the cap reads: a duplicated admin is still an admin
    const dup = await create({ label: 'dup', scopes: ['admin', 'admin'], expiresInDays: null });
    expect(dup.status).toBe(400);
    const ok = await create({ label: 'fine', scopes: ['read', 'read'], albumScope: 'avatars' });
    expect(ok.status).toBe(200);
    expect(row(ok.json.id!).scopes).toBe('read');
  });

  it('PATCH clamps an admin key with no end or a far one to 30 days, and refuses a longer choice', async () => {
    const forever = keys.createApiKey('old admin', ['admin']).id; // made before the rule: no expiry
    const far = keys.createApiKey('far admin', ['admin'], { expiresAt: Date.now() + 90 * DAY }).id;
    const patch = (id: number, body: unknown) =>
      patch_.PATCH(event(`/api/admin/api-keys/${id}`, { id: String(id) }, body, 'PATCH') as never);
    for (const id of [forever, far]) {
      expect((await patch(id, { note: 'touched' })).status).toBe(200);
      const left = ((row(id).expires_at as number) - Date.now()) / DAY;
      expect(left).toBeGreaterThan(29);
      expect(left).toBeLessThanOrEqual(30);
    }
    // a key already inside 30 days keeps its date
    const near = keys.createApiKey('near admin', ['admin'], { expiresAt: Date.now() + 5 * DAY });
    const before = row(near.id).expires_at;
    expect((await patch(near.id, { note: 'x' })).status).toBe(200);
    expect(row(near.id).expires_at).toBe(before);
    expect((await patch(near.id, { expiresInDays: 90 })).status).toBe(400);
    expect((await patch(near.id, { expiresInDays: null })).status).toBe(400);
  });

  it('a rescope writes the reach, the expiry and the notes in ONE transaction', () => {
    const { id } = keys.createApiKey('atomic', ['read'], { albumScope: 'open', note: 'before' });
    expect(() =>
      keys.rescopeApiKey(id, {
        albumScope: 'preview',
        expiresAt: Date.now() + DAY,
        usedBy: 'someone',
        // not a bindable value: the notes write throws AFTER the reach was updated
        note: Symbol('unbindable') as unknown as string,
      })
    ).toThrow();
    expect(row(id)).toMatchObject({ album_scope: 'open', note: 'before', used_by: null });
    expect(row(id).expires_at).toBeNull();
    expect(
      keys.rescopeApiKey(id, { albumScope: 'preview', usedBy: 'someone', note: 'after' })
    ).toBe(true);
    expect(row(id)).toMatchObject({ album_scope: 'preview', used_by: 'someone', note: 'after' });
  });

  it('the list returns the new fields', () => {
    const k = keys.listApiKeys()[0];
    expect(k).toHaveProperty('used_by');
    expect(k).toHaveProperty('note');
    expect(k).toHaveProperty('last_used_at');
  });
});

describe('the keys page', () => {
  const source = readFileSync(
    join(__dirname, '../src/routes/admin/api-keys/+page.svelte'),
    'utf8'
  ).replace(/\r\n/g, '\n');
  const template = source.slice(0, source.indexOf('<style>'));

  it('shows the one admin row, not a table nor a local card', () => {
    expect(template).not.toContain('<table');
    expect(template).not.toContain('<article');
    expect(template).toContain('<AdminRow');
    expect(template).toContain('testid="apik-card"');
  });

  it('creates in a dialog and revokes through the shared confirmation', () => {
    expect(template).toContain('<Modal bind:show={createOpen}');
    expect(template).toContain('showConfirm(');
    expect(template).toContain('m.apik_delete_title()');
  });

  it('every card says what the key is for, who uses it and where it is stored', () => {
    const card = template.slice(
      template.indexOf('{#snippet keyRow'),
      template.indexOf('<svelte:head>')
    );
    for (const text of [
      'd.purpose',
      '{m.apikc_used_by()}',
      'k.note',
      'd.lastUse.text',
      'd.expiry.text',
    ]) {
      expect(card).toContain(text);
    }
  });

  it('offers "A verifier" as a tile that filters the list, next to "all"', () => {
    expect(template).toContain('testid="apik-review"');
    expect(template).toContain("{ f: 'review' }");
    expect(template).toContain("page.url.searchParams.get('f') === 'review'");
  });

  it('starts creation from a purpose, never from a typed scope', () => {
    expect(template).toContain('{#each KEY_PRESETS as p');
    expect(template).not.toContain('bind:value={newScopes}');
  });

  it('shows the secret once, with a copy button and the shown-once wording', () => {
    expect(template).toContain('data-testid="apik-secret"');
    expect(template).toContain('{m.apikc_secret_once()}');
    expect(template).toContain('onclick={copySecret}');
    expect(template).toContain('<Modal\n  bind:show={secretOpen}');
  });

  it('warns, in the rescope form, that narrowing a key breaks whatever else uses it', () => {
    const form = template.slice(template.indexOf('<form\n        class="edit-form"'));
    expect(form).toContain('data-testid="apik-rescope-warning"');
    expect(form).toContain('{m.apikc_rescope_warning()}');
    const fr = JSON.parse(readFileSync(join(__dirname, '../messages/fr.json'), 'utf8'));
    expect(fr.apikc_rescope_warning).toContain("coupe tout ce qui l'utilise d'autre");
  });

  it('offers "sans date de fin" explicitly, with its warning, and not for an admin key', () => {
    expect(template).toContain('<option value="none">{m.apikc_expiry_none()}</option>');
    expect(template).toContain("{#if editExpiry === 'none'}");
    const noneAt = template.indexOf('<option value="none">');
    expect(template.slice(template.lastIndexOf('{#if', noneAt), noneAt)).toContain(
      '!isAdminKey(k)'
    );
  });

  it('keeps the rescope button of the card calling startEdit', () => {
    expect(template).toContain('data-testid="apik-rescope"');
    expect(template).toContain('onclick={() => startEdit(k)}');
  });
});
