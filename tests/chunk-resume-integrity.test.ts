/**
 * A chunked upload resumes only on proof that the bytes already on the server are the file being
 * sent. The client (uploadFileChunked) and the proxy handler run against each other, with a real
 * local HTTP server standing in for Immich, so what reaches Immich is what is asserted.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import { appendFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { removeTempDir } from './test-helpers';
import { scopedChunkFileId, chunkLedgerPath, readChunkLedger } from '#lib/server/chunk-upload.ts';
import { CHUNK_MANIFEST_HEADER, chunkManifestSha256 } from '#lib/chunk-manifest.ts';
import { uploadFileChunked } from '#lib/album-operations.ts';

const MIB = 1024 * 1024;
const CHUNK = 5 * MIB;

const state = vi.hoisted(() => ({
  port: 39000 + (process.pid % 900),
  owner: 'm1',
}));

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: `http://127.0.0.1:${state.port}`, IMMICH_API_KEY: 'k' },
}));
vi.mock('#lib/server/permissions.ts', () => ({
  requireScope: async () => ({
    user: { id_user: state.owner, role: 'user' },
    grantedScope: 'write',
    viaApiKey: false,
  }),
}));
vi.mock('#lib/server/logs.ts', () => ({ logEvent: async () => undefined }));

/** Every asset body the fake Immich received (the whole multipart request). */
let received: Buffer[] = [];
let immich: http.Server;
let dbDir: string;
let proxy: typeof import('../src/routes/api/immich/[...path]/+server');

/** A deterministic pseudo-random file body, so two seeds differ everywhere. */
function bytesOf(seed: number, size: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(size));
  let x = seed || 1;
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] = x >>> 16;
  }
  return out;
}

const fileOf = (bytes: Uint8Array<ArrayBuffer>) =>
  new File([bytes], 'clip.mov', { lastModified: 1700000000000 });

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-chunk-integrity-'));
  process.env.DATABASE_PATH = join(dbDir, 'chunk.db');
  const db = (await import('#lib/db/database.ts')).getDatabase();
  db.prepare("INSERT INTO users (id_user, name, role) VALUES ('m1', 'm1', 'user')").run();
  immich = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      received.push(Buffer.concat(parts));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: '00000000-0000-4000-8000-000000000a01', status: 'created' }));
    });
  });
  await new Promise<void>((resolve) => immich.listen(state.port, '127.0.0.1', resolve));
  proxy = await import('../src/routes/api/immich/[...path]/+server');
});

afterAll(async () => {
  await new Promise((resolve) => immich.close(resolve));
  removeTempDir(dbDir);
});

/** Routes the client's fetch into the proxy handler; `failOn` makes one POST fail in transit. */
let failOn: ((chunkIndex: number) => boolean) | null = null;
let posted: Array<{ index: number; manifest: string | null }> = [];
function wireClient() {
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://x.test');
    const headers = new Headers(init.headers);
    const method = init.method ?? 'GET';
    if (method === 'POST') {
      const index = Number(headers.get('x-chunk-index'));
      posted.push({ index, manifest: headers.get(CHUNK_MANIFEST_HEADER) });
      if (failOn?.(index)) {
        throw new TypeError('network down');
      }
    }
    const body = init.body
      ? new Uint8Array(await new Response(init.body as Blob).arrayBuffer())
      : undefined;
    const request = new Request(url, { method, headers, body });
    const handler = proxy[method as 'GET' | 'POST'];
    return handler({ request, url, params: { path: 'assets' }, fetch } as never);
  });
}

const FILE_KEY = (file: File) =>
  createHash('sha256').update(`${file.name}-${file.size}-${file.lastModified}`).digest('hex');
const partOf = (file: File) =>
  join(
    process.cwd(),
    'data',
    'chunk-uploads',
    `immich_proxy_${scopedChunkFileId('user:m1', FILE_KEY(file))}.part`
  );

