import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { logEvent } from '#lib/server/logs.ts';
import { requireScope } from '#lib/server/permissions.ts';
import { parseRights } from '#lib/server/association-members.ts';
import {
  managerRefusalStatus,
  managerRemoveMember,
  managerSetMember,
  type ManagerChangeResult,
} from '#lib/server/association-managers.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('association-members-manager');

/**
 * The caller of this route: a signed-in session. An API key is no member of any association, so it
 * is refused here (403); the platform admin's tool is `/api/admin/associations/[id]/members`.
 */
async function requireSessionUser(event: Parameters<RequestHandler>[0]) {
  const auth = await requireScope(event, 'write');
  if (auth.viaApiKey || !auth.user) {
    log.warn('association manager route refused: a key is not a member', {
      path: event.url.pathname,
    });
    throw error(403, 'Association manager session required');
  }
  return auth.user;
}

/** Read `{ userId, rights? }` from the body; null when the body is not that. */
async function readBody(
  event: Parameters<RequestHandler>[0]
): Promise<{ userId: string; rights: unknown } | null> {
  try {
    const body = (await event.request.json()) as { userId?: unknown; rights?: unknown };
    if (typeof body.userId !== 'string' || body.userId.trim() === '') {
      return null;
    }
    return { userId: body.userId.trim(), rights: body.rights };
  } catch (e) {
    log.warn('association manager body is not JSON', (e as Error).message);
    return null;
  }
}

/** The refusal as an HTTP answer, with the typed reason the page words in its own language. */
function refusalResponse(result: Extract<ManagerChangeResult, { ok: false }>): Response {
  log.info('association manager change refused', { refusal: result.refusal });
  return json({ error: result.refusal }, { status: managerRefusalStatus(result.refusal) });
}

/**
 * POST /api/associations/[id]/members: a MANAGER of the association (a member holding
 * `manage_members`) adds a member or changes a member's rights. Body `{ userId, rights? }`. The
 * grant ceiling and the last-manager guard apply (`association-managers.ts`); the write and its
 * journal row are the admin route's (`association_member_set`).
 */
export const POST: RequestHandler = async (event) => {
  const user = await requireSessionUser(event);
  const body = await readBody(event);
  if (!body) {
    return json({ error: 'userId is required' }, { status: 400 });
  }
  const rights = parseRights(body.rights);
  if (rights === 'invalid') {
    log.warn('association manager refused: rights are not booleans');
    return json({ error: 'rights is an object of booleans' }, { status: 400 });
  }
  const result = managerSetMember(getDatabase(), user, event.params.id, body.userId, rights);
  if (!result.ok) {
    return refusalResponse(result);
  }
  logEvent(event, 'association_member_set', 'association', event.params.id, {
    userId: body.userId,
    created: result.created,
    rights,
  });
  return json({ success: true, created: result.created });
};

/** DELETE /api/associations/[id]/members: a manager removes a member (body `{ userId }`). */
export const DELETE: RequestHandler = async (event) => {
  const user = await requireSessionUser(event);
  const body = await readBody(event);
  if (!body) {
    return json({ error: 'userId is required' }, { status: 400 });
  }
  const result = managerRemoveMember(getDatabase(), user, event.params.id, body.userId);
  if (!result.ok) {
    return refusalResponse(result);
  }
  logEvent(event, 'association_member_removed', 'association', event.params.id, {
    userId: body.userId,
  });
  return json({ success: true });
};
