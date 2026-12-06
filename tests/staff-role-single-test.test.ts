/**
 * The staff test lives in ONE place (`isStaffRole`, `#lib/roles.ts`). Copies of it drifted before
 * (a page that listed every album to `admin` only, a guard that forgot `mitviste`), so no source
 * file may compare a role to `'mitviste'` itself: the server and the client both import the
 * predicate. The role names in a type, a label or a list of known roles are not tests.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = join(import.meta.dirname, '..', 'src');
/** Files that DEFINE the roles. */
const DEFINES = new Set(['lib/roles.ts', 'app.d.ts', 'lib/db/users.ts', 'lib/types/api.ts']);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === 'paraglide' ? [] : sources(path);
    }
    return /\.(ts|svelte)$/.test(name) ? [path] : [];
  });
}

/** A comparison of something with the literal `'mitviste'`, in either order. */
const INLINE_TEST = /(===|!==|==|!=)\s*['"]mitviste['"]|['"]mitviste['"]\s*(===|!==|==|!=)/;

describe('the staff test', () => {
  it('is not written inline anywhere in src', () => {
    const offenders: string[] = [];
    for (const file of sources(ROOT)) {
      const rel = relative(ROOT, file).split(sep).join('/');
      if (DEFINES.has(rel)) continue;
      readFileSync(file, 'utf-8')
        .split('\n')
        .forEach((line, i) => {
          if (INLINE_TEST.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});
