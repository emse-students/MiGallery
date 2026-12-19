/**
 * The integrity proof of a chunked upload, shared by the browser client and the server so the two
 * cannot drift. A browser cannot stream SubtleCrypto over a multi-GB file, but every client already
 * hashes each chunk it sends, so the proof of the WHOLE file is a hash of the per-chunk hashes.
 *
 * Wire format (see docs/wiki/immich-proxy.md): the final chunk carries
 * `x-chunk-manifest-sha256` = lowercase hex SHA-256 of the ASCII concatenation of the lowercase hex
 * SHA-256 of every chunk, in order, no separator, no trailing newline.
 */

/** Header carrying the manifest hash on the final chunk of a chunked upload. */
export const CHUNK_MANIFEST_HEADER = 'x-chunk-manifest-sha256';

/** Lowercase hex SHA-256 of `data` (Web Crypto: browser, Node and Bun alike). */
export async function sha256Hex(data: BufferSource): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto (crypto.subtle) is unavailable: chunk hashes cannot be computed');
  }
  const digest = new Uint8Array(await subtle.digest('SHA-256', data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The manifest hash of a whole upload: SHA-256 (hex) of the hex chunk hashes joined with nothing,
 * in chunk order. The ONE implementation both sides call.
 */
export function chunkManifestSha256(chunkHashes: readonly string[]): Promise<string> {
  return sha256Hex(new TextEncoder().encode(chunkHashes.join('')));
}
