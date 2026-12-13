import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireScope } from '#lib/server/permissions.ts';
import { performBackup } from '#lib/server/backup.ts';

import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-db-backup');
export const POST: RequestHandler = async (event) => {
  await requireScope(event, 'admin');

  const result = performBackup();

  if (!result.success) {
    log.error('Manual backup failed:', result.message);
    throw error(500, 'Backup failed');
  }

  return json({
    success: true,
    message: result.message,
    backupPath: result.backupPath,
  });
};
