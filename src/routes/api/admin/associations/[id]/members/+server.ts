import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDatabase } from '#lib/db/database.ts';
import { logEvent } from '#lib/server/logs.ts';
import { requireScope } from '#lib/server/permissions.ts';
import {
  parseRights,
  removeAssociationMember,
  setAssociationMember,
  type MemberChangeResult,
} from '#lib/server/association-members.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('admin-association-members');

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
    log.warn('association member body is not JSON', (e as Error).message);
    return null;
  }
}

/** The refusal as an HTTP answer. */
function refusalResponse(result: Extract<MemberChangeResult, { ok: false }>): Response {
  log.info('association member change refused', { refusal: result.refusal });
  return json({ error: result.refusal }, { status: 404 });
}

/**
 * POST /api/admin/associations/[id]/members (PLATFORM ADMIN ONLY - an association member, a mitviste
 * included, cannot add anyone: owner decision 2026-12-07). Body `{ userId, rights? }`: adds the
 * member, or changes the rights of one who is already in. Rights not stated keep the stored value
 * (an existing member) or default to upload only (a new one).
 */
export const POST: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  const body = await readBody(event);
  if (!body) {
    return json({ error: 'userId is required' }, { status: 400 });
  }
  const rights = parseRights(body.rights);
  if (rights === 'invalid') {
    log.warn('association member refused: rights are not booleans');
    return json({ error: 'rights is an object of booleans' }, { status: 400 });
  }
  const result = setAssociationMember(getDatabase(), event.params.id, body.userId, rights);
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

/**
 * DELETE /api/admin/associations/[id]/members (PLATFORM ADMIN ONLY). Body `{ userId }`: removes the
 * member from the association; the account itself is untouched.
 */
export const DELETE: RequestHandler = async (event) => {
  await requireScope(event, 'admin');
  const body = await readBody(event);
  if (!body) {
    return json({ error: 'userId is required' }, { status: 400 });
  }
  const result = removeAssociationMember(getDatabase(), event.params.id, body.userId);
  if (!result.ok) {
    return refusalResponse(result);
  }
  logEvent(event, 'association_member_removed', 'association', event.params.id, {
    userId: body.userId,
  });
  if (result.labelCleared) {
    // Journaled like any role change (the users page feed prints it "role: mitviste -> user").
    logEvent(event, 'update', 'user', body.userId, {
      changes: { role: ['mitviste', 'user'] },
      reason: 'membership_removed',
    });
  }
  return json({ success: true });
};
