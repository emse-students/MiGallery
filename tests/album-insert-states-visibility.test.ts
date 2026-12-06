/**
 * An old database keeps the column default `authenticated` for `albums.visibility` (SQLite cannot
 * change a default; only a new database gets `private`). So an INSERT that leaves visibility out would
 * be open to every member on an old database and private on a new one. Every `INSERT INTO albums` in
 * the app and its scripts must name `visibility`.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === 'paraglide' || name === 'node_modules' ? [] : files(path);
    }
    return /\.(ts|cjs|mjs|js|svelte)$/.test(name) ? [path] : [];
  });
}

describe('INSERT INTO albums', () => {
  it('always states the visibility', () => {
    const offenders: string[] = [];
    for (const file of [...files(join(ROOT, 'src')), ...files(join(ROOT, 'scripts'))]) {
      const text = readFileSync(file, 'utf-8');
      for (const match of text.matchAll(/INSERT\s+(?:OR\s+\w+\s+)?INTO\s+albums\s*\(([^)]*)\)/gi)) {
        if (!/\bvisibility\b/.test(match[1])) {
          offenders.push(`${file}: ${match[0].slice(0, 80)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the matcher does catch an insert that leaves it out', () => {
    const sample = 'INSERT OR IGNORE INTO albums (id, name) VALUES (?, ?)';
    const found = [...sample.matchAll(/INSERT\s+(?:OR\s+\w+\s+)?INTO\s+albums\s*\(([^)]*)\)/gi)];
    expect(found).toHaveLength(1);
    expect(/\bvisibility\b/.test(found[0][1])).toBe(false);
  });
});
