import type { PageServerLoad } from './$types';
import { requireAdminPage } from '#lib/server/auth.ts';
import { getDatabase } from '#lib/db/database.ts';
import { createLogger } from '#lib/server/logger.ts';
import fs from 'fs';
import path from 'path';

const log = createLogger('admin-database');

export const load: PageServerLoad = ({ locals, cookies, url }) => {
  // The one admin gate of every admin page: a signed-out visitor goes to the sign-in and back, a
  // member who is not an admin goes home (this page used to answer 403 from its parent's session).
  requireAdminPage({ locals, cookies }, url);

  const db = getDatabase();

  const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
  const albumCount = db.prepare('SELECT COUNT(*) as count FROM albums').get() as { count: number };
  const adminCount = db.prepare("SELECT COUNT(*) as count FROM users WHERE role='admin'").get() as {
    count: number;
  };

  const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'migallery.db');
  // Bytes, formatted by the page in the reader's locale (formatFileSize).
  let dbSize = 0;
  try {
    dbSize = fs.statSync(DB_PATH).size;
  } catch (e: unknown) {
    log.error('error getting DB size', e);
  }

  const BACKUP_DIR = process.env.BACKUP_DIR || path.join(process.cwd(), 'data', 'backups');
  let backups: Array<{ filename: string; date: string; size: number }> = [];

  try {
    if (fs.existsSync(BACKUP_DIR)) {
      const files = fs
        .readdirSync(BACKUP_DIR)
        .filter((f) => f.startsWith('migallery_backup_') && f.endsWith('.db'))
        .map((f) => {
          const filePath = path.join(BACKUP_DIR, f);
          const stats = fs.statSync(filePath);
          return {
            filename: f,
            date: new Date(stats.mtime).toLocaleString('fr-FR'),
            size: stats.size,
            time: stats.mtime,
          };
        })
        .sort((a, b) => b.time.getTime() - a.time.getTime())
        .slice(0, 10);

      backups = files.map(({ filename, date, size }) => ({ filename, date, size }));
    }
  } catch (e: unknown) {
    log.error('error listing backups', e);
  }

  return {
    stats: {
      users: userCount.count,
      albums: albumCount.count,
      admins: adminCount.count,
      size: dbSize,
    },
    backups,
  };
};
