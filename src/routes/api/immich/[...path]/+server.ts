import { error, type RequestHandler } from '@sveltejs/kit';
import { ensureError } from '#lib/ts-utils.ts';
import { logEvent } from '#lib/server/logs.ts';
import { getRealUser } from '#lib/server/auth.ts';
import { isImmichId } from '#lib/server/immich-id.ts';
import { createLogger } from '#lib/server/logger.ts';
import { env } from '#lib/server/env.ts';
import { requireScope, type AuthResult } from '#lib/server/permissions.ts';
import {
  assertProxiedDeleteAllowed,
  canonicalProxiedPath,
  findProxyRule,
  proxiedAssetId,
  publicAssetId,
} from '#lib/server/immich-proxy-allowlist.ts';
import {
  forwardedSearch,
  isSharedLinkPhoto,
  requireAssetRead,
  shareContextOf,
  albumsHolding,
} from '#lib/server/asset-access.ts';
import {
  assertNoProxiedFaceCall,
  classifyProxiedBody,
  stripFaceFields,
  FaceFieldsTooDeepError,
} from '#lib/server/face-access.ts';
import { assertAllTrashed } from '#lib/server/immich-search.ts';
import { CHUNK_MANIFEST_HEADER, chunkManifestSha256, sha256Hex } from '#lib/chunk-manifest.ts';
import {
  CHUNK_SIZE,
  chunkLedgerPath,
  chunkOwnerOf,
  isChunkFileId,
  parseChunkHeaders,
  readChunkLedger,
  readPinnedTotal,
  recordChunkHash,
  refuseChunkOutOfOrder,
  refuseChunkBody,
  refuseDeclaredChunkLength,
  refuseTotalMismatch,
  scopedChunkFileId,
  sizeIfPresent,
  type ChunkRefusal,
} from '#lib/server/chunk-upload.ts';
import { internalErrorResponse } from '#lib/server/route-errors.ts';
import { restoreAssetsFromTrash } from '#lib/server/immich-trash.ts';
import { recordAssetOwner, owningAssociationForUpload } from '#lib/server/asset-owners.ts';

const log = createLogger('immich-proxy');

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import NodeFormData from 'form-data';

const baseUrlFromEnv = env.IMMICH_BASE_URL;
const apiKey = env.IMMICH_API_KEY ?? '';

import type { RequestEvent } from '@sveltejs/kit';
import { fetchWithAnswerDeadline } from '#lib/server/outbound.ts';

/**
 * Cleans a header value to ensure it contains only Latin-1 characters.
 * Characters outside the range (like special apostrophes) crash fetch.
 */
function sanitizeHeaderValue(value: string | null | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  // Replaces non-Latin1 characters with their encoded equivalent or removes them
  // eslint-disable-next-line no-control-regex
  return value.replace(/[^\x00-\xFF]/g, (m) => encodeURIComponent(m));
}

interface ImmichAlbumResponse {
  id: string;
  albumName?: string;
  assets?: Array<{ id: string }>;
  [key: string]: unknown;
}

interface ImmichAssetResponse {
  id: string;
  // Upload responses only: 'created' | 'replaced' | 'duplicate'.
  status?: string;
  [key: string]: unknown;
}

interface BulkDeleteRequest {
  ids: string[];
}

/** The answer to a chunk request refused by `#lib/server/chunk-upload.ts`. */
function chunkRefusalResponse(refusal: ChunkRefusal): Response {
  return new Response(JSON.stringify({ error: refusal.error }), {
    status: refusal.status,
    headers: { 'content-type': 'application/json' },
  });
}

// A real chunk write (lock held) completes in well under a minute even on a
// slow link (see docs/wiki/bandwidth.md) - ten minutes of margin is generous.
// Past that, nothing legitimate is still holding the lock: the request that
// took it either crashed the process or never released it, so the next
// attempt for this fileId may take over instead of failing forever.
const STALE_LOCK_MS = 10 * 60 * 1000;

// A part file nobody has resumed in two days is abandoned, not in progress -
// swept opportunistically (on chunk 0 of a new upload) rather than on a
// clock, so there is no separate schedule to keep alive or forget about.
const STALE_UPLOAD_MS = 48 * 60 * 60 * 1000;

/**
 * Best-effort disk hygiene for data/chunk-uploads/: removes .part/.lock/
 * .complete files nobody has touched in STALE_UPLOAD_MS, for every fileId
 * except the one currently uploading. Runs on chunk 0 only, so a multi-chunk
 * upload does not pay for a directory scan on every request.
 */
function sweepStaleChunkUploads(uploadDir: string, currentFileId: string): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(uploadDir);
  } catch (err) {
    log.debug('chunk-upload directory not readable, nothing swept', { uploadDir, err });
    return;
  }

  const now = Date.now();
  for (const entry of entries) {
    if (entry.includes(currentFileId)) {
      continue;
    }
    const entryPath = path.join(uploadDir, entry);
    try {
      const stats = fs.statSync(entryPath);
      if (now - stats.mtimeMs > STALE_UPLOAD_MS) {
        fs.unlinkSync(entryPath);
        log.info('swept stale chunk-upload artifact', { entry, ageMs: now - stats.mtimeMs });
      }
    } catch (err) {
      log.debug('stale chunk-upload artifact already gone or unreadable', { entryPath, err });
    }
  }
}

/** Releases a chunk lock; a failure is logged (the lock is then reclaimed as stale), never silent. */
function releaseChunkLock(lockPath: string, fileId: string): void {
  try {
    fs.rmSync(lockPath, { force: true });
  } catch (err) {
    log.warn('could not release a chunk-upload lock', { fileId, lockPath, err });
  }
}

/** Deletes every artifact of a broken chunked upload so the client restarts from chunk 0. */
function resetChunkUpload(paths: string[], fileId: string): void {
  for (const filePath of paths) {
    try {
      fs.rmSync(filePath, { force: true });
    } catch (err) {
      log.warn('could not delete a chunk-upload artifact', { fileId, filePath, err });
    }
  }
}