function cleanDisk(file: File) {
  const part = partOf(file);
  for (const p of [part, `${part}.lock`, `${part}.total`, `${part}.hashes`, `${part}.complete`]) {
    rmSync(p, { force: true });
  }
}

beforeEach(() => {
  received = [];
  posted = [];
  failOn = null;
  state.owner = 'm1';
  wireClient();
});
afterEach(() => vi.unstubAllGlobals());

describe('resuming a chunked upload', () => {
  it('restarts from chunk 0 when the file changed under the same name, size and date', async () => {
    const a = bytesOf(1, 11 * MIB);
    const b = bytesOf(2, 11 * MIB); // same size, differs from chunk 0 on
    const fileA = fileOf(a);
    const fileB = fileOf(b);
    expect(FILE_KEY(fileA)).toBe(FILE_KEY(fileB));
    try {
      failOn = (i) => i === 2;
      await expect(uploadFileChunked(fileA)).rejects.toThrow();
      expect(readChunkLedger(chunkLedgerPath(partOf(fileA)))).toHaveLength(2);

      failOn = null;
      posted = [];
      const res = await uploadFileChunked(fileB);
      expect(res.status).toBe(200);
      expect(posted.map((p) => p.index)).toEqual([0, 1, 2]);
      expect(received).toHaveLength(1);
      expect(received[0].includes(Buffer.from(b))).toBe(true);
      expect(received[0].includes(Buffer.from(a.subarray(0, CHUNK)))).toBe(false);
    } finally {
      cleanDisk(fileA);
    }
  });

  it('resumes after the verified chunks when the interrupted file is the same one', async () => {
    const a = bytesOf(3, 11 * MIB);
    const file = fileOf(a);
    try {
      failOn = (i) => i === 2;
      await expect(uploadFileChunked(file)).rejects.toThrow();
      failOn = null;
      posted = [];
      expect((await uploadFileChunked(file)).status).toBe(200);
      expect(posted.map((p) => p.index)).toEqual([2]);
      expect(received[0].includes(Buffer.from(a))).toBe(true);
    } finally {
      cleanDisk(file);
    }
  });

  it('puts the manifest on the final chunk only', async () => {
    const file = fileOf(bytesOf(4, 11 * MIB));
    try {
      await uploadFileChunked(file);
      expect(posted.map((p) => p.manifest !== null)).toEqual([false, false, true]);
    } finally {
      cleanDisk(file);
    }
  });
});

describe('the final chunk', () => {
  const chunkReq = (
    file: File,
    index: number,
    total: number,
    extra: Record<string, string>,
    body: Uint8Array<ArrayBuffer>
  ) => {
    const url = new URL('http://x.test/api/immich/assets');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-file-id': FILE_KEY(file),
        'x-chunk-index': String(index),
        'x-chunk-total': String(total),
        ...extra,
      },
      body,
    });
    return proxy.POST({ request, url, params: { path: 'assets' }, fetch } as never);
  };
  const hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

  it('is refused, and nothing reaches Immich, with a wrong or missing manifest', async () => {
    const c0 = bytesOf(5, CHUNK);
    const c1 = bytesOf(6, 32);
    const file = fileOf(c0);
    try {
      for (const [extra, status] of [
        [{ [CHUNK_MANIFEST_HEADER]: 'f'.repeat(64) }, 409],
        [{}, 400],
      ] as const) {
        expect((await chunkReq(file, 0, 2, { 'x-chunk-sha256': hex(c0) }, c0)).status).toBe(200);
        const res = await chunkReq(file, 1, 2, { 'x-chunk-sha256': hex(c1), ...extra }, c1);
        expect(res.status).toBe(status);
        expect(received).toHaveLength(0);
        expect(existsSync(partOf(file))).toBe(false);
        expect(existsSync(`${partOf(file)}.hashes`)).toBe(false);
      }
    } finally {
      cleanDisk(file);
    }
  });

  it('is accepted with the manifest of the hashes the server computed', async () => {
    const c0 = bytesOf(7, CHUNK);
    const c1 = bytesOf(8, 32);
    const file = fileOf(c0);
    try {
      await chunkReq(file, 0, 2, {}, c0);
      const manifest = await chunkManifestSha256([hex(c0), hex(c1)]);
      const res = await chunkReq(file, 1, 2, { [CHUNK_MANIFEST_HEADER]: manifest }, c1);
      expect(res.status).toBe(200);
      expect(received).toHaveLength(1);
    } finally {
      cleanDisk(file);
    }
  });
});

