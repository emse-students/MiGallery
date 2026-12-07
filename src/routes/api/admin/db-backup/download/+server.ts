import { error } from '@sveltejs/kit';
import fs from 'fs';
import type { RequestHandler } from './$types';
import { requireScope } from '#lib/server/permissions.ts';
import { resolveBackupFile } from '#lib/server/admin-backups.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-db-backup-download');

/**
 * GET /api/admin/db-backup/download?filename=migallery_backup_....db
 * One stored backup as a download. Admin scope only; the name is resolved by
 * `resolveBackupFile`, which refuses anything but a bare backup file name that exists.
 */
export const GET: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  const filename = event.url.searchParams.get('filename') ?? '';
  log.debug('backup download requested', { filename });

  const full = resolveBackupFile(filename);
  if (!full) {
    throw error(404, 'Backup file not found');
  }
  try {
    const buffer = fs.readFileSync(full);
    return new Response(buffer, {
      headers: {
        'Content-Type': 'application/x-sqlite3',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': buffer.length.toString(),
      },
    });
  } catch (err: unknown) {
    log.error('backup download failed', err);
    throw error(500, 'Failed to read the backup');
  }
};
