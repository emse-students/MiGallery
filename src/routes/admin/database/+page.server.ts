import type { PageServerLoad } from './$types';
import { requireAdminPage } from '#lib/server/auth.ts';
import { createLogger } from '#lib/server/logger.ts';
import { listBackups } from '#lib/server/admin-backups.ts';
import fs from 'fs';
import path from 'path';

const log = createLogger('admin-database');

export const load: PageServerLoad = ({ locals, cookies, url }) => {
  // The one admin gate of every admin page: a signed-out visitor goes to the sign-in and back, a
  // member who is not an admin goes home (this page used to answer 403 from its parent's session).
  requireAdminPage({ locals, cookies }, url);
  log.debug('loading the server page');

  const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'migallery.db');
  // Bytes, formatted by the page in the reader's locale (formatFileSize).
  let dbSize = 0;
  try {
    dbSize = fs.statSync(DB_PATH).size;
  } catch (e: unknown) {
    log.error('error getting DB size', e);
  }

  // Epoch ms, formatted by the page in the reader's locale; the name is only a download key.
  const backups = listBackups(10).map((b) => ({
    filename: b.filename,
    mtime: b.mtime,
    size: b.size,
  }));

  // The server's own health, read once per load (the refresh button reloads the page data): the
  // page shows uptime, version and ONE memory figure, the rest sits in the collapsed details.
  const mem = process.memoryUsage();
  const health = {
    uptimeSeconds: Math.round(process.uptime()),
    nodeVersion: process.version,
    pid: process.pid,
    memory: {
      rss: mem.rss,
      heapTotal: mem.heapTotal,
      heapUsed: mem.heapUsed,
      external: mem.external,
      arrayBuffers: mem.arrayBuffers,
    },
  };

  return { dbSize, backups, health };
};