describe('a chunk', () => {
  const send = (
    file: File,
    index: number,
    extra: Record<string, string>,
    body: Uint8Array<ArrayBuffer>
  ) => {
    const url = new URL('http://x.test/api/immich/assets');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-file-id': FILE_KEY(file),
        'x-chunk-index': String(index),
        'x-chunk-total': '4',
        ...extra,
      },
      body,
    });
    return proxy.POST({ request, url, params: { path: 'assets' }, fetch } as never);
  };

  it('whose x-chunk-sha256 mismatches is refused and NOT appended', async () => {
    const file = fileOf(bytesOf(9, 8));
    try {
      expect(
        (await send(file, 0, { 'x-chunk-sha256': '0'.repeat(64) }, bytesOf(9, 16))).status
      ).toBe(400);
      expect(existsSync(partOf(file))).toBe(false);
      expect(existsSync(`${partOf(file)}.hashes`)).toBe(false);
      expect(existsSync(`${partOf(file)}.lock`)).toBe(false);
    } finally {
      cleanDisk(file);
    }
  });

  it('chunk 0 resets the ledger of an earlier upload under the same id', async () => {
    const file = fileOf(bytesOf(10, 8));
    try {
      expect((await send(file, 0, {}, bytesOf(10, CHUNK))).status).toBe(200);
      expect((await send(file, 1, {}, bytesOf(11, 16))).status).toBe(200);
      const ledgerPath = chunkLedgerPath(partOf(file));
      expect(readChunkLedger(ledgerPath)).toHaveLength(2);
      expect((await send(file, 0, {}, bytesOf(12, CHUNK))).status).toBe(200);
      const after = readChunkLedger(ledgerPath);
      expect(after).toEqual([createHash('sha256').update(bytesOf(12, CHUNK)).digest('hex')]);
    } finally {
      cleanDisk(file);
    }
  });

  it('that skips ahead of the ledger is refused', async () => {
    const file = fileOf(bytesOf(13, 8));
    try {
      expect((await send(file, 0, {}, bytesOf(13, 16))).status).toBe(200);
      expect((await send(file, 2, {}, bytesOf(14, 16))).status).toBe(409);
    } finally {
      cleanDisk(file);
    }
  });
});

