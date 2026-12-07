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