/**
 * Handles chunked upload to bypass Cloudflare limits.
 * Stores chunks on disk and transfers the complete file to Immich at the end.
 */
async function handleChunkedUpload(
  event: RequestEvent,
  outgoingHeaders: Record<string, string>,
  baseUrl: string,
  owner: string,
  auth: AuthResult | null
) {
  const request = event.request;
  const parsedChunk = parseChunkHeaders(
    request.headers.get('x-chunk-index'),
    request.headers.get('x-chunk-total')
  );
  if ('error' in parsedChunk) {
    return chunkRefusalResponse(parsedChunk);
  }
  const { chunkIndex, totalChunks } = parsedChunk;
  const oversized = refuseDeclaredChunkLength(request.headers.get('content-length'));
  if (oversized) {
    return chunkRefusalResponse(oversized);
  }
  const clientFileId = request.headers.get('x-file-id');

  if (!clientFileId) {
    return new Response(JSON.stringify({ error: 'Missing x-file-id header for chunked upload' }), {
      status: 400,
    });
  }

  if (!isChunkFileId(clientFileId)) {
    return new Response(
      JSON.stringify({ error: 'Invalid x-file-id header: must be alphanumeric' }),
      {
        status: 400,
      }
    );
  }

  // Part files are scoped to their uploader: the name on disk is derived from the owner too.
  const fileId = scopedChunkFileId(owner, clientFileId);

  const uploadDir = path.join(process.cwd(), 'data', 'chunk-uploads');
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }

  if (chunkIndex === 0) {
    sweepStaleChunkUploads(uploadDir, fileId);
  }

  const tempFilePath = path.join(uploadDir, `immich_proxy_${fileId}.part`);
  const lockPath = `${tempFilePath}.lock`;
  const completePath = `${tempFilePath}.complete`;
  // The total announced by the first chunk, pinned beside the part file (swept with it).
  const totalPath = `${tempFilePath}.total`;
  // The SHA-256 of every chunk appended, computed here from the bytes (never from a header).
  const ledgerPath = chunkLedgerPath(tempFilePath);

  try {
    // obtain a quick advisory lock per fileId to avoid concurrent writers
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.closeSync(fd);
    } catch {
      // Held already - but by whom? A lock older than STALE_LOCK_MS cannot be
      // a legitimate in-flight chunk write (see the constant above), so it is
      // a leak - a crashed process, or (before this fix existed) an error
      // path that skipped the release - and the next attempt may take over
      // rather than fail forever. A genuinely concurrent writer's lock is
      // always fresh, so this never steals from one.
      try {
        // Age the lock through a descriptor opened on it, not through its path: a
        // path stat followed by an unlink is a check-then-act on a name that may
        // already designate another file.
        const lockFd = fs.openSync(lockPath, 'r');
        let staleAgeMs: number;
        try {
          staleAgeMs = Date.now() - fs.fstatSync(lockFd).mtimeMs;
        } finally {
          fs.closeSync(lockFd);
        }
        if (staleAgeMs > STALE_LOCK_MS) {
          fs.unlinkSync(lockPath);
          const fd = fs.openSync(lockPath, 'wx');
          fs.closeSync(fd);
          log.warn('took over a stale chunk-upload lock', { fileId, staleAgeMs });
        } else {
          throw new Error('lock is fresh');
        }
      } catch {
        return new Response(JSON.stringify({ error: 'File currently locked, retry' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        });
      }
    }

    // Read the chunk (<= 5MB) and append it to the part file. We buffer with
    // arrayBuffer() rather than streaming request.body: for this raw-blob request
    // shape adapter-node exposes a null body stream getter, while arrayBuffer()
    // reliably returns the bytes. Reading it also drains the client's upload so
    // the connection is not reset mid-transfer.
    const chunkBuf = Buffer.from(await request.arrayBuffer());
    if (chunkBuf.length === 0) {
      throw new Error('Empty chunk body');
    }
    const bytesOnDisk = chunkIndex === 0 ? 0 : (sizeIfPresent(tempFilePath) ?? 0);
    const tooBig = refuseChunkBody(chunkBuf.length, bytesOnDisk, totalChunks);
    if (tooBig) {
      log.warn('refused a chunk that overruns what the upload announced', {
        fileId,
        chunkIndex,
        totalChunks,
        chunkBytes: chunkBuf.length,
        bytesOnDisk,
      });
      releaseChunkLock(lockPath, fileId);
      return chunkRefusalResponse(tooBig);
    }
    const pinned = readPinnedTotal(totalPath);
    const mismatch = chunkIndex === 0 ? null : refuseTotalMismatch(pinned, totalChunks);
    if (mismatch) {
      log.warn('refused a chunk announcing another total than the upload began with', {
        fileId,
        chunkIndex,
        totalChunks,
        pinned,
      });
      releaseChunkLock(lockPath, fileId);
      return chunkRefusalResponse(mismatch);
    }
    if (chunkIndex === 0 || pinned === null) {
      fs.writeFileSync(totalPath, String(totalChunks));
    }

    // Verify BEFORE appending: a chunk that fails its own hash never reaches the part file.
    const computedSha = await sha256Hex(chunkBuf);
    const declaredSha = request.headers.get('x-chunk-sha256');
    if (declaredSha && declaredSha.toLowerCase() !== computedSha) {
      log.warn('refused a chunk whose x-chunk-sha256 does not match its bytes', {
        fileId,
        chunkIndex,
      });
      releaseChunkLock(lockPath, fileId);
      return new Response(JSON.stringify({ error: 'Chunk hash mismatch' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    const ledger = chunkIndex === 0 ? [] : readChunkLedger(ledgerPath);
    const outOfOrder = refuseChunkOutOfOrder(ledger.length, chunkIndex);
    if (outOfOrder) {
      log.warn('refused a chunk that does not follow the ledger', {
        fileId,
        chunkIndex,
        ledgerLength: ledger.length,
      });
      resetChunkUpload([tempFilePath, ledgerPath, totalPath], fileId);
      releaseChunkLock(lockPath, fileId);
      return chunkRefusalResponse(outOfOrder);
    }

    // Every chunk before the last is a full chunk, so the part file must hold EXACTLY the chunks
    // the ledger names. A difference (a crash between the two writes) is refused, never healed.
    if (chunkIndex > 0 && bytesOnDisk !== chunkIndex * CHUNK_SIZE) {
      log.error('refused a chunk: the part file does not match the ledger', {
        fileId,
        chunkIndex,
        bytesOnDisk,
        expectedBytes: chunkIndex * CHUNK_SIZE,
        ledgerLength: ledger.length,
      });
      resetChunkUpload([tempFilePath, ledgerPath, totalPath], fileId);
      releaseChunkLock(lockPath, fileId);
      return chunkRefusalResponse({
        status: 409,
        error: 'The part file does not match the chunks recorded: restart from chunk 0',
      });
    }

    if (chunkIndex === 0) {
      // Chunk 0 starts a new upload: delete the old part and ledger BEFORE writing either, then
      // write the part and only then its ledger line. A crash leaves nothing, or a part with no
      // ledger (status shows the mismatch, the client restarts), never a new hash beside old bytes.
      resetChunkUpload([tempFilePath, ledgerPath], fileId);
      await fs.promises.writeFile(tempFilePath, chunkBuf);
      recordChunkHash(ledgerPath, chunkIndex, computedSha);
    } else {
      // Later chunks: ledger line FIRST, part append second. A crash between the two leaves a
      // ledger LONGER than the part file, which the status answer shows (the client restarts) and
      // the next chunk refuses.
      recordChunkHash(ledgerPath, chunkIndex, computedSha);
      await fs.promises.writeFile(tempFilePath, chunkBuf, { flag: 'a' });
    }
    ledger.push(computedSha);

    releaseChunkLock(lockPath, fileId);

    if (chunkIndex < totalChunks - 1) {
      return new Response(JSON.stringify({ status: 'chunk_received', index: chunkIndex }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    // This request claims to be the last chunk, so the part file must already
    // hold every chunk before it. Found live 2026-09-28: a race around a
    // request that failed AFTER writing its chunk (client retries it, server
    // has already moved on) let a "final chunk" arrive against a part file
    // that had not actually received every prior chunk - the truncated result
    // was silently handed to Immich as a real asset. Better than not to catch
    // it here (there is no cross-chunk byte accounting to lean on) than never.
    const assembledSize = fs.statSync(tempFilePath).size;
    const expectedSize = (totalChunks - 1) * CHUNK_SIZE + chunkBuf.length;
    if (assembledSize !== expectedSize) {
      log.error('refusing to finalize a chunked upload of the wrong size', {
        fileId,
        totalChunks,
        assembledSize,
        expectedSize,
      });
      resetChunkUpload([tempFilePath, ledgerPath, totalPath], fileId);
      return new Response(
        JSON.stringify({
          error: `Incomplete upload: expected ${expectedSize} bytes, got ${assembledSize}`,
        }),
        { status: 409, headers: { 'content-type': 'application/json' } }
      );
    }

    // The proof that the bytes on disk are the file the client holds: the manifest of the chunk
    // hashes the SERVER computed must equal the one the client computed over its own file.
    const declaredManifest = request.headers.get(CHUNK_MANIFEST_HEADER);
    const expectedManifest = await chunkManifestSha256(ledger);
    const manifestFailure =
      declaredManifest === null
        ? {
            status: 400,
            error: `manifest-required: the final chunk needs ${CHUNK_MANIFEST_HEADER}; reload the page to get the current client`,
          }
        : ledger.length !== totalChunks || declaredManifest.toLowerCase() !== expectedManifest
          ? { status: 409, error: 'The chunks received do not match the file being sent' }
          : null;
    if (manifestFailure) {
      const refusalDetails = {
        fileId,
        totalChunks,
        ledgerLength: ledger.length,
        manifestPresent: declaredManifest !== null,
      };
      if (declaredManifest === null) {
        log.warn('refusing to finalize a chunked upload: manifest missing', refusalDetails);
      } else {
        log.error('refusing to finalize a chunked upload: manifest mismatch', refusalDetails);
      }
      resetChunkUpload([tempFilePath, ledgerPath, totalPath], fileId);
      return chunkRefusalResponse(manifestFailure);
    }

    const originalName = readOriginalName(request, `upload-${fileId}.bin`);

    // compute checksum (sha256) of the complete file
    // Refactor to use stream not to buffer anything?
    // But we need the hash for x-proxy-sha256 header BEFORE starting the upload request?
    // Immich ignores the header if we don't send it, but let's compute it efficiently.
    const hash = crypto.createHash('sha256');
    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(tempFilePath);
      rs.on('data', (chunk) => hash.update(chunk));
      rs.on('end', () => resolve());
      rs.on('error', (err) => reject(err));
    });
    const sha256 = hash.digest('hex');

    let finalFilePath = tempFilePath;
    try {
      if (fs.existsSync(completePath)) {
        fs.unlinkSync(completePath);
      }
      fs.renameSync(tempFilePath, completePath);
      finalFilePath = completePath;
    } catch (e) {
      log.warn('failed to rename temp file to complete', e);
    }

    /* eslint-disable @typescript-eslint/no-unsafe-call,@typescript-eslint/no-unsafe-member-access,@typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment */
    const formData: any = new NodeFormData();
    const stats = fs.statSync(finalFilePath);

    const fileCreatedAt = request.headers.get('x-immich-created-at');
    const fileModifiedAt = request.headers.get('x-immich-modified-at');
    const isFavorite = request.headers.get('x-immich-is-favorite');

    if (fileCreatedAt) {
      formData.append('fileCreatedAt', fileCreatedAt);
    }
    if (fileModifiedAt) {
      formData.append('fileModifiedAt', fileModifiedAt);
    }
    if (isFavorite) {
      formData.append('isFavorite', isFavorite);
    }

    formData.append('assetData', fs.createReadStream(finalFilePath), {
      filename: originalName,
      knownLength: stats.size,
    });

    const immichUrl = `${baseUrl}/api/assets`;
    const fetchHeaders: Record<string, string> = { ...outgoingHeaders };

    delete fetchHeaders['transfer-encoding'];
    delete fetchHeaders['content-length'];
    delete fetchHeaders['content-type'];
    delete fetchHeaders['connection'];

    fetchHeaders['x-proxy-sha256'] = sha256;

    // Use formData.submit but Wrap in a Promise that returns a Readable Stream for the response
    // avoiding buffering the response body.
    const response = await new Promise<Response>((resolve, reject) => {
      const url = new URL(immichUrl);
      const isHttps = url.protocol === 'https:';

      const req = formData.submit(
        {
          protocol: url.protocol,
          host: url.hostname,
          port: url.port || (isHttps ? '443' : '80'),
          path: url.pathname + url.search,
          headers: fetchHeaders,
          timeout: 600000, // 10 minutes
        },
        (err: Error | null, res: http.IncomingMessage) => {
          if (err) {
            log.error('formData.submit failed', { fileId, err });
            reject(err);
            return;
          }

          // Convert Node IncomingMessage to Web ReadableStream
          const bodyStream = new ReadableStream({
            start(controller) {
              res.on('data', (chunk) => controller.enqueue(chunk));
              res.on('end', () => controller.close());
              res.on('error', (err) => controller.error(err));
            },
          });

          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (value) {
              if (Array.isArray(value)) {
                value.forEach((v) => headers.append(key, v));
              } else {
                headers.set(key, value);
              }
            }
          }
          resolve(
            new Response(bodyStream, {
              status: res.statusCode,
              headers,
            })
          );
        }
      );

      if (req) {
        req.on('error', (err: Error) => {
          log.error('request error to Immich', { fileId, err });
          reject(err);
        });
      }
    });
    /* eslint-enable @typescript-eslint/no-unsafe-call,@typescript-eslint/no-unsafe-member-access,@typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment */

    // The on-disk part file can only go once Immich has finished reading it, so
    // the cleanup is handed to finishImmichUpload rather than run here:
    // formData.submit's callback fires when the response HEADERS arrive, which
    // is not the same instant as the request body being done with the file.
    return finishImmichUpload(
      event,
      response,
      originalName,
      () => {
        try {
          if (fs.existsSync(finalFilePath)) {
            fs.unlinkSync(finalFilePath);
          }
          if (fs.existsSync(tempFilePath)) {
            fs.unlinkSync(tempFilePath);
          }
          fs.rmSync(totalPath, { force: true });
          fs.rmSync(ledgerPath, { force: true });
        } catch {
          /* ignore */
        }
      },
      auth
    );
  } catch (err: unknown) {
    const _err = ensureError(err);
    try {
      if (fs.existsSync(tempFilePath)) {
        fs.unlinkSync(tempFilePath);
      }
      fs.rmSync(totalPath, { force: true });
      fs.rmSync(ledgerPath, { force: true });
    } catch {
      /* ignore */
    }
    // The success path releases lockPath right after the chunk write+verify
    // (above), but any error thrown while holding it - an aborted request
    // body, a write failure, a hash-stream error - skips that release and
    // lands here instead. Without this, the lock is left on disk forever:
    // fileId is deterministic (name+size+mtime), so every retry of the same
    // file, including a fresh reconnect, hits `fs.openSync(lockPath, 'wx')`
    // and gets 409 'File currently locked, retry' with no way to recover.
    try {
      if (fs.existsSync(lockPath)) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      /* ignore */
    }

    return internalErrorResponse(log, 'error processing chunk', _err);
  }
}

const handle: RequestHandler = async function (event) {
  const request = event.request;
  const pathParam = (event.params.path as string) || '';
  // The share link of the request (`?album=`, `?k=`) is the gallery's own: it is read here and never
  // forwarded to Immich.
  const share = shareContextOf(event.url);
  const search = forwardedSearch(event.url);
  // The ONE path every decision below reads, and the one sent to Immich (immich-proxy-allowlist.ts).
  const clean = canonicalProxiedPath(pathParam);
  if (clean === null) {
    log.warn('proxied path refused: it does not resolve to one plain Immich path', {
      path: pathParam,
    });
    return new Response(JSON.stringify({ error: 'Invalid path' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }
  // The caller, once authenticated. It stays null only for the two keyless ways in: the server's
  // own internal key and a public (unlisted) asset - neither of which reaches a face-linked path.
  let auth: AuthResult | null = null;

  if (['GET', 'HEAD'].includes(request.method)) {
    const internalKey = request.headers.get('x-internal-immich-key') || undefined;
    if (internalKey && internalKey === apiKey) {
      void 0;
    } else {
      try {
        auth = await requireScope(event, 'read', { allowScopedKey: true });
      } catch (err) {
        // Only "nobody is signed in" (401) may fall to the share-link exception. A 403 (a key
        // without the scope, a scoped key), a 429, a 500 or any other failure is the answer itself.
        if ((err as { status?: number }).status !== 401) {
          throw err;
        }
        const assetId = publicAssetId(clean);

        if (assetId && share) {
          // A shared link's photo: the link names its album, Immich says whether the album holds
          // the photo (asset-access.ts). A bare photo id has no link and falls to the 401 below.
          const isPublic = await isSharedLinkPhoto(event.fetch, assetId, share);
          if (isPublic === null) {
            return new Response(JSON.stringify({ error: 'Photo access could not be checked' }), {
              status: 503,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (isPublic) {
            void 0;
          } else {
            log.warn(`access denied for asset ${assetId} (not public)`);
            return new Response(
              JSON.stringify({
                error: 'Access denied to private asset',
                assetId,
                reason: 'Asset not found in any unlisted album',
                debug: { checked: true },
              }),
              {
                status: 403,
                headers: {
                  'content-type': 'application/json',
                  'x-immich-proxy-reason': 'not-public-asset',
                },
              }
            );
          }
        } else {
          if (assetId) {
            log.warn('anonymous photo read refused: no share link', { assetId });
          }
          throw err;
        }
      }
    }
  }

  if (['PUT', 'PATCH', 'POST', 'DELETE'].includes(request.method)) {
    auth = await requireScope(event, 'write');
  }

  // Only the routes MiGallery's pages use are forwarded (immich-proxy-allowlist.ts), judged once
  // the caller is known so an anonymous request learns nothing about which routes exist.
  const rule = findProxyRule(request.method, clean, event.url.searchParams);
  if (!rule) {
    return new Response(JSON.stringify({ error: 'Not available through this proxy' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (rule.admin) {
    await requireScope(event, 'admin');
  }
  // A read that names one photo follows that photo's own rule (asset-access.ts). `auth` is null
  // only for the two keyless ways in above, which were judged there.
  if (auth && ['GET', 'HEAD'].includes(request.method)) {
    const readAsset = proxiedAssetId(clean);
    if (readAsset) {
      await requireAssetRead(event, auth, readAsset, share);
    } else if (auth.apiKey && auth.apiKey.albumScope !== null) {
      // A scoped key reaches photos, and nothing else this proxy forwards.
      log.warn('scoped api key refused: not a photo read', { key: auth.apiKey.id, path: clean });
      throw error(403, 'This key is scoped to album reads');
    }
  }

  // Person and face calls (people, faces, a search naming or listing people) are refused for
  // EVERYONE, whatever the credential - the keyless ways in included (face-access.ts, lot A6). A
  // JSON body is judged and then forwarded AS JUDGED - the text read here, re-labelled
  // `application/json` - so Immich can never parse a body (another case of content type, another
  // charset) that differs from the one this check saw.
  let judgedJsonBody: string | undefined;
  {
    const kind = classifyProxiedBody(
      request.method,
      clean,
      request.headers.get('content-type'),
      request.headers.has('x-chunk-index') && request.headers.has('x-file-id')
    );
    if (kind === 'refused') {
      log.warn('proxied body of a type the proxy cannot judge refused', {
        path: pathParam,
        contentType: request.headers.get('content-type'),
      });
      return new Response(JSON.stringify({ error: 'Unsupported body type' }), {
        status: 415,
        headers: { 'content-type': 'application/json' },
      });
    }
    let jsonBody: unknown = null;
    if (kind === 'json') {
      judgedJsonBody = await request.text();
      try {
        jsonBody = judgedJsonBody ? JSON.parse(judgedJsonBody) : null;
      } catch {
        log.warn('proxied JSON body that does not parse refused', { path: pathParam });
        return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
    }
    assertNoProxiedFaceCall(request.method, clean, event.url.searchParams, jsonBody);
    if (request.method === 'DELETE' && clean === 'assets') {
      // A mutation always passed requireScope('write') above; no caller is no deletion.
      if (!auth) {
        log.error('asset deletion reached the body rule without a caller; refused');
        return new Response(JSON.stringify({ error: 'Authentication required' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      // Judged on the JSON body only: a body Immich would not parse as JSON names no ids here.
      await assertProxiedDeleteAllowed(auth, kind === 'json' ? jsonBody : null, (assetId) =>
        albumsHolding(event.fetch, assetId)
      );
      // A permanent deletion only empties the bin: a live photo goes to the trash first.
      if ((jsonBody as { force?: unknown } | null)?.force === true) {
        await assertAllTrashed(event.fetch, (jsonBody as { ids: string[] }).ids);
      }
    }
  }

  let base = baseUrlFromEnv?.replace(/\/$/, '') || '';
  if (base && !/^https?:\/\//i.test(base)) {
    base = `http://${base}`;
  }

  const resolvedRemoteUrl = `${base}/api/${clean}${search}`;

  if (!baseUrlFromEnv) {
    return new Response(JSON.stringify({ error: 'Immich is not configured' }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    });
  }

  if (
    request.method === 'POST' &&
    request.headers.has('x-chunk-index') &&
    request.headers.has('x-file-id')
  ) {
    const chunkHeaders: Record<string, string> = {
      accept: request.headers.get('accept') || '*/*',
    };
    if (apiKey) {
      chunkHeaders['x-api-key'] = apiKey;
    }

    return handleChunkedUpload(event, chunkHeaders, base, chunkOwnerOf(auth), auth);
  }

  // Small "simple" uploads (< 10MB, single multipart request) are handled by
  // buffering the body and replaying it to Immich (handleSimpleUpload), rather
  // than forwarding the request stream to fetch().
  if (
    request.method === 'POST' &&
    clean === 'assets' &&
    (request.headers.get('content-type') || '').includes('multipart/form-data')
  ) {
    return handleSimpleUpload(event, base, auth);
  }

  if (request.method === 'GET' && event.url.searchParams.has('chunk-status')) {
    return handleChunkStatus(event, chunkOwnerOf(auth));
  }

  const outgoingHeaders: Record<string, string> = {
    accept: request.headers.get('accept') || '*/*',
  };
  if (apiKey) {
    outgoingHeaders['x-api-key'] = apiKey;
  }

  const userAgent = request.headers.get('user-agent');
  if (userAgent) {
    outgoingHeaders['user-agent'] = sanitizeHeaderValue(userAgent) || '';
  }

  // Forward range headers for video streaming
  const range = request.headers.get('range');
  if (range) {
    outgoingHeaders['range'] = range;
  }
  const ifRange = request.headers.get('if-range');
  if (ifRange) {
    outgoingHeaders['if-range'] = sanitizeHeaderValue(ifRange) || '';
  }

  // Cache validation travels for the media bytes only (a thumbnail, an original, a video). A JSON
  // answer may be stripped of its people (withoutFaceFields), and Immich's validators describe the
  // FULL body: a conditional compared against them would answer about a body this caller never
  // received.
  const conditional = publicAssetId(clean) !== null;
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch && conditional) {
    outgoingHeaders['if-none-match'] = sanitizeHeaderValue(ifNoneMatch) || '';
  }
  const ifModifiedSince = request.headers.get('if-modified-since');
  if (ifModifiedSince && conditional) {
    outgoingHeaders['if-modified-since'] = sanitizeHeaderValue(ifModifiedSince) || '';
  }

  const contentType = request.headers.get('content-type');

  let bodyToForward: BodyInit | undefined = undefined;
  if (judgedJsonBody !== undefined) {
    // Already read and judged above: forward exactly that text.
    outgoingHeaders['content-type'] = 'application/json';
    bodyToForward = judgedJsonBody;
  } else if (!['GET', 'HEAD'].includes(request.method)) {
    try {
      if (contentType) {
        outgoingHeaders['content-type'] = contentType;
      }
      bodyToForward = request.body ?? undefined;
    } catch (e: unknown) {
      const _err = ensureError(e);
      log.error('error processing request body for immich proxy', _err.message || _err);
    }
  }

  const init: RequestInit & { duplex?: 'half' } = {
    method: request.method,
    headers: outgoingHeaders,
    body: bodyToForward,
    duplex: 'half',
  };

  try {
    // A body being forwarded means this is an upload, and a clock started here would measure how
    // big the file is rather than whether Immich is answering. Everything else - which is every
    // asset, thumbnail and metadata read the gallery makes - gets the answer budget, and streams
    // its body afterwards for as long as it keeps moving.
    const res = bodyToForward
      ? await fetch(resolvedRemoteUrl, init)
      : await fetchWithAnswerDeadline(resolvedRemoteUrl, init);

    // Log upstream errors (only real errors >= 400). Treat 304 Not Modified as cache hit.
    if (!res.ok && res.status >= 400) {
      try {
        const clone = res.clone();
        const snippet = await clone.text();
        log.error(`upstream error for ${resolvedRemoteUrl}`, {
          status: res.status,
          statusText: res.statusText,
          bodySnippet: snippet && snippet.slice ? snippet.slice(0, 200) : snippet,
        });
      } catch {
        log.error('upstream error but failed to read body snippet');
      }
    }

    const resContentType = res.headers.get('content-type') || 'application/json';

    const isBinary =
      resContentType.startsWith('image/') ||
      resContentType.startsWith('video/') ||
      resContentType.startsWith('application/octet-stream') ||
      resContentType.includes('zip') ||
      resContentType.includes('octet-stream') ||
      res.status === 206;

    if (isBinary || request.method === 'HEAD') {
      const headers = new Headers();
      headers.set('content-type', resContentType);
      const safeForward = [
        'etag',
        'cache-control',
        'expires',
        'x-immich-cid',
        'content-range',
        'accept-ranges',
        'content-length',
        'last-modified',
      ];
      for (const h of safeForward) {
        const v = res.headers.get(h);
        if (v) {
          headers.set(h, v);
        }
      }
      if (res.status === 204 || request.method === 'HEAD') {
        return new Response(null, { status: res.status, headers });
      }
      return new Response(res.body, { status: res.status, headers });
    }

    const textBody = await res.text();
    const headers = new Headers();

    if (!res.ok) {
      if (resContentType.includes('text/html')) {
        headers.set('content-type', 'application/json');
        return new Response(JSON.stringify({ error: `Upstream error ${res.status}` }), {
          status: res.status,
          headers,
        });
      }
      if (!resContentType.includes('application/json')) {
        // What the upstream said stays in the log: its text names hosts and internals.
        log.warn('immich answered a non-JSON error', {
          status: res.status,
          snippet: textBody ? textBody.slice(0, 200) : '',
        });
        headers.set('content-type', 'application/json');
        return new Response(JSON.stringify({ error: `Upstream error ${res.status}` }), {
          status: res.status,
          headers,
        });
      }
    }

    if (res.ok) {
      try {
        const assetIdMatch = clean.match(/assets\/([^/]+)/);
        const albumIdMatch = clean.match(/albums\/([^/]+)/);

        if (request.method === 'DELETE') {
          if (clean === 'assets') {
            try {
              if (bodyToForward && typeof bodyToForward === 'string') {
                const parsed = JSON.parse(bodyToForward) as BulkDeleteRequest;
                if (parsed.ids && Array.isArray(parsed.ids)) {
                  await logEvent(event, 'delete', 'asset', 'bulk', {
                    count: parsed.ids.length,
                    ids: parsed.ids,
                  });
                }
              }
            } catch {
              /* ignore */
            }
          } else if (assetIdMatch) {
            await logEvent(event, 'delete', 'asset', assetIdMatch[1], { proxied: true });
          } else if (albumIdMatch) {
            await logEvent(event, 'delete', 'album', albumIdMatch[1], { proxied: true });
          }
        } else if (request.method === 'POST') {
          if (clean === 'albums') {
            try {
              const respData = JSON.parse(textBody) as ImmichAlbumResponse;
              if (respData.id) {
                await logEvent(event, 'create', 'album', respData.id, { name: respData.albumName });
              }
            } catch {
              /* ignore */
            }
          } else if (albumIdMatch && clean.endsWith('/assets')) {
            try {
              if (bodyToForward && typeof bodyToForward === 'string') {
                const parsed = JSON.parse(bodyToForward) as BulkDeleteRequest;
                if (parsed.ids) {
                  await logEvent(event, 'update', 'album', albumIdMatch[1], {
                    action: 'add_assets',
                    count: parsed.ids.length,
                  });
                }
              }
            } catch {
              /* ignore */
            }
          }
        } else if (request.method === 'PUT' || request.method === 'PATCH') {
          if (albumIdMatch) {
            await logEvent(event, 'update', 'album', albumIdMatch[1], { method: request.method });
          }
        }
      } catch (e) {
        log.warn('audit logging failed in proxy', e);
      }
    }

    headers.set('content-type', resContentType);
    const safeForward = [
      'etag',
      'cache-control',
      'expires',
      'x-immich-cid',
      'content-range',
      'accept-ranges',
      'content-length',
      'last-modified',
    ];
    for (const h of safeForward) {
      const v = res.headers.get(h);
      if (v) {
        headers.set(h, v);
      }
    }

    if (res.status === 204) {
      return new Response(null, { status: 204, headers });
    }
    const forwarded = withoutFaceFields(textBody, resContentType, headers);
    if (forwarded === null) {
      return new Response(JSON.stringify({ error: 'Unreadable upstream answer' }), {
        status: 502,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(forwarded, { status: res.status, headers });
  } catch (err: unknown) {
    log.error('immich proxy: the upstream call failed', ensureError(err));
    return new Response(JSON.stringify({ error: 'Upstream unavailable' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
  }
};

/**
 * The JSON answer without the people and faces Immich puts in it (`GET /api/assets/:id` carries
 * `people` and their face boxes until lot A8 deleted them on 2026-11-01): a biometric field never reaches a
 * client through the gallery, whoever asks. Only a JSON text that names one of those fields is
 * parsed; the length and the validators go when the body changed. `null` when such a text does not parse:
 * it cannot be cleaned, so it is not forwarded.
 */
function withoutFaceFields(textBody: string, contentType: string, headers: Headers): string | null {
  if (
    !contentType.includes('json') ||
    (!textBody.includes('"people"') && !textBody.includes('"unassignedFaces"'))
  ) {
    return textBody;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(textBody);
  } catch (e) {
    log.error(
      'proxied JSON answer naming people does not parse; not forwarded',
      (e as Error).message
    );
    return null;
  }
  let removed: number;
  try {
    removed = stripFaceFields(parsed);
  } catch (e) {
    if (!(e instanceof FaceFieldsTooDeepError)) {
      throw e;
    }
    log.error('proxied JSON answer naming people is too deep to clean; not forwarded', {
      depth: e.depth,
    });
    return null;
  }
  if (removed === 0) {
    return textBody;
  }
  log.info('people and faces removed from a proxied answer', { removed });
  // What described Immich's FULL body goes: its length, and the validators a later conditional
  // would be compared against.
  for (const h of ['content-length', 'etag', 'last-modified']) {
    headers.delete(h);
  }
  return JSON.stringify(parsed);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle;
export const PATCH = handle;
export const HEAD = handle;

function handleChunkStatus(event: RequestEvent, owner: string) {
  const req = event.request;
  const clientFileId =
    req.headers.get('x-file-id') || (event.url.searchParams.get('fileId') as string | null);
  if (!clientFileId) {
    return new Response(JSON.stringify({ error: 'Missing x-file-id' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }

  if (!isChunkFileId(clientFileId)) {
    return new Response(JSON.stringify({ error: 'Invalid x-file-id' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }

  const fileId = scopedChunkFileId(owner, clientFileId);
  const uploadDir = path.join(process.cwd(), 'data', 'chunk-uploads');
  const tempFilePath = path.join(uploadDir, `immich_proxy_${fileId}.part`);
  const completePath = `${tempFilePath}.complete`;

  const size = sizeIfPresent(tempFilePath) ?? sizeIfPresent(completePath) ?? 0;
  // The hash of every chunk the server holds, so the client can prove the prefix is ITS file.
  const chunkHashes = readChunkLedger(chunkLedgerPath(tempFilePath));
  log.debug('chunk status answered', { fileId, receivedBytes: size, chunks: chunkHashes.length });

  return new Response(JSON.stringify({ exists: size > 0, receivedBytes: size, chunkHashes }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Adapt an Immich upload response (streaming body) for the client and release
 * the on-disk temp file. On success the body is tee'd so we can log the created
 * asset id without buffering the client-facing branch; cleanup runs once the log
 * branch is fully drained. On error the (small) error body is read and returned.
 *
 * This is also where a re-imported photo is pulled back out of the trash: Immich
 * answers a known checksum with `{ status: 'duplicate', id }` and leaves the
 * asset trashed, so without this the import "succeeded" and the photo stayed
 * invisible. Restoring here covers EVERY upload surface at once - albums,
 * photos CV, and anything added later - because both the simple and the chunked
 * path end up in this function.
 */
async function finishImmichUpload(
  event: RequestEvent,
  response: Response,
  originalName: string,
  cleanup: () => void,
  auth: AuthResult | null
): Promise<Response> {
  if (!response.ok) {
    const errorBody = await response.text();
    log.error(
      `upload failed for ${originalName}: ${response.status} ${response.statusText}`,
      errorBody
    );
    cleanup();
    // An upstream 4xx says what is wrong with the request; a 5xx is Immich's own business.
    if (response.status >= 500) {
      return new Response(JSON.stringify({ error: 'Upstream error' }), {
        status: response.status,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(errorBody, { status: response.status, headers: response.headers });
  }

  // In-band on purpose: the upload's record (the `import` row and the owning association, S6c) is
  // written BEFORE the client is answered, so there is no window where a fresh photo reads as
  // MiTV or as nobody's. Immich's answer is a few hundred bytes of JSON.
  let text: string;
  try {
    text = await response.text();
  } catch (e) {
    log.error('the upload answer from Immich could not be read; answered 502', e);
    cleanup();
    return new Response(JSON.stringify({ error: 'Upstream error' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
  }
  try {
    // A failure below never fails the upload: the photo EXISTS in Immich, and answering an error
    // would make the client retry, which Immich answers as a duplicate that is nobody's to own.
    // The loss is logged at error: no `import` row means the member does not own this upload
    // (asset-uploads.ts), no owner row means the photo reads as MiTV.
    const respData = JSON.parse(text) as ImmichAssetResponse;
    const assetId = respData.id;
    if (assetId && respData.status === 'duplicate') {
      const restored = await restoreAssetsFromTrash(event.fetch, [assetId]);
      if (restored > 0) {
        await logEvent(event, 'update', 'asset', assetId, {
          action: 'restore_duplicate_from_trash',
          originalName,
        });
      }
    }
    if (assetId) {
      // `duplicate` is read by asset-uploads.ts: a re-import of a known file does not make
      // it the member's to delete.
      await logEvent(event, 'import', 'asset', assetId, {
        originalName,
        proxied: true,
        duplicate: respData.status === 'duplicate',
      });
      recordUploadOwner(event, auth, assetId, respData.status === 'duplicate');
    } else {
      log.error('the upload answer names no asset; its ownership is lost', {
        status: response.status,
      });
    }
  } catch (e) {
    log.error('the upload answer could not be recorded; its ownership is lost', e);
  } finally {
    cleanup();
  }

  const forwardedHeaders = new Headers();
  const safeRespForward = ['content-type', 'etag', 'cache-control', 'expires', 'x-immich-cid'];
  for (const h of safeRespForward) {
    const v = response.headers.get(h);
    if (v !== null && v !== undefined) {
      forwardedHeaders.set(h, v);
    }
  }
  return new Response(text, { status: response.status, headers: forwardedHeaders });
}

/**
 * Captures which association a new upload belongs to (S6c, asset-owners.ts), for the day the photo
 * sits in no album. A duplicate names an asset that already existed and may be anyone's: no row.
 * The album the page uploads to arrives in `x-album-id`; it is only a hint, never trusted past
 * "the uploader holds `upload` in an owner of it". Every failure is logged: a missing row reads
 * as MiTV, so it must never be silent.
 */
function recordUploadOwner(
  event: RequestEvent,
  auth: AuthResult | null,
  assetId: string,
  duplicate: boolean
): void {
  if (duplicate) {
    log.debug('upload owner not recorded: a duplicate names an existing asset');
    return;
  }
  try {
    // Decided from the request's own authentication: a key (even with a session cookie riding
    // along) has no member behind it; a session credits the account that SIGNED IN, so an admin
    // impersonating a member still uploads as the admin (the audit row's actor says the same).
    const uploader = auth && !auth.viaApiKey ? getRealUser(event) : null;
    const hint = event.request.headers.get('x-album-id');
    const albumId = hint && isImmichId(hint) ? hint.toLowerCase() : null;
    recordAssetOwner(assetId, owningAssociationForUpload(uploader, albumId));
  } catch (e) {
    log.error('the upload owner could not be recorded; the photo reads as MiTV', e);
  }
}

/**
 * The uploaded file's name, from the `x-original-name` header both upload paths send (URI-encoded,
 * so a non-ASCII name survives), or `fallback`. It names the file in Immich's Content-Disposition
 * and in the `import` audit row, so quotes and line breaks are replaced.
 */
function readOriginalName(request: Request, fallback: string): string {
  let name = request.headers.get('x-original-name') || fallback;
  try {
    name = decodeURIComponent(name);
  } catch {
    // A malformed escape: the raw header is still a usable name.
  }
  return name.replace(/["\r\n]/g, '_').slice(0, 255);
}

/**
 * Handle a small "simple" upload: the client sends the whole multipart envelope
 * in one request. We buffer it and replay it to Immich with a plain http.request.
 * The content-type (with its multipart boundary) is forwarded verbatim, so Immich
 * receives the exact same body without us re-parsing the form.
 */
async function handleSimpleUpload(
  event: RequestEvent,
  baseUrl: string,
  auth: AuthResult | null
): Promise<Response> {
  const request = event.request;
  if (!request.body) {
    return new Response(JSON.stringify({ error: 'No body in request' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }

  const contentType = request.headers.get('content-type') || 'application/octet-stream';

  try {
    // Read the whole (< 10MB, size-capped by BODY_SIZE_LIMIT) body into a
    // buffer and send it straight to Immich; no temp file. Node streams the
    // incoming body and releases it after the request, so buffering a small
    // upload stays flat.
    const buf = Buffer.from(await request.arrayBuffer());

    const url = new URL(`${baseUrl}/api/assets`);
    const isHttps = url.protocol === 'https:';

    const options: http.RequestOptions = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (isHttps ? '443' : '80'),
      path: url.pathname + url.search,
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        accept: request.headers.get('accept') || 'application/json',
        'content-type': contentType,
        'content-length': String(buf.length),
      },
      timeout: 600000, // 10 minutes
    };

    const response = await new Promise<Response>((resolve, reject) => {
      const onResponse = (res: http.IncomingMessage) => {
        const bodyStream = new ReadableStream({
          start(controller) {
            res.on('data', (chunk) => controller.enqueue(chunk));
            res.on('end', () => controller.close());
            res.on('error', (err) => controller.error(err));
          },
        });
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value) {
            if (Array.isArray(value)) {
              value.forEach((v) => headers.append(key, v));
            } else {
              headers.set(key, value);
            }
          }
        }
        resolve(new Response(bodyStream, { status: res.statusCode ?? 502, headers }));
      };

      const req = isHttps ? https.request(options, onResponse) : http.request(options, onResponse);
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('Immich upload timeout')));
      req.end(buf);
    });

    return await finishImmichUpload(
      event,
      response,
      readOriginalName(request, 'simple-upload'),
      () => {},
      auth
    );
  } catch (err: unknown) {
    const _err = ensureError(err);
    return internalErrorResponse(log, 'simple upload failed', _err);
  }
}
