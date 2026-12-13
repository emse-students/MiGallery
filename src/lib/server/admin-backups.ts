import fs from 'fs';
import path from 'path';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-backups');

/** One backup file on disk: its name, when it was written (epoch ms) and its size in bytes. */
export interface BackupEntry {
  filename: string;
  /** Epoch milliseconds of the last write; the page formats it in the reader's locale. */
  mtime: number;
  size: number;
}

/**
 * The newest backups, newest first. The database page and the dashboard read the SAME listing, so
 * "the last backup" never differs between them. Never throws: an unreadable folder is logged and
 * answers an empty list.
 */
export function listBackups(limit = 10): BackupEntry[] {
  const dir = process.env.BACKUP_DIR || path.join(process.cwd(), 'data', 'backups');
  log.debug('listing backups', { dir, limit });
  try {
    if (!fs.existsSync(dir)) {
      log.debug('backup folder absent: no backups');
      return [];
    }
    return fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('migallery_backup_') && f.endsWith('.db'))
      .map((filename) => {
        const stats = fs.statSync(path.join(dir, filename));
        return { filename, mtime: stats.mtime.getTime(), size: stats.size };
      })
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, limit);
  } catch (e: unknown) {
    log.error('error listing backups', e);
    return [];
  }
}

/**
 * The absolute path of one named backup, or null. The name comes from the query string, so it must
 * be a bare file name of the backup pattern (no folder part, no traversal) AND exist in the backup
 * folder (a symlink leading out of it is refused): anything else is refused and logged, never resolved.
 */
export function resolveBackupFile(filename: string): string | null {
  log.debug('resolving a backup file', { filename });
  if (
    path.basename(filename) !== filename ||
    !filename.startsWith('migallery_backup_') ||
    !filename.endsWith('.db')
  ) {
    log.warn('backup name refused', { filename });
    return null;
  }
  const dir = process.env.BACKUP_DIR || path.join(process.cwd(), 'data', 'backups');
  const full = path.join(dir, filename);
  if (!fs.existsSync(full)) {
    log.warn('backup file not found', { filename });
    return null;
  }
  // A symlink named like a backup must not lead out of the folder: compare the REAL paths, with a
  // separator so that a sibling folder sharing the prefix ("backups-evil") is not "inside".
  try {
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(full);
    const rel = path.relative(realDir, realFile);
    if (path.dirname(realFile) !== realDir || rel.startsWith('..') || path.isAbsolute(rel)) {
      log.warn('backup file resolves outside the backup folder', { filename });
      return null;
    }
  } catch (e: unknown) {
    log.warn('backup file could not be resolved', e);
    return null;
  }
  return full;
}
