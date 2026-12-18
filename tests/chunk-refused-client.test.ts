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

  it('names the album it uploads into in x-album-id, on the simple and the chunked path', async () => {
    const seen: Array<string | null> = [];
    vi.stubGlobal('fetch', async (_url: string, init?: { method?: string; headers?: unknown }) => {
      if (init?.method === 'POST') {
        seen.push(new Headers(init.headers as HeadersInit).get('x-album-id'));
      }
      return init?.method === 'POST' ? new Response('{}') : new Response('{}', { status: 404 });
    });
    const album = '00000000-0000-4000-8000-000000000901';
    await uploadFileChunked(new File(['x'], 'small.jpg'), undefined, album);
    await uploadFileChunked(
      new File([new Uint8Array(11 * 1024 * 1024)], 'big.mov'),
      undefined,
      album
    );
    await uploadFileChunked(new File(['x'], 'small.jpg'));
    expect(seen[0]).toBe(album);
    expect(seen.at(-2)).toBe(album);
    expect(seen.at(-1)).toBeNull();
  });
});
