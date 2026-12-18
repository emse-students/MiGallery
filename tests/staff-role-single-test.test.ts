/**
 * Since S5 nothing asks "is this account staff?": the role `mitviste` is gone, and what an
 * association member may do is the rights of their membership (`#lib/db/memberships.ts`, the album
 * rule's step 4, `requireRight` / `requireAlbumRight`). Two things must not come back: the old
 * predicate (`isStaffRole`), and a comparison of a role with the literal `'mitviste'`, which would
 * be a second source of truth for the same fact. The role names in a type, a label or the history
 * of the audit log are not tests.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = join(import.meta.dirname, '..', 'src');
/** Files that DEFINE the roles. */
const DEFINES = new Set([
  'lib/roles.ts',
  'app.d.ts',
  'lib/db/users.ts',
  'lib/types/api.ts',
  // The retirement migration names the role it removes.
  'lib/db/membership-catchup-migration.ts',
  'lib/db/label-retirement-migration.ts',
]);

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

describe('the retired staff test', () => {
  it('is not written inline anywhere in src, and isStaffRole does not exist', () => {
    const offenders: string[] = [];
    for (const file of sources(ROOT)) {
      const rel = relative(ROOT, file).split(sep).join('/');
      if (DEFINES.has(rel)) continue;
      readFileSync(file, 'utf-8')
        .split('\n')
        .forEach((line, i) => {
          if (INLINE_TEST.test(line) || /\bisStaffRole\b/.test(line)) {
            offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });
});
