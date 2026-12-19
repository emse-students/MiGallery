/**
 * The merged server page (`/admin/database`: Sauvegardes, Santé, Zone de danger), the backup
 * download, the redirect from the retired health page and the trash page's context. Pure pieces
 * run for real; the pages (no DOM here) are read as source for what they must carry.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { memoryStatus } from '#lib/admin/dashboard.ts';
import { purgeDate } from '#lib/admin/trash.ts';
import { ADMIN_ENTRIES, adminEntry } from '#lib/admin/admin-sections.ts';

vi.mock('#lib/server/auth.ts', () => ({ requireAdminPage: () => ({}) }));

const ROUTES = join(__dirname, '../src/routes');
const read = (p: string) => readFileSync(join(ROUTES, p), 'utf8');

let dir: string;
let backups: typeof import('#lib/server/admin-backups.ts');

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'migallery-admin-server-'));
  process.env.BACKUP_DIR = dir;
  process.env.DATABASE_PATH = join(dir, 'x.db');
  writeFileSync(join(dir, 'migallery_backup_2026-12-01.db'), 'abc');
  writeFileSync(join(dir, 'other.db'), 'zzz');
  backups = await import('#lib/server/admin-backups.ts');
});
afterAll(() => removeTempDir(dir));

describe('the memory figure', () => {
  it('reads normal under 1 GiB, high from 1 GiB, very high from 2 GiB', () => {
    const gib = 1024 ** 3;
    expect(memoryStatus(gib - 1)).toBe('ok');
    expect(memoryStatus(gib)).toBe('watch');
    expect(memoryStatus(2 * gib - 1)).toBe('watch');
    expect(memoryStatus(2 * gib)).toBe('high');
  });
});

describe('a backup download', () => {
  it('resolves only a bare backup name that exists', () => {
    expect(backups.resolveBackupFile('migallery_backup_2026-12-01.db')).toBe(
      join(dir, 'migallery_backup_2026-12-01.db')
    );
    expect(backups.resolveBackupFile('migallery_backup_nope.db')).toBeNull();
    expect(backups.resolveBackupFile('other.db')).toBeNull();
    expect(backups.resolveBackupFile('../migallery_backup_2026-12-01.db')).toBeNull();
    expect(backups.resolveBackupFile('sub/migallery_backup_x.db')).toBeNull();
    expect(backups.resolveBackupFile('')).toBeNull();
  });
});

describe('the server page', () => {
  it('loads backups as epoch times with sizes, plus the health figures', async () => {
    const mod = await import('../src/routes/admin/database/+page.server');
    const out = (await mod.load({
      locals: {},
      cookies: { get: () => undefined },
      url: new URL('http://gallery.test/admin/database'),
    } as never)) as {
      backups: { filename: string; mtime: number; size: number }[];
      health: { uptimeSeconds: number; memory: { rss: number } };
    };
    expect(out.backups).toHaveLength(1);
    expect(out.backups[0]).toMatchObject({ filename: 'migallery_backup_2026-12-01.db', size: 3 });
    expect(typeof out.backups[0].mtime).toBe('number');
    expect(out.health.memory.rss).toBeGreaterThan(0);
    // the user and album counts were duplicated on the dashboard and the members pages
    expect(Object.keys(out)).not.toContain('stats');
  });

  it('has the three sections, a confirmed restore, a download link and a plain export label', () => {
    const page = read('admin/database/+page.svelte');
    for (const id of ['sauvegardes', 'sante', 'zone-de-danger']) {
      expect(page).toContain(`id="${id}"`);
    }
    expect(page).toContain('showConfirm(');
    expect(page).toContain('/api/admin/db-backup/download?filename=');
    expect(page).toContain('<details class="tech">');
    const fr = JSON.parse(readFileSync(join(__dirname, '../messages/fr.json'), 'utf8'));
    expect(fr.db_export_btn).not.toContain('SQL');
  });

  it('retires the health page: no registry entry, a permanent redirect to the server page', async () => {
    expect(ADMIN_ENTRIES.some((e) => e.key === 'metrics')).toBe(false);
    expect(existsSync(join(ROUTES, 'admin/metrics/+page.svelte'))).toBe(false);
    expect(adminEntry('database').group).toBe('platform');
    const { GET } = await import('../src/routes/admin/metrics/+server');
    let thrown: { status?: number; location?: string } = {};
    try {
      (GET as never as () => void)();
    } catch (e) {
      thrown = e as typeof thrown;
    }
    expect(thrown).toMatchObject({ status: 308, location: '/admin/database' });
  });
});

describe('the trash page', () => {
  it('dates the purge from the deletion and the retention', () => {
    expect(purgeDate('2026-12-01T00:00:00.000Z', 30)).toBe('2026-12-31T00:00:00.000Z');
    expect(purgeDate(undefined, 30)).toBeNull();
    expect(purgeDate('not a date', 30)).toBeNull();
  });

  it('shows the origin, the dates and a placeholder for a missing media', () => {
    const page = read('admin/corbeille/+page.svelte');
    expect(page).toContain('m.trash_origin(');
    expect(page).toContain('m.trash_origin_unknown()');
    expect(page).toContain('data-testid="trash-missing-media"');
    expect(page).toContain('m.trash_purge_on(');
    expect(page).toContain('/api/admin/trash-context');
  });

  it('pages the bin and reads the details of ONE page, never of the whole bin', () => {
    const page = read('admin/corbeille/+page.svelte');
    expect(page).toContain('paginate(ids');
    expect(page).toContain('loadDetails(pageIds)');
    expect(page).not.toContain('allAssetIds');
  });

  it('confirms a restore and a purge through the shared confirmation, with no utility classes', () => {
    const page = read('admin/corbeille/+page.svelte');
    expect(page.match(/showConfirm\(/g)?.length).toBeGreaterThanOrEqual(2);
    expect(page).not.toContain('<Modal');
    expect(page).not.toMatch(/class="[^"]*\b(bg-|text-white|px-|py-|rounded-)/);
  });

  it('moves the orphan covers to the medias page, with loading and error states', () => {
    const medias = read('admin/medias/+page.svelte');
    expect(medias).toContain('/api/admin/covers-prune');
    expect(medias).toContain('<ErrorState');
    expect(medias).toContain('<LoadingState');
    expect(read('admin/database/+page.svelte')).not.toContain('covers-prune');
  });
});
