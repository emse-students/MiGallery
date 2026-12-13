import { json } from '@sveltejs/kit';

import { ensureError } from '#lib/ts-utils.ts';
import type { RequestHandler } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { requireScope } from '#lib/server/permissions.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('health');

/**
 * GET /api/health
 * Health check endpoint - verifies the API and DB are operational
 */
export const GET: RequestHandler = async (event) => {
  await requireScope(event, 'public');
  try {
    const db = getDatabase();
    db.prepare('SELECT 1').get();

    return json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      database: 'connected',
    });
  } catch (e: unknown) {
    log.error('health check: the database did not answer', ensureError(e));
    return json(
      {
        status: 'error',
        timestamp: new Date().toISOString(),
        database: 'disconnected',
        error: 'Database unavailable',
      },
      { status: 503 }
    );
  }
};
