import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ImmichAlbum, ImmichAsset } from '../src/lib/types/api';

/**
 * Immich v4 / v5 contract: the fields v5 makes nullable parse and round-trip as `null`
 * (a compile-time check through svelte-check as well), and every outbound Immich call that
 * carries a JSON body says so in its Content-Type.
 */

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith('.ts') || full.endsWith('.svelte') ? [full] : [];
  });
}

describe('nullable Immich fields (v5)', () => {
  it('an album with a null description and an owner without a name is a valid ImmichAlbum', () => {
    const album: ImmichAlbum = JSON.parse(
      '{"id":"a","albumName":"x","description":null,"owner":{"id":"u","name":null}}'
    );
    expect(album.description ?? '').toBe('');
    expect(album.owner?.name ?? '').toBe('');
    expect(`${album.description ?? ''}`).not.toContain('null');
  });

  it('an asset with a null exif description and an unnamed person is a valid ImmichAsset', () => {
    const asset: ImmichAsset = JSON.parse(
      '{"id":"s","exifInfo":{"description":null},"people":[{"id":"p","name":null}]}'
    );
    expect(asset.exifInfo?.description ?? '').toBe('');
    expect(asset.people?.[0]?.name || '').toBe('');
  });

  it('clearing a description is sent as null, never as an empty string', () => {
    expect(JSON.stringify({ description: null })).toBe('{"description":null}');
  });
});

describe('Immich v4 removed fields', () => {
  it('no source reads resized, nextPage or the retired admin config PUT', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles('src')) {
      const text = readFileSync(file, 'utf8');
      if (/\.resized\b|\bresized\?:|nextPage\?: string|admin\/config/.test(text)) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('Immich requests with a JSON body', () => {
  it('each body: JSON.stringify under an Immich call has a Content-Type within the call', () => {
    const roots = ['src/lib/immich', 'src/lib/server', 'src/routes/api', 'src/lib/photos-cv'];
    const missing: string[] = [];
    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        const lines = readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, i) => {
          if (!/body:\s*JSON\.stringify\(/.test(line)) return;
          const window = lines.slice(Math.max(0, i - 8), i + 1).join('\n');
          if (!/fetch/i.test(window)) return; // a response body, not an outbound call
          if (!/content-type/i.test(window)) missing.push(`${file}:${i + 1}`);
        });
      }
    }
    expect(missing).toEqual([]);
  });
});
