/** A route's 500 tells the client nothing of the cause (src/lib/server/route-errors.ts). */
import { describe, it, expect } from 'vitest';
import { internalErrorResponse } from '#lib/server/route-errors.ts';

describe('internalErrorResponse', () => {
  it('answers 500 with a generic message and never the error text', async () => {
    const res = internalErrorResponse('/api/x', new Error('SQLITE_ERROR: no such table: users'));
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).not.toContain('SQLITE');
    expect(JSON.parse(body)).toEqual({ success: false, error: 'Internal Server Error' });
  });
});
