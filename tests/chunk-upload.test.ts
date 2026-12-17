/** The bounds a chunked-upload request is judged by (src/lib/server/chunk-upload.ts). */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CHUNK_SIZE,
  MAX_CHUNKS,
  isChunkFileId,
  refuseDeclaredChunkLength,
  refuseTotalMismatch,
  parseChunkHeaders,
  refuseChunkBody,
  sizeIfPresent,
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
    expect(isChunkFileId('a..b.mov')).toBe(true);
    for (const bad of ['../x', 'a/b', 'a\\b', '']) {
      expect(isChunkFileId(bad)).toBe(false);
    }
  });
});

describe('refuseDeclaredChunkLength', () => {
  it('refuses a declared length over a chunk, and lets an absent one through', () => {
    expect(refuseDeclaredChunkLength(String(CHUNK_SIZE + 1))).toMatchObject({ status: 413 });
    expect(refuseDeclaredChunkLength(String(CHUNK_SIZE))).toBeNull();
    expect(refuseDeclaredChunkLength(null)).toBeNull();
  });
});

describe('refuseTotalMismatch', () => {
  it('refuses another total than the pinned one', () => {
    expect(refuseTotalMismatch('3', 3)).toBeNull();
    expect(refuseTotalMismatch(null, 9)).toBeNull();
    expect(refuseTotalMismatch('3', 4)).toMatchObject({ status: 400 });
  });
});

describe('sizeIfPresent', () => {
  it('reads the size of a file and answers null for an absent one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunk-size-'));
    try {
      const file = path.join(dir, 'a.part');
      fs.writeFileSync(file, 'abcd');
      expect(sizeIfPresent(file)).toBe(4);
      expect(sizeIfPresent(path.join(dir, 'absent.part'))).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not call a failure other than ENOENT "absent"', () => {
    // A NUL byte is refused by the platform with a code that is not ENOENT: it must surface.
    expect(() => sizeIfPresent('bad\0name')).toThrow();
  });
});
