/**
 * A route's 5xx never carries an error's own text (a driver or upstream message names tables,
 * hosts and paths): the cause is logged, the client gets a generic message. A 503 for
 * `ImmichNotConfiguredError` is a typed, intended message and is the one exception.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return sources(path);
    }
    return name.endsWith('.ts') && !name.endsWith('.d.ts') ? [path] : [];
  });
}

const FILES = [
  ...sources(join(process.cwd(), 'src/routes')),
  ...sources(join(process.cwd(), 'src/lib/server')),
];

/** `error(500, <expression naming a message>)`, outside the 503 exception. */
const THROWN = /\berror\(\s*5(?!03)\d\d,[^)]*\b(?:message|errorMessage|text)\b/;
/** `json({ ..., error: <something.message> }, { status: 5xx })`. */
const JSON_ANSWER =
  /error:\s*[\w.()\s]*\b(?:message|errorMessage)\b[^}]*\}\s*,\s*\{\s*status:\s*5\d\d/;

describe('5xx answers', () => {
  it('never return an error text to the client', () => {
    const offenders = FILES.filter((file) => {
      const source = readFileSync(file, 'utf8');
      return THROWN.test(source) || JSON_ANSWER.test(source);
    });
    expect(offenders.map((f) => f.replace(process.cwd(), ''))).toEqual([]);
  });
});
