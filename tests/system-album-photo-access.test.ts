/**
 * A system album (PhotoCV) is never opened by a link nor by a key scope: a share token, a legacy
 * open link or an unlisted visibility on it cannot serve CV portraits, through the photo rule
 * (`requireAssetRead`, `isSharedLinkPhoto`) any more than through the album routes.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { removeTempDir } from './test-helpers';
import { addUser } from './membership-helpers';

vi.mock('#lib/server/env.ts', () => ({
  env: { IMMICH_BASE_URL: 'http://immich.test', IMMICH_API_KEY: 'k' },
}));

const SYS = '93716deb-a5d2-4bc7-84ab-003e4538be59';
const ORD = '11111111-1111-4111-8111-111111111111';
const ASSET_SYS = '22222222-2222-4222-8222-222222222222';
const ASSET_ORD = '33333333-3333-4333-8333-333333333333';

let dbDir: string;
let access: typeof import('#lib/server/asset-access.ts');

/** An Immich that says `albumId` holds the asked photo. */
const immichHolding = (albumId: string) =>
  (async () =>
    new Response(JSON.stringify([{ id: albumId }]), { status: 200 })) as unknown as typeof fetch;

const eventOf = (fetchFn: typeof fetch) => ({ fetch: fetchFn }) as unknown as RequestEvent;

async function status(run: () => Promise<unknown>): Promise<number> {
  try {
    await run();
    return 200;
  } catch (thrown) {
    return (thrown as { status?: number }).status ?? 500;
  }
}

beforeAll(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-system-photo-'));
  process.env.DATABASE_PATH = join(dbDir, 'p.db');
  process.env.BACKUP_DIR = join(dbDir, 'backups');
  const db = (await import('#lib/db/database.ts')).getDatabase();
  access = await import('#lib/server/asset-access.ts');
  addUser(db, 'plain');
  const album = db.prepare(
    'INSERT INTO albums (id, name, date, visibility, visible, legacy_link_open) VALUES (?, ?, ?, ?, ?, ?)'
  );
  album.run(SYS, 'Photos CV', '2026-01-01', 'unlisted', 0, 1);
  album.run(ORD, 'Gala', '2026-05-01', 'unlisted', 1, 1);
  db.prepare("INSERT OR REPLACE INTO system_albums (name, id) VALUES ('PhotoCV', ?)").run(SYS);
});

afterAll(async () => {
  (await import('#lib/db/database.ts')).resetDatabase();
  removeTempDir(dbDir);
});

describe('a shared link', () => {
  it('opens a photo of an ordinary unlisted album (control)', async () => {
    expect(
      await access.isSharedLinkPhoto(immichHolding(ORD), ASSET_ORD, { albumId: ORD, token: null })
    ).toBe(true);
  });

  it('never opens a photo of a system album, even with its legacy link open', async () => {
    expect(
      await access.isSharedLinkPhoto(immichHolding(SYS), ASSET_SYS, { albumId: SYS, token: null })
    ).toBe(false);
  });

  it('a signed-in member holding the link reads the ordinary photo, not the system one', async () => {
    const auth = { user: { id_user: 'plain', role: 'user' } } as never;
    expect(
      await status(() =>
        access.requireAssetRead(eventOf(immichHolding(ORD)), auth, ASSET_ORD, {
          albumId: ORD,
          token: null,
        })
      )
    ).toBe(200);
    expect(
      await status(() =>
        access.requireAssetRead(eventOf(immichHolding(SYS)), auth, ASSET_SYS, {
          albumId: SYS,
          token: null,
        })
      )
    ).toBe(403);
  });
});

describe('a scoped API key', () => {
  const keyAuth = (albumScope: string, albumIds: string[]) =>
    ({ viaApiKey: true, apiKey: { id: 1, albumScope, albumIds } }) as never;

  it('reads a listed ordinary album (control) but not a system album it lists', async () => {
    expect(
      await status(() =>
        access.requireAssetRead(eventOf(immichHolding(ORD)), keyAuth('list', [ORD]), ASSET_ORD)
      )
    ).toBe(200);
    expect(
      await status(() =>
        access.requireAssetRead(eventOf(immichHolding(SYS)), keyAuth('list', [SYS]), ASSET_SYS)
      )
    ).toBe(403);
  });
});
