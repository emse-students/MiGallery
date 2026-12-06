import type { RequestEvent } from '@sveltejs/kit';
import { error } from '@sveltejs/kit';
import { requireScope } from '#lib/server/permissions.ts';
import { isImpersonating } from '#lib/server/auth.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('avatar-candidates-guard');

/**
 * Who may read the avatar candidates of member `id`: a server key (`read`, NOT album-scoped: the
 * default of `requireScope`), which Canari uses after authenticating the member itself and asking
 * for that member alone, or the member's own session. Never another member's session, an admin's
 * included, and never an impersonated one - the picker shows a member's faces to that member alone.
 */
export async function requireCandidatesAccess(event: RequestEvent, id: string): Promise<void> {
  const auth = await requireScope(event, 'read');
  if (auth.viaApiKey) return;
  if (isImpersonating(event) || auth.user?.id_user !== id) {
    log.warn('avatar candidates of another member refused');
    throw error(403, 'Forbidden');
  }
}
