/**
 * The retention of pre-migration snapshots (`pruneMigrationSnapshots`, called by the daily backup
 * rotation): an old one is pruned, a fresh one kept, and anything that is not EXACTLY a name
 * `backupBeforeMigration` produces is never touched.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { removeTempDir } from './test-helpers';
import {
  MIGRATION_SNAPSHOT_MAX_AGE_MS,
  MIGRATION_SNAPSHOT_NAME,
  pruneMigrationSnapshots,
} from '#lib/db/migration-snapshot-retention.ts';

let dir: string;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 20);

function put(name: string, ageMs: number) {
  const file = join(dir, name);
  writeFileSync(file, 'x');
  const t = (NOW - ageMs) / 1000;
  utimesSync(file, t, t);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'migallery-snapshots-'));
});
afterEach(() => removeTempDir(dir));

describe('pruneMigrationSnapshots', () => {
  const OLD = 'migallery_pre_campus_labels_2026-12-01T10-20-30-123Z.db';
  const FRESH = 'migallery_pre_photos_id_retirement_2026-12-19T10-20-30-123Z.db';

  it('prunes a snapshot older than the horizon and keeps a fresh one', () => {
    put(OLD, MIGRATION_SNAPSHOT_MAX_AGE_MS + DAY);
    put(FRESH, DAY);
    expect(pruneMigrationSnapshots(dir, NOW)).toBe(1);
    expect(existsSync(join(dir, OLD))).toBe(false);
    expect(existsSync(join(dir, FRESH))).toBe(true);
  });

  it('never touches a hand-made or daily-backup file, however old', () => {
    const others = [
      'migallery_pre-fisa',
      'pre-manual-cleanup-2026-01-02T03-04-05-678Z.db',
      'migallery_backup_pre-wp3a_2026-08-01T10-20-30-123Z.db',
      'migallery_backup_2026-11-01_10-20-30.db',
      'migallery_pre_campus_labels_2026-12-01T10-20-30-123Z.db.tmp',
      'migallery_pre_campus_labels_notes.db',
      'MIGALLERY_PRE_X_2026-12-01T10-20-30-123Z.db',
      'migallery_pre_x_2026-12-01T10-20-30-123Z.db.bak',
    ];
    for (const name of others) put(name, 400 * DAY);
    expect(pruneMigrationSnapshots(dir, NOW)).toBe(0);
    expect(readdirSync(dir).sort()).toEqual([...others].sort());
  });

  it('is a no-op on a missing folder and never throws', () => {
    expect(pruneMigrationSnapshots(join(dir, 'absent'), NOW)).toBe(0);
  });
});

describe('the name backupBeforeMigration writes', () => {
  it('matches the retention allowlist, so a format change cannot silently disable pruning', async () => {
    const live = new Database(join(dir, 'live.db'));
    live.exec('CREATE TABLE users (id_user TEXT); CREATE TABLE albums (id TEXT);');
    live.exec("INSERT INTO users VALUES ('u1')");
    process.env.BACKUP_DIR = join(dir, 'snapshots');
    try {
      // Imported late: backup.ts reads its environment at load.
      const { backupBeforeMigration } = await import('#lib/db/migration-backup.ts');
      const target = backupBeforeMigration(
        live as never,
        'migallery_pre_round_trip_',
        'round trip'
      );
      expect(target).not.toBeNull();
      const name = target!.split(/[\\/]/).pop()!;
      expect(name).toMatch(MIGRATION_SNAPSHOT_NAME);
    } finally {
      delete process.env.BACKUP_DIR;
      live.close();
    }
  });
});

describe('the daily backup rotation', () => {
  it('prunes the old snapshots and leaves the hand-made file, in the same run', async () => {
    const dbFile = join(dir, 'live.db');
    writeFileSync(dbFile, 'db');
    const backups = join(dir, 'backups');
    process.env.DATABASE_PATH = dbFile;
    process.env.BACKUP_DIR = backups;
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(backups);
      const old = 'migallery_pre_campus_labels_2020-01-01T00-00-00-000Z.db';
      const mine = 'migallery_pre-fisa';
      for (const n of [old, mine]) {
        writeFileSync(join(backups, n), 'x');
        utimesSync(join(backups, n), 1_000_000_000, 1_000_000_000);
      }
      vi.resetModules(); // backup.ts reads its environment at load
      const backup = await import('#lib/server/backup.ts');
      expect(backup.performBackup().success).toBe(true);
      expect(existsSync(join(backups, old))).toBe(false);
      expect(existsSync(join(backups, mine))).toBe(true);
    } finally {
      delete process.env.BACKUP_DIR;
    }
  });
});
