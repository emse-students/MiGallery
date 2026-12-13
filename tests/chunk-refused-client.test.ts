/** A chunk the server refuses (400, 413) fails the upload at once, typed, instead of being retried. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ChunkRefusedError, uploadFileChunked } from '#lib/album-operations.ts';

afterEach(() => vi.unstubAllGlobals());

describe('uploadFileChunked', () => {
  for (const status of [400, 413]) {
    it(`throws a ChunkRefusedError on a ${status} chunk and sends no further chunk`, async () => {
      const calls: string[] = [];
      vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
        calls.push(`${init?.method ?? 'GET'} ${url}`);
        return init?.method === 'POST'
          ? new Response('no', { status })
          : new Response('{}', { status: 404 });
      });
      const file = new File([new Uint8Array(11 * 1024 * 1024)], 'big.mov');
      await expect(uploadFileChunked(file)).rejects.toBeInstanceOf(ChunkRefusedError);
      expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(1);
    });
  }
});
