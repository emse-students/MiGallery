/**
 * What a chunked-upload request may claim about itself, judged before a byte is written to disk.
 * The proxy buffers each chunk into a part file under `data/chunk-uploads`, so the headers and the
 * body size decide how much disk one request can take: they are bounded here rather than trusted.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('chunk-upload');

/** Must match CHUNK_SIZE in src/lib/album-operations.ts: the size of every chunk but the last. */
export const CHUNK_SIZE = 5 * 1024 * 1024;

/** Most chunks one file may announce: 4096 x 5 MiB = 20 GiB, the largest body the docs allow. */
export const MAX_CHUNKS = 4096;

/** The characters of an `x-file-id`: it becomes part of a file name, never a path. */
const FILE_ID = /^[a-zA-Z0-9._-]+$/;

/** Whether `fileId` may be a client's upload id: no separator, and it only ever feeds a hash. */
export function isChunkFileId(fileId: string): boolean {
  return FILE_ID.test(fileId);
}

/** The refusal of a chunk request, with the HTTP status that carries it. */
export interface ChunkRefusal {
  status: number;
  error: string;
}

/** Reads a header made only of digits; anything else (empty, signed, fractional, NaN) is null. */
function wholeNumber(raw: string | null, fallback: number): number | null {
  if (raw === null) {
    return fallback;
  }
  return /^\d{1,9}$/.test(raw) ? Number(raw) : null;
}

/**
 * Judges the `x-chunk-index` / `x-chunk-total` headers of a chunk request.
 *
 * @returns the parsed numbers, or the refusal to answer
 */
export function parseChunkHeaders(
  indexHeader: string | null,
  totalHeader: string | null
): { chunkIndex: number; totalChunks: number } | ChunkRefusal {
  const chunkIndex = wholeNumber(indexHeader, 0);
  const totalChunks = wholeNumber(totalHeader, 1);
  if (chunkIndex === null || totalChunks === null) {
    return { status: 400, error: 'x-chunk-index and x-chunk-total must be whole numbers' };
  }
  if (totalChunks < 1 || totalChunks > MAX_CHUNKS) {
    return { status: 400, error: `x-chunk-total must be between 1 and ${MAX_CHUNKS}` };
  }
  if (chunkIndex >= totalChunks) {
    return { status: 400, error: 'x-chunk-index must be lower than x-chunk-total' };
  }
  return { chunkIndex, totalChunks };
}

/**
 * Judges one chunk's body against the size a chunk may have and the room the announced file has
 * left: no chunk exceeds {@link CHUNK_SIZE}, and a part file never grows past
 * `totalChunks x CHUNK_SIZE`, so the headers cannot be used to keep appending.
 *
 * @param bytesOnDisk size of the part file before this chunk is appended (0 for the first chunk)
 * @returns the refusal, or null when the chunk may be written
 */
export function refuseChunkBody(
  chunkBytes: number,
  bytesOnDisk: number,
  totalChunks: number
): ChunkRefusal | null {
  if (chunkBytes > CHUNK_SIZE) {
    return { status: 413, error: `A chunk is at most ${CHUNK_SIZE} bytes` };
  }
  if (bytesOnDisk + chunkBytes > totalChunks * CHUNK_SIZE) {
    return { status: 413, error: 'The chunks received exceed the size the upload announced' };
  }
  return null;
}

/**
 * Who a part file belongs to: the member's id, or one shared name for a caller with no member
 * (an API key, an internal call).
 */
export function chunkOwnerOf(auth: { user: { id_user: string } | null } | null): string {
  return auth?.user ? `user:${auth.user.id_user}` : 'no-user';
}

/**
 * The name a part file carries on disk. Part files are scoped to their uploader: the name is a
 * hash of the owner AND the client's `x-file-id`, so the same id sent by two callers never
 * designates the same file, while one caller resuming with the same id finds its own.
 */
export function scopedChunkFileId(owner: string, clientFileId: string): string {
  return createHash('sha256').update(`${owner}\0${clientFileId}`).digest('hex').slice(0, 40);
}

/**
 * Refuses a chunk whose declared `content-length` already exceeds a chunk, before its body is read.
 * A missing or unreadable length is not refused here: the body is measured once read.
 */
export function refuseDeclaredChunkLength(contentLength: string | null): ChunkRefusal | null {
  if (contentLength === null || !/^\d+$/.test(contentLength)) {
    return null;
  }
  return Number(contentLength) > CHUNK_SIZE
    ? { status: 413, error: `A chunk is at most ${CHUNK_SIZE} bytes` }
    : null;
}

/**
 * Refuses a chunk that announces another total than the one the upload began with: the bound of
 * {@link refuseChunkBody} is only real if the total cannot be raised mid-upload.
 *
 * @param pinned the total pinned by the first chunk, or null when none was recorded
 */
export function refuseTotalMismatch(
  pinned: string | null,
  totalChunks: number
): ChunkRefusal | null {
  return pinned === null || pinned === String(totalChunks)
    ? null
    : { status: 400, error: 'x-chunk-total differs from the one the upload began with' };
}

/** The total pinned by an upload's first chunk: a few digits, read through a descriptor. */
export function readPinnedTotal(totalPath: string): string | null {
  let fd: number;
  try {
    fd = fs.openSync(totalPath, 'r');
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(16);
    return buf.subarray(0, fs.readSync(fd, buf, 0, 16, 0)).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The size of the file at `filePath`, or null when it is absent. ONE `statSync`, never an
 * `existsSync` followed by a stat: the file can vanish in between (a concurrent cleanup), and the
 * second call would throw for a file the first had just reported. Absence is told by the error
 * CODE (`ENOENT`); any other failure (permissions, I/O) is not "absent", so it is logged and
 * rethrown for the caller's own error path.
 */
export function sizeIfPresent(filePath: string): number | null {
  try {
    return fs.statSync(filePath).size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    log.error('could not stat an upload file', { filePath, err });
    throw err;
  }
}

/** The ledger beside a part file: one lowercase hex SHA-256 per chunk appended, one per line. */
export function chunkLedgerPath(tempFilePath: string): string {
  return `${tempFilePath}.hashes`;
}

/**
 * The hashes of the chunks the server appended, in order ([] when there is no ledger). Absence is
 * told by the error CODE like {@link sizeIfPresent}; any other failure is logged and rethrown.
 */
export function readChunkLedger(ledgerPath: string): string[] {
  try {
    return fs
      .readFileSync(ledgerPath, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    log.error('could not read a chunk ledger', { ledgerPath, err });
    throw err;
  }
}

/**
 * Records the hash of a chunk the server just appended. Chunk 0 starts the ledger afresh (a new
 * upload under a reused id never inherits the hashes of an older one).
 */
export function recordChunkHash(ledgerPath: string, chunkIndex: number, hash: string): void {
  log.debug('recording a chunk hash', { ledgerPath, chunkIndex });
  fs.writeFileSync(ledgerPath, `${hash}\n`, { flag: chunkIndex === 0 ? 'w' : 'a' });
}

/**
 * Refuses a chunk that does not directly follow the ones the ledger holds: the ledger is only
 * evidence for the prefix on disk if every append extends it by exactly one entry.
 */
export function refuseChunkOutOfOrder(
  ledgerLength: number,
  chunkIndex: number
): ChunkRefusal | null {
  return chunkIndex === 0 || ledgerLength === chunkIndex
    ? null
    : {
        status: 409,
        error: `Chunk ${chunkIndex} does not follow the ${ledgerLength} chunks received`,
      };
}
