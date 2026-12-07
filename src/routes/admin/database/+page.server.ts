import type { PageServerLoad } from './$types';
import { requireAdminPage } from '#lib/server/auth.ts';
import { getDatabase } from '#lib/db/database.ts';
import { createLogger } from '#lib/server/logger.ts';
import { listBackups } from '#lib/server/admin-backups.ts';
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

  const backups = listBackups(10).map((b) => ({
    filename: b.filename,
    date: new Date(b.mtime).toLocaleString('fr-FR'),
    size: b.size,
  }));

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
