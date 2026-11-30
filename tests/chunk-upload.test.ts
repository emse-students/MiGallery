/** The bounds a chunked-upload request is judged by (src/lib/server/chunk-upload.ts). */
import { describe, it, expect } from 'vitest';
import {
  CHUNK_SIZE,
  MAX_CHUNKS,
  isChunkFileId,
  parseChunkHeaders,
  refuseChunkBody,
} from '#lib/server/chunk-upload.ts';

describe('parseChunkHeaders', () => {
  it('reads whole numbers and defaults to a single first chunk', () => {
    expect(parseChunkHeaders('3', '10')).toEqual({ chunkIndex: 3, totalChunks: 10 });
    expect(parseChunkHeaders(null, null)).toEqual({ chunkIndex: 0, totalChunks: 1 });
  });

  it('refuses what is not a whole number, or is out of range', () => {
    for (const [i, t] of [
      ['-1', '2'],
      ['1.5', '2'],
      ['x', '2'],
      ['', '2'],
      ['0', '0'],
      ['0', String(MAX_CHUNKS + 1)],
      ['2', '2'],
    ] as const) {
      expect(parseChunkHeaders(i, t)).toMatchObject({ status: 400 });
    }
  });
});

describe('refuseChunkBody', () => {
  it('allows a chunk within its size and the announced total', () => {
    expect(refuseChunkBody(CHUNK_SIZE, 0, 2)).toBeNull();
    expect(refuseChunkBody(10, CHUNK_SIZE, 2)).toBeNull();
  });
  it('refuses an oversized chunk and an append past the announced total', () => {
    expect(refuseChunkBody(CHUNK_SIZE + 1, 0, 2)).toMatchObject({ status: 413 });
    expect(refuseChunkBody(1, 2 * CHUNK_SIZE, 2)).toMatchObject({ status: 413 });
  });
});

describe('isChunkFileId', () => {
  it('accepts a plain id and refuses anything that could name a path', () => {
    expect(isChunkFileId('abc-1.2_x')).toBe(true);
    for (const bad of ['../x', 'a/b', 'a\b', '..', 'a..b', '']) {
      expect(isChunkFileId(bad)).toBe(false);
    }
  });
});
