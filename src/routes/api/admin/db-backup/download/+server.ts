import { error } from '@sveltejs/kit';
import fs from 'fs';
import { Readable } from 'node:stream';
import type { RequestHandler } from './$types';
import { requireScope } from '#lib/server/permissions.ts';
import { resolveBackupFile } from '#lib/server/admin-backups.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-db-backup-download');

/**
 * GET /api/admin/db-backup/download?filename=migallery_backup_....db
 * One stored backup as a download, streamed from disk (a backup is ~100 MB: never held in memory).
 * Admin scope only; the name is resolved by `resolveBackupFile`, which refuses anything but a bare
 * backup file name that exists inside the backup folder.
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
    const size = fs.statSync(full).size;
    log.debug('streaming a backup', { filename, size });
    const stream = Readable.toWeb(fs.createReadStream(full)) as unknown as ReadableStream;
    return new Response(stream, {
      headers: {
        'Content-Type': 'application/x-sqlite3',
        // RFC 5987: the encoded name cannot carry a quote or a line break into the header.
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Content-Length': size.toString(),
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: unknown) {
    log.error('backup download failed', err);
    throw error(500, 'Failed to read the backup');
  }
};
