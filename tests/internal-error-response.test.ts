/** A route's 500 tells the client nothing of the cause (src/lib/server/route-errors.ts). */
import { describe, it, expect } from 'vitest';
import { internalErrorResponse } from '#lib/server/route-errors.ts';
import type { Logger } from '#lib/server/logger.ts';

describe('internalErrorResponse', () => {
  it('answers 500 with a generic message and never the error text', async () => {
    const logged: unknown[][] = [];
    const log = { error: (...a: unknown[]) => logged.push(a) } as unknown as Logger;
    const cause = new Error('SQLITE_ERROR: no such table: users');
    const res = internalErrorResponse(log, 'GET /api/x error', cause);
    // One line per failure, on the caller's logger, carrying the cause.
    expect(logged).toEqual([['GET /api/x error', cause]]);
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).not.toContain('SQLITE');
    expect(JSON.parse(body)).toEqual({ success: false, error: 'Internal Server Error' });
  });
});
