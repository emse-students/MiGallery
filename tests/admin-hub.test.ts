/**
 * The administration hub and its registry (slice E of the admin rework): ONE table of the admin
 * pages feeds the hub, the side navigation, the breadcrumb and every page's header, so the nav and
 * the page say the same thing in the same plain words; the documentation lives at
 * `/admin/documentation`; a confirmation names what granting or removing admin does; and the
 * database page uses the one admin gate and no timed reload. There is no DOM environment, so the
 * pages are read as source (the convention of admin-logs-page.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import {
  ADMIN_ENTRIES,
  ADMIN_GROUPS,
  adminCrumbs,
  adminEntry,
  entriesOf,
  entryForPath,
} from '#lib/admin/admin-sections.ts';
import { roleChangeConsequence } from '#lib/admin/role-change.ts';
import { removeTempDir } from './test-helpers';

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));

const ROUTES = join(__dirname, '../src/routes/admin');
const read = (...parts: string[]) =>
  readFileSync(join(ROUTES, ...parts), 'utf8').replace(/\r\n/g, '\n');

describe('the registry', () => {
  it('has unique keys and hrefs, each a real admin page, and every group has rows', () => {
    expect(new Set(ADMIN_ENTRIES.map((e) => e.key)).size).toBe(ADMIN_ENTRIES.length);
    expect(new Set(ADMIN_ENTRIES.map((e) => e.href)).size).toBe(ADMIN_ENTRIES.length);
    for (const e of ADMIN_ENTRIES) {
      expect(existsSync(join(ROUTES, e.href.replace('/admin/', ''), '+page.svelte'))).toBe(true);
    }
    for (const g of ADMIN_GROUPS) {
      expect(entriesOf(g.key).length).toBeGreaterThan(0);
    }
    expect(ADMIN_ENTRIES.every((e) => ADMIN_GROUPS.some((g) => g.key === e.group))).toBe(true);
  });

  it('says every title and subtitle in plain French, without jargon', () => {
    const jargon = /\b(api|scope|token|bdd|process|uptime|sql|cookie|hash)\b/i;
    for (const e of ADMIN_ENTRIES) {
      expect(e.label()).not.toMatch(jargon);
      expect(e.summary()).not.toMatch(jargon);
      expect(e.summary().endsWith('.')).toBe(true);
    }
  });

  it('knows the entry owning a path, and builds the breadcrumb above it', () => {
    expect(entryForPath('/admin/api-keys')?.key).toBe('api-keys');
    expect(entryForPath('/admin/users/anything')?.key).toBe('users');
    expect(entryForPath('/admin')).toBeUndefined();
    expect(entryForPath('/admin/usersx')).toBeUndefined();
    const crumbs = adminCrumbs('/admin/api-keys');
    expect(crumbs.map((c) => c.label)).toEqual([
      'Administration',
      'Accès',
      adminEntry('api-keys').label(),
    ]);
    expect(crumbs[1].href).toBe('/admin#group-access');
    expect(adminCrumbs('/admin')).toHaveLength(1);
    expect(() => adminEntry('nope')).toThrow();
  });
});

describe('the nav and the page say the same thing', () => {
  it.each(ADMIN_ENTRIES.map((e) => [e.key]))(
    '%s: its title and subtitle are the entry label and summary',
    (key) => {
      const page = read(key === 'api-keys' ? 'api-keys' : key, '+page.svelte');
      expect(page).toContain(`adminEntry('${key}')`);
      expect(page).toMatch(/title=\{section\.label\(\)\}/);
      expect(page).toMatch(/subtitle=\{section\.summary\(\)\}/);
    }
  );

  it('every header wears the same icon as its nav row, and a tab title', () => {
    for (const e of ADMIN_ENTRIES) {
      const page = read(e.key, '+page.svelte');
      expect(page).toContain('icon={section.icon}');
      expect(page).toContain('<title>');
    }
  });

  it('the layout builds the nav from the registry, one nav for the whole area', () => {
    const layout = read('+layout.svelte');
    expect(layout).toContain('ADMIN_GROUPS');
    expect(layout).toContain('entriesOf(group.key)');
    expect(layout).toContain('adminCrumbs(');
    // the site's own side navigation steps aside on /admin so two navs never stack
    const root = readFileSync(join(__dirname, '../src/routes/+layout.svelte'), 'utf8');
    expect(root).toContain('isAdminArea');
    expect(root.indexOf('{#if !isAdminArea}')).toBeGreaterThan(-1);
    expect(root.indexOf('{#if !isAdminArea}')).toBeLessThan(root.indexOf('<SideNav'));
  });

  it('has four sections, and the documentation is a footer link, not a nav row', () => {
    expect(ADMIN_GROUPS.map((g) => g.key)).toEqual(['members', 'content', 'access', 'platform']);
    expect(ADMIN_GROUPS.map((g) => g.label())).toEqual(['Membres', 'Albums', 'Accès', 'Serveur']);
    const navKeys = ADMIN_GROUPS.flatMap((g) => entriesOf(g.key).map((e) => e.key));
    expect(navKeys).not.toContain('documentation');
    expect(ADMIN_ENTRIES.some((e) => e.key === 'documentation')).toBe(true);
    expect(read('+layout.svelte')).toContain('/admin/documentation');
    // "view as" is an action on a member, not an entry of its own
    expect(ADMIN_ENTRIES.some((e) => e.href.includes('voir-en-tant-que'))).toBe(false);
  });
});

describe('the dashboard', () => {
  it('is one tile per thing to look at, each linking to its page', () => {
    const page = read('+page.svelte');
    for (const key of ['api-keys', 'corbeille', 'medias', 'database']) {
      expect(page).toContain(`adminEntry('${key}')`);
    }
    expect(page).toContain('testid="admin-dashboard"');
    expect(page).toContain('<AdminTiles');
    expect(page).toContain('href: adminEntry(');
  });

  it('reads only cheap local facts on the server, behind the admin gate', () => {
    const server = read('+page.server.ts');
    expect(server).toContain('requireAdminPage');
    expect(server).toContain('listBackups(1)');
    expect(server).toContain('process.uptime()');
  });
});

describe('the documentation lives at /admin/documentation', () => {
  it('is served there', () => {
    expect(existsSync(join(ROUTES, 'documentation/+page.server.ts'))).toBe(true);
    expect(read('documentation/+page.server.ts')).toContain("join(process.cwd(), 'docs', 'wiki')");
  });

  it('is linked from the keys page at its address', () => {
    expect(read('api-keys/+page.svelte')).toContain('href="/admin/documentation"');
  });
});

describe('the admin pages share one gate and keep their hands off timers', () => {
  it.each([
    'users',
    'users/[id]',
    'visibilite',
    'api-keys',
    'database',
    'medias',
    'corbeille',
    'logs',
    'documentation',
  ])('%s loads behind requireAdminPage', (dir) => {
    const file = join(ROUTES, dir, '+page.server.ts');
    if (!existsSync(file)) {
      return;
    }
    expect(read(dir, '+page.server.ts')).toContain('requireAdminPage');
  });

  it('the database page does not read the session from its parent, nor reload on a timer', () => {
    const server = read('database/+page.server.ts');
    expect(server).toContain('requireAdminPage');
    expect(server).not.toContain('parent()');
    expect(server).not.toContain('error(403');
    const page = read('database/+page.svelte');
    expect(page).not.toContain('setTimeout');
    expect(page).not.toContain('location.reload');
    expect(page).toContain('await refreshAll()');
    // refreshAll() reloads page.data: what is shown must follow it, not be captured once
    expect(page).toContain('const health = $derived(data.health);');
    expect(page).toContain('const backups = $derived(data.backups ?? []);');
    expect(page).not.toMatch(/const (health|backups) = data\./);
  });

  it('the users page is an AdminPage', () => {
    const page = read('users/+page.svelte');
    expect(page).toContain('<AdminPage');
    expect(page).not.toContain('class="admin-wrapper"');
  });
});

describe('granting or removing admin', () => {
  it('names the consequence of each, and says nothing for a change that is not about admin', () => {
    expect(roleChangeConsequence('Ada', 'user', 'admin', 'fr')).toContain(
      'deviendra administrateur'
    );
    expect(roleChangeConsequence('Ada', 'user', 'admin', 'fr')).toContain('journal');
    expect(roleChangeConsequence('Ada', 'admin', 'user', 'fr')).toContain(
      'ne sera plus administrateur'
    );
    expect(roleChangeConsequence('Ada', null, 'mitviste', 'fr')).toBeNull();
    expect(roleChangeConsequence('Ada', 'mitviste', 'user', 'fr')).toBeNull();
    expect(roleChangeConsequence('Ada', 'admin', 'admin', 'fr')).toBeNull();
  });

  it('the users page asks for it BEFORE it sends the change', () => {
    const page = read('users/+page.svelte');
    const fn = page.slice(page.indexOf('async function changeRole'));
    expect(fn.indexOf('roleChangeConsequence(')).toBeGreaterThan(-1);
    const asked = fn.indexOf('showConfirm(consequence');
    expect(asked).toBeGreaterThan(-1);
    expect(asked).toBeLessThan(fn.indexOf("method: 'PUT'"));
  });
});

describe('a role change is journaled', () => {
  let dbDir: string;
  let keys: typeof import('#lib/db/api-keys.ts');
  let put: typeof import('../src/routes/api/users/[id]/+server');
  let db: ReturnType<typeof import('#lib/db/database.ts').getDatabase>;

  beforeAll(async () => {
    dbDir = mkdtempSync(join(tmpdir(), 'migallery-admin-hub-'));
    process.env.DATABASE_PATH = join(dbDir, 'hub.db');
    db = (await import('#lib/db/database.ts')).getDatabase();
    keys = await import('#lib/db/api-keys.ts');
    put = await import('../src/routes/api/users/[id]/+server');
    db.prepare('INSERT INTO users (id_user, name, role) VALUES (?, ?, ?)').run(
      'm1',
      'Member',
      'user'
    );
    db.prepare('INSERT INTO users (id_user, name, role) VALUES (?, ?, ?)').run(
      'a1',
      'Admin',
      'admin'
    );
  });
  afterAll(async () => {
    (await import('#lib/db/database.ts')).resetDatabase();
    removeTempDir(dbDir);
  });

  it('PUT writes an update row of the member with the role before and after', async () => {
    const { rawKey } = keys.createApiKey('admin', ['admin']);
    const url = new URL('http://gallery.test/api/users/m1');
    const event = {
      request: new Request(url, {
        method: 'PUT',
        headers: { 'x-api-key': rawKey, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Member', role: 'admin' }),
      }),
      url,
      params: { id: 'm1' },
      locals: {},
      cookies: { get: () => undefined },
      fetch,
      getClientAddress: () => '203.0.113.1',
    } as unknown as RequestEvent;
    const res = await put.PUT(event as never);
    expect(res.status).toBe(200);
    const row = db
      .prepare(
        "SELECT details FROM logs WHERE event_type = 'update' AND target_type = 'user' AND target_id = 'm1'"
      )
      .get() as { details: string };
    expect(JSON.parse(row.details).changes.role).toEqual(['user', 'admin']);
  });
});
