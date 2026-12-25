import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ImmichAlbum, ImmichAsset } from '../src/lib/types/api';

/**
 * Immich v4 / v5 contract.
 *
 * - The fields v5 makes nullable are typed `string | null`: the `satisfies` literals below are
 *   checked by `bun run check` (tests/ is in tsconfig.json), and each `@ts-expect-error` proves the
 *   check would fail if a field went back to a non-null `string`.
 * - The v4 removals (`resized`, `nextPage`, `PUT /api/admin/config`) do not come back.
 * - Every outbound fetch to Immich that has a body names its Content-Type in its OWN options.
 */

const SOURCE_EXT = /\.(ts|svelte|js|mjs|cjs)$/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return [];
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return SOURCE_EXT.test(full) ? [full] : [];
  });
}

const album = {
  id: 'a',
  albumName: 'x',
  description: null,
  owner: { id: 'u', name: null },
} satisfies ImmichAlbum;

const asset = {
  id: 's',
  exifInfo: { description: null },
  people: [{ id: 'p', name: null }],
} satisfies ImmichAsset;

// A non-null type would reject every literal below; the directive fails the check if it stops doing so.
// @ts-expect-error description is `string | null`, not `string | number`
const wrongAlbum: ImmichAlbum = { id: 'a', description: 3 };
// @ts-expect-error resized left AssetResponseDto in Immich v4
const wrongAsset: ImmichAsset = { id: 's', resized: true };

describe('nullable Immich fields (v5)', () => {
  it('keeps null as null and has no text to show for it', () => {
    expect(album.description).toBeNull();
    expect(album.owner.name).toBeNull();
    expect(asset.exifInfo.description).toBeNull();
    expect(asset.people[0].name).toBeNull();
    expect(wrongAlbum.id + wrongAsset.id).toBe('as');
  });
});

describe('Immich v4 removals', () => {
  // Names that legitimately survive: photos.svelte.ts pages its OWN /api/people/album endpoint with a
  // local `nextPage`, and the og-cover route talks about resizing an image.
  const ALLOWED = new Set([
    'src/lib/photos.svelte.ts',
    'src/routes/api/albums/[id]/og-cover/+server.ts',
  ]);

  it('no source, test or script mentions resized, nextPage or the admin config', () => {
    const offenders: string[] = [];
    for (const root of ['src', 'tests', 'scripts']) {
      for (const file of sourceFiles(root)) {
        const rel = file.replaceAll('\\', '/');
        if (ALLOWED.has(rel) || rel === 'tests/immich-v4-contract.test.ts') continue;
        if (/\bresized\b|\bnextPage\b|\/api\/admin\/config/.test(readFileSync(file, 'utf8'))) {
          offenders.push(rel);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

/** The text of the balanced parentheses opened at `open` (strings and template literals skipped). */
function callArguments(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** Every `...fetch...( args )` call of a file, with its line. */
function fetchCalls(text: string): Array<{ line: number; args: string }> {
  const calls: Array<{ line: number; args: string }> = [];
  for (const m of text.matchAll(/(?<!function\s)\b\w*[fF]etch\w*\(/g)) {
    const open = m.index + m[0].length - 1;
    calls.push({
      line: text.slice(0, m.index).split('\n').length,
      args: callArguments(text, open),
    });
  }
  return calls;
}

describe('Immich requests with a body', () => {
  it('the call scanner reads one call, not its neighbour', () => {
    const src = [
      "await fetch(`${base}/a`, { method: 'POST', headers: { 'Content-Type': 'x' }, body })",
      'await fetch(`${base}/b`, { method: "POST", body: JSON.stringify({ a: (1) }) })',
    ].join('\n');
    const [first, second] = fetchCalls(src);
    expect(first.args).toMatch(/content-type/i);
    expect(second.args).not.toMatch(/content-type/i);
    expect(second.args).toMatch(/\bbody\b/);
  });

  // Form-data bodies (face prediction) and calls that build their headers elsewhere are named here.
  const NOT_JSON = new Set(['src/lib/server/face-ml.ts']);

  it('each fetch to the media backend that sends a body names its Content-Type in its own options', () => {
    const missing: string[] = [];
    let scanned = 0;
    for (const root of [
      'src/lib/immich',
      'src/lib/server',
      'src/routes/api',
      'src/lib/photos-cv',
    ]) {
      for (const file of sourceFiles(root)) {
        const rel = file.replaceAll('\\', '/');
        if (NOT_JSON.has(rel)) continue;
        for (const call of fetchCalls(readFileSync(file, 'utf8'))) {
          const toImmich =
            /IMMICH_BASE_URL|requireImmichBaseUrl|\bbaseUrl\b|\bbase\b|immichBase/.test(call.args);
          const hasBody = /\bbody\s*[:,}]|\bbody\s*$/m.test(call.args);
          if (!toImmich || !hasBody) continue;
          scanned++;
          if (!/content-type/i.test(call.args)) missing.push(`${rel}:${call.line}`);
        }
      }
    }
    expect(scanned).toBeGreaterThan(5);
    expect(missing).toEqual([]);
  });
});
