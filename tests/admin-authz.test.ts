/**
 * The admin list and member pages refuse a non-admin, through the REAL guard (`requireAdminPage`):
 * only the session lookup is faked, so removing the guard from a load makes these tests fail. A
 * source grep (admin-hub.test.ts) cannot prove the refusal; calling the load does.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let session: { user: { id_user: string; role: string }; realUser: unknown } | null = null;
vi.mock('#lib/session.ts', () => ({ getSession: () => session }));

const ctx = (path: string, params: Record<string, string> = {}) =>
  ({
    locals: {},
    cookies: { get: () => undefined },
    params,
    url: new URL(`http://gallery.test${path}`),
  }) as never;

const loads: Array<[string, () => Promise<{ load: (e: never) => unknown }>, string, object]> = [
  [
    'users/[id]',
    () => import('../src/routes/admin/users/[id]/+page.server'),
    '/admin/users/x',
    { id: 'x' },
  ],
  ['users', () => import('../src/routes/admin/users/+page.server'), '/admin/users', {}],
  [
    'associations',
    () => import('../src/routes/admin/associations/+page.server'),
    '/admin/associations',
    {},
  ],
  [
    'visibilite',
    () => import('../src/routes/admin/visibilite/+page.server'),
    '/admin/visibilite',
    {},
  ],
];

function refusal(run: () => unknown): { status: number; location: string } {
  try {
    run();
  } catch (e) {
    return e as { status: number; location: string };
  }
  throw new Error('the load did not refuse');
}

describe.each(loads)('%s refuses anyone who is not an admin', (_name, importer, path, params) => {
  beforeEach(() => {
    session = null;
  });

  it('bounces an anonymous visitor to the login', async () => {
    const { load } = await importer();
    const r = refusal(() => load(ctx(path, params as Record<string, string>)));
    expect(r.status).toBe(303);
    expect(r.location).not.toBe('/');
  });

  it.each(['user', 'mitviste'])('sends a %s home', async (role) => {
    session = { user: { id_user: 'u', role }, realUser: { id_user: 'u', role } };
    const { load } = await importer();
    const r = refusal(() => load(ctx(path, params as Record<string, string>)));
    expect(r).toMatchObject({ status: 303, location: '/' });
  });
});
