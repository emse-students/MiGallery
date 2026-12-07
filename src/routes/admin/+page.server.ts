import type { PageServerLoad } from './$types';
import { requireAdminPage } from '#lib/server/auth.ts';
import { listApiKeys } from '#lib/db/api-keys.ts';
import { describeKey, type KeyFacts } from '#lib/api-key-describe.ts';
import { listBackups } from '#lib/server/admin-backups.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-dashboard');

/**
 * The dashboard reads only cheap local facts here (keys to check, last backup, uptime); the bin and
 * the media anomalies cost an upstream round trip each, so the page asks for them after it shows.
 */
export const load: PageServerLoad = ({ locals, cookies, url }) => {
  requireAdminPage({ locals, cookies }, url);

  let keysToCheck: number | null = null;
  try {
    const now = Date.now();
    keysToCheck = listApiKeys().filter(
      (k) => describeKey(k as unknown as KeyFacts, now).review.length > 0
    ).length;
  } catch (e: unknown) {
    log.error('could not count the keys to check', e);
  }

  const last = listBackups(1)[0] ?? null;
  log.debug('dashboard loaded', { keysToCheck, hasBackup: last !== null });
  return {
    keysToCheck,
    lastBackup: last ? { mtime: last.mtime, size: last.size } : null,
    uptimeSeconds: Math.round(process.uptime()),
  };
};
