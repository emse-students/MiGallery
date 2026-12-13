/**
 * The backup routes and the trash context, run as handlers against a throwaway folder:
 * GET /api/admin/db-backup/download, POST /api/admin/db-restore (name resolution only),
 * resolveBackupFile, loadTrashContext and POST /api/admin/trash-context.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';

const warn = vi.hoisted(() => vi.fn());
vi.mock('#lib/server/permissions.ts', () => ({
  requireScope: async () => ({ user: null, grantedScope: 'admin', viaApiKey: true }),
}));
vi.mock('#lib/server/logger.ts', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }),
}));
vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));
vi.mock('#lib/db/database.ts', () => ({ resetDatabase: vi.fn() }));

let root: string;
let dir: string;
let backups: typeof import('#lib/server/admin-backups.ts');
let download: typeof import('../src/routes/api/admin/db-backup/download/+server');
let restore: typeof import('../src/routes/api/admin/db-restore/+server');
let trashRoute: typeof import('../src/routes/api/admin/trash-context/+server');
let trash: typeof import('#lib/server/trash-context.ts');

const NAME = 'migallery_backup_2026-12-01.db';
const UUID = '123e4567-e89b-12d3-a456-426614174000';

const failure = async (fn: () => unknown): Promise<{ status?: number }> => {
  try {
    await fn();
  } catch (e) {
    return e as { status?: number };
  }
  throw new Error('expected a refusal');
};
const dl = (filename: string) =>
  download.GET({
    url: new URL(
      `http://g.test/api/admin/db-backup/download?filename=${encodeURIComponent(filename)}`
    ),
  } as never);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'migallery-backup-routes-'));
  dir = join(root, 'backups');
  mkdirSync(dir);
  mkdirSync(join(root, 'backups-evil'));
  writeFileSync(join(dir, NAME), 'sqlite-bytes');
  writeFileSync(join(dir, 'notes.db'), 'x');
  writeFileSync(join(root, 'backups-evil', 'migallery_backup_evil.db'), 'evil');
  writeFileSync(join(root, 'secret.db'), 'secret');
  try {
    symlinkSync(join(root, 'secret.db'), join(dir, 'migallery_backup_link.db'));
  } catch {
    // symlinks need a privilege on some Windows setups; the symlink test then skips itself
  }
  process.env.BACKUP_DIR = dir;
  process.env.DATABASE_PATH = join(root, 'x.db');
  backups = await import('#lib/server/admin-backups.ts');
  download = await import('../src/routes/api/admin/db-backup/download/+server');
  restore = await import('../src/routes/api/admin/db-restore/+server');
  trashRoute = await import('../src/routes/api/admin/trash-context/+server');
  trash = await import('#lib/server/trash-context.ts');
});
afterAll(() => removeTempDir(root));
beforeEach(() => warn.mockClear());

describe('resolveBackupFile', () => {
  it('refuses a symlink leading out of the folder', (ctx) => {
    try {
      readFileSync(join(dir, 'migallery_backup_link.db'));
    } catch {
      return ctx.skip();
    }
    expect(backups.resolveBackupFile('migallery_backup_link.db')).toBeNull();
    expect(backups.resolveBackupFile(NAME)).toBe(join(dir, NAME));
  });

  it('refuses a sibling folder that shares the prefix', () => {
    process.env.BACKUP_DIR = join(root, 'backups-evil');
    try {
      expect(backups.resolveBackupFile('migallery_backup_evil.db')).toBe(
        join(root, 'backups-evil', 'migallery_backup_evil.db')
      );
      expect(backups.resolveBackupFile('../backups/' + NAME)).toBeNull();
    } finally {
      process.env.BACKUP_DIR = dir;
    }
    expect(backups.resolveBackupFile('../backups-evil/migallery_backup_evil.db')).toBeNull();
  });
});

describe('GET /api/admin/db-backup/download', () => {
  it('answers 404 on a bad name', async () => {
    expect((await failure(() => dl('notes.db'))).status).toBe(404);
    expect((await failure(() => dl('../secret.db'))).status).toBe(404);
    expect((await failure(() => dl('migallery_backup_missing.db'))).status).toBe(404);
  });

  it('streams the file with no-store, a length and an RFC 5987 name', async () => {
    const res = (await dl(NAME)) as Response;
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-length')).toBe('12');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent(NAME)}`
    );
    expect(await res.text()).toBe('sqlite-bytes');
  });
});

describe('POST /api/admin/db-restore', () => {
  const post = (filename: string) =>
    restore.POST({
      request: new Request('http://g.test/api/admin/db-restore', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ filename }),
      }),
    } as never);

  it('refuses a file that is not a backup of the folder', async () => {
    expect((await failure(() => post('notes.db'))).status).toBe(404);
    expect((await failure(() => post('../backups-evil/migallery_backup_evil.db'))).status).toBe(
      404
    );
  });

  it('restores a real backup', async () => {
    const res = (await post(NAME)) as Response;
    expect((await res.json()).success).toBe(true);
    expect(readFileSync(join(root, 'x.db'), 'utf8')).toBe('sqlite-bytes');
  });
});

describe('loadTrashContext', () => {
  const answer = (body: unknown, ok = true) =>
    ({ ok, status: ok ? 200 : 503, json: async () => body }) as Response;

  it('reads the retention and the album names', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.includes('/server/config') ? answer({ trashDays: 7 }) : answer([{ albumName: 'Gala' }])
    );
    const out = await trash.loadTrashContext(fetchFn as never, [UUID]);
    expect(out).toEqual({ trashDays: 7, albums: { [UUID]: ['Gala'] } });
  });

  it('falls back to 30 days with ONE warning when the config is unreadable', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.includes('/server/config') ? answer({}, false) : answer([])
    );
    const out = await trash.loadTrashContext(fetchFn as never, [UUID]);
    expect(out.trashDays).toBe(30);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('logs a failing photo server once per request, not once per id', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes('/server/config')) return answer({ trashDays: 10 });
      throw new Error('down');
    });
    const ids = [UUID, UUID.replace('4000', '4001'), UUID.replace('4000', '4002')];
    const out = await trash.loadTrashContext(fetchFn as never, ids);
    expect(out.albums[ids[0]]).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('answers empty albums for no ids', async () => {
    const fetchFn = vi.fn(async () => answer({ trashDays: 5 }));
    expect(await trash.loadTrashContext(fetchFn as never, [])).toEqual({
      trashDays: 5,
      albums: {},
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/admin/trash-context', () => {
  const post = (ids: unknown) =>
    trashRoute.POST({
      request: new Request('http://g.test/api/admin/trash-context', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids }),
      }),
      fetch: async (url: string) => ({
        ok: true,
        status: 200,
        json: async () => (url.includes('/server/config') ? { trashDays: 9 } : []),
      }),
    } as never);

  it('refuses 51 ids and a non-UUID', async () => {
    const many = Array.from({ length: 51 }, () => UUID);
    expect((await failure(() => post(many))).status).toBe(400);
    expect((await failure(() => post(['not-a-uuid']))).status).toBe(400);
    expect((await failure(() => post('nope'))).status).toBe(400);
  });

  it('accepts 50 UUIDs', async () => {
    const res = (await post(Array.from({ length: 50 }, () => UUID))) as Response;
    expect((await res.json()).trashDays).toBe(9);
  });
});
