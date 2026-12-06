/**
 * The admin API keys page keeps its row actions reachable.
 *
 * What it pins: the "Change reach" button (PR #506) was in the template but sat in the LAST column of
 * a table wider than its card, clipped by the card's `overflow: hidden`, so a platform admin never
 * saw it. The actions column is now the second one, and the button lives in it. There is no DOM
 * environment here, so the template is read as source (the convention of admin-logs-page.test.ts).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = readFileSync(
  join(__dirname, '../src/routes/admin/api-keys/+page.svelte'),
  'utf8'
).replace(/\r\n/g, '\n');

const template = source.slice(0, source.indexOf('<style>'));
const styles = source.slice(source.indexOf('<style>'));

const headers = (): string[] => {
  const head = template.slice(template.indexOf('<thead>'), template.indexOf('</thead>'));
  return [...head.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1].trim());
};

describe('admin api-keys page row actions', () => {
  it('puts the actions column right after the id, before anything that can overflow', () => {
    expect(headers()[1]).toBe('{m.apik_th_actions()}');
    expect(headers().at(-1)).not.toBe('{m.apik_th_actions()}');
  });

  it('renders the rescope button in each row, in the actions cell, calling startEdit', () => {
    const row = template.slice(template.indexOf('{#each keys as k'));
    const cellStart = row.indexOf('<td class="actions-cell">');
    expect(cellStart).toBeGreaterThan(-1);
    const cell = row.slice(cellStart, row.indexOf('</td>', cellStart));
    expect(cell).toContain('data-testid="apik-rescope"');
    expect(cell).toContain('onclick={() => startEdit(k)}');
    expect(cell).toContain('{m.apik_rescope()}');
    // the cell is the second one of the row, straight after the id cell
    expect(row.indexOf('<td class="id-cell">')).toBeLessThan(cellStart);
    expect(row.slice(row.indexOf('<td class="id-cell">'), cellStart).match(/<td/g)).toHaveLength(1);
  });

  it('opens the reach form (scope select, album ids, expiry) for the edited row', () => {
    expect(template).toContain('{#if editingId === k.id}');
    expect(template).toContain('bind:value={editScope}');
    expect(template).toContain('bind:value={editAlbumIds}');
    expect(template).toContain('bind:value={editDays}');
    expect(template).toContain("method: 'PATCH'");
  });

  it('lets the reach text wrap instead of being cut', () => {
    const badge = styles.slice(
      styles.indexOf('.badge {'),
      styles.indexOf('}', styles.indexOf('.badge {'))
    );
    expect(badge).toContain('white-space: normal');
  });

  it('keeps the table scroll container the only clipping ancestor of the actions column', () => {
    // the card clips (overflow: hidden); the actions column must therefore never be last
    expect(styles).toMatch(/\.surface\s*\{[^}]*overflow:\s*hidden/);
    expect(headers().indexOf('{m.apik_th_actions()}')).toBeLessThanOrEqual(1);
  });
});