describe('a manifest cannot be taken from the ledger', () => {
  const post = (
    file: File,
    index: number,
    extra: Record<string, string>,
    body: Uint8Array<ArrayBuffer>
  ) => {
    const url = new URL('http://x.test/api/immich/assets');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-file-id': FILE_KEY(file),
        'x-chunk-index': String(index),
        'x-chunk-total': '2',
        ...extra,
      },
      body,
    });
    return proxy.POST({ request, url, params: { path: 'assets' }, fetch } as never);
  };
  const hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

  it('refuses chunk 0 of A + chunk 1 of B carrying the TRUE manifest of B', async () => {
    const a0 = bytesOf(20, CHUNK);
    const b0 = bytesOf(21, CHUNK);
    const b1 = bytesOf(22, 32);
    const file = fileOf(a0);
    try {
      expect((await post(file, 0, {}, a0)).status).toBe(200);
      const trueB = await chunkManifestSha256([hex(b0), hex(b1)]);
      const res = await post(file, 1, { [CHUNK_MANIFEST_HEADER]: trueB }, b1);
      expect(res.status).toBe(409);
      expect(received).toHaveLength(0);
      expect(existsSync(partOf(file))).toBe(false);
    } finally {
      cleanDisk(file);
    }
  });

  it('refuses the next chunk when the part file is one chunk longer than its ledger', async () => {
    const c0 = bytesOf(23, CHUNK);
    const file = fileOf(c0);
    try {
      const four = { 'x-chunk-total': '4' };
      expect((await post(file, 0, four, c0)).status).toBe(200);
      // A crash after the part append, before the ledger line: the part holds chunk 1 too.
      appendFileSync(partOf(file), bytesOf(24, CHUNK));
      const res = await post(file, 1, four, bytesOf(24, CHUNK));
      expect(res.status).toBe(409);
      expect(existsSync(partOf(file))).toBe(false);
      expect(existsSync(`${partOf(file)}.hashes`)).toBe(false);
    } finally {
      cleanDisk(file);
    }
  });

  it('answers 400 manifest-required to a final chunk with no manifest', async () => {
    const c0 = bytesOf(25, CHUNK);
    const file = fileOf(c0);
    try {
      await post(file, 0, {}, c0);
      const res = await post(file, 1, {}, bytesOf(26, 8));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain('manifest-required');
    } finally {
      cleanDisk(file);
    }
  });

  it("client: a blind resume on A's ledger never uploads B as a mix", async () => {
    const a = bytesOf(30, 11 * MIB);
    const b = bytesOf(31, 11 * MIB);
    const fileA = fileOf(a);
    const fileB = fileOf(b);
    try {
      failOn = (i) => i === 2;
      await expect(uploadFileChunked(fileA)).rejects.toThrow();
      failOn = null;
      posted = [];
      // The status answer is A's own ledger, exactly lined up: only the hash comparison tells B apart.
      const real = globalThis.fetch;
      const ledger = readChunkLedger(chunkLedgerPath(partOf(fileA)));
      vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) =>
        init.method === 'POST' || !String(input).includes('chunk-status')
          ? real(input, init)
          : Response.json({ exists: true, receivedBytes: 2 * CHUNK, chunkHashes: ledger })
      );
      const res = await uploadFileChunked(fileB);
      expect(res.status).toBe(200);
      // Not accepted as a mix: it restarted and what Immich holds is B alone.
      expect(posted[0].index).toBe(0);
      expect(received).toHaveLength(1);
      expect(received[0].includes(Buffer.from(b))).toBe(true);
    } finally {
      cleanDisk(fileA);
    }
  });
});

describe('chunk 0 over an older upload of one chunk', () => {
  it('never leaves the new hash beside the old bytes, even stopped between its two writes', async () => {
    const oldFile = bytesOf(40, CHUNK);
    const newFile = bytesOf(41, CHUNK);
    const file = fileOf(oldFile);
    const post = (body: Uint8Array<ArrayBuffer>) => {
      const url = new URL('http://x.test/api/immich/assets');
      const request = new Request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'x-file-id': FILE_KEY(file),
          'x-chunk-index': '0',
          'x-chunk-total': '3',
        },
        body,
      });
      return proxy.POST({ request, url, params: { path: 'assets' }, fetch } as never);
    };
    try {
      expect((await post(oldFile)).status).toBe(200);
      // Freeze chunk 0 of the NEW file at its part write: the instant a crash would leave behind.
      let release: (err: Error) => void = () => undefined;
      const frozen = new Promise<void>((_, reject) => {
        release = reject;
      });
      const spy = vi.spyOn(fs.promises, 'writeFile').mockImplementationOnce(() => frozen);
      const pending = post(newFile);
      await vi.waitFor(() => expect(spy).toHaveBeenCalled());
      const ledger = readChunkLedger(chunkLedgerPath(partOf(file)));
      const partBytes = existsSync(partOf(file)) ? fs.readFileSync(partOf(file)) : null;
      const mixed =
        ledger.length === 1 && partBytes !== null && partBytes.equals(Buffer.from(oldFile));
      release(new Error('stopped between the two writes'));
      await pending;
      spy.mockRestore();
      expect(mixed).toBe(false);
      expect(ledger).toEqual([]);
    } finally {
      cleanDisk(file);
    }
  });
});
