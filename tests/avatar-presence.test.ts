/**
 * `GET /api/users/avatar-presence` states, for a list, the fact `GET /api/users/<id>/avatar` states
 * one id at a time by answering 404: no `users` row, no chosen profile photo, or a chosen photo that
 * is no longer one of the member's own (lot A6: a face of theirs there, shown). Canari asks it so
 * a salon of members without a photo costs one request instead of one refused request per face.
 *
 * Pure DB assertions against a throwaway SQLite file - no server, no network.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from './test-helpers';
import { FACE_MODEL } from '#lib/face-embedding.ts';

let presence: typeof import('#lib/server/avatar-presence.ts');
let database: typeof import('#lib/db/database.ts');
let faceDatabase: typeof import('#lib/db/face-database.ts');
let dbDir: string;

beforeAll(async () => {
  // DB_PATH is read once at module load, so the env is set BEFORE the first import.
  dbDir = mkdtempSync(join(tmpdir(), 'migallery-presence-'));
  process.env.DATABASE_PATH = join(dbDir, 'presence.db');
  process.env.FACE_DATABASE_PATH = join(dbDir, 'faces.db');
  presence = await import('#lib/server/avatar-presence.ts');
  database = await import('#lib/db/database.ts');
  faceDatabase = await import('#lib/db/face-database.ts');
  const db = database.getDatabase();
  const user = db.prepare(
    'INSERT INTO users (id_user, name, photos_id, photos_asset_id, role) VALUES (?, ?, ?, ?, ?)'
  );
  // `photos_id` is the retired Immich person link: holding one no longer gives a photo.
  user.run('with-photo', 'A', null, 'asset-a', 'user');
  user.run('confirmed', 'B', null, 'asset-b', 'user');
  user.run('null-photo', 'C', 'immich-person-1', null, 'user');
  user.run('empty-photo', 'D', null, '', 'user');
  user.run('not-theirs', 'E', null, 'asset-e', 'user');
  user.run('rejected', 'F', null, 'asset-f', 'user');
  user.run('waiting', 'G', null, 'asset-g', 'user');
  user.run('other-model', 'H', null, 'asset-h', 'user');
  const match = db.prepare(
    `INSERT INTO face_matches (asset_id, face_index, model, user_id, distance, band, state, created_at)
     VALUES (?, 0, ?, ?, 0.3, ?, ?, 1)`
  );
  match.run('asset-a', FACE_MODEL, 'with-photo', 'auto', 'pending');
  match.run('asset-b', FACE_MODEL, 'confirmed', 'suggested', 'confirmed');
  match.run('asset-e', FACE_MODEL, 'with-photo', 'auto', 'pending');
  match.run('asset-f', FACE_MODEL, 'rejected', 'auto', 'rejected');
  match.run('asset-g', FACE_MODEL, 'waiting', 'suggested', 'pending');
  match.run('asset-h', 'another-model', 'other-model', 'auto', 'pending');
});

afterAll(() => {
  faceDatabase.resetFaceDatabase();
  database.resetDatabase();
  removeTempDir(dbDir);
});

describe('which users have a photo', () => {
  it('lists only the ids the avatar route would answer with an image', () => {
    expect(
      presence
        .usersWithPhoto([
          'with-photo',
          'confirmed',
          'null-photo',
          'empty-photo',
          'not-theirs',
          'rejected',
          'waiting',
          'other-model',
          'unknown-user',
        ])
        .sort()
    ).toEqual(['confirmed', 'with-photo']);
  });

  it('asks nothing for an empty list', () => {
    expect(presence.usersWithPhoto([])).toEqual([]);
  });
});

describe('the ids it is asked about', () => {
  it('reads a comma-separated list, trimmed and deduplicated', () => {
    expect(presence.parseAvatarPresenceIds(' a, b ,a,,c ')).toEqual(['a', 'b', 'c']);
  });

  it('refuses an empty list rather than answering "nobody has a photo"', () => {
    expect(() => presence.parseAvatarPresenceIds(null)).toThrow(
      presence.AvatarPresenceRequestError
    );
    expect(() => presence.parseAvatarPresenceIds(' , ')).toThrow(
      presence.AvatarPresenceRequestError
    );
  });

  it('refuses a list longer than the cap rather than answering part of it', () => {
    const ids = Array.from(
      { length: presence.MAX_AVATAR_PRESENCE_IDS + 1 },
      (_, i) => `user-${String(i)}`
    );
    expect(() => presence.parseAvatarPresenceIds(ids.join(','))).toThrow(/too many ids/);
    expect(
      presence.parseAvatarPresenceIds(ids.slice(0, presence.MAX_AVATAR_PRESENCE_IDS).join(','))
    ).toHaveLength(presence.MAX_AVATAR_PRESENCE_IDS);
  });
});

describe('the version each crop is on', () => {
  const BOX = { x1: 1, y1: 2, x2: 3, y2: 4, imgW: 100, imgH: 200 };
  /** The vector Canari's core-service pins too (avatar-version.spec.ts): one hash, two repos. */
  const KEY = 'asset-a:0:1,2,3,4,100,200';
  const putBox = (asset: string, index: number, box = BOX) =>
    faceDatabase
      .getFaceDatabase()
      .prepare(
        `INSERT OR REPLACE INTO face_embeddings (asset_id, face_index, model, x1, y1, x2, y2, img_w, img_h, sealed, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, x'00', 1)`
      )
      .run(asset, index, FACE_MODEL, box.x1, box.y1, box.x2, box.y2, box.imgW, box.imgH);

  beforeAll(() => {
    for (const asset of ['asset-a', 'asset-b']) putBox(asset, 0);
  });

  it('is a hash of the CROP key (asset, face, box), identical to the one derived from the route ETag', () => {
    expect(presence.avatarCropKey('asset-a', 0, BOX)).toBe(KEY);
    const v = presence.avatarPresenceOf(['with-photo']).versions.get('with-photo');
    expect(v).toMatch(/^[0-9a-f]{16}$/);
    expect(v).toBe(presence.avatarVersionOfKey(KEY));
    expect(v).not.toContain('asset-a');
    expect(presence.avatarVersionOfEtag(`"${KEY}"`)).toBe(v);
    expect(presence.avatarVersionOfEtag(`W/"${KEY}"`)).toBe(v);
    // The vector Canari's core-service pins too: one hash, two repos.
    expect(v).toBe('8f53a3be587250eb');
  });

  it('lists the same members as usersWithPhoto, from one reading', () => {
    const ids = ['with-photo', 'rejected', 'waiting', 'not-theirs', 'other-model', 'null-photo'];
    expect(presence.avatarPresenceOf(ids).withPhoto.sort()).toEqual(
      presence.usersWithPhoto(ids).sort()
    );
  });

  it('names only members that have a photo, and none for one without a stored box', () => {
    const got = presence.avatarPresenceOf([
      'with-photo',
      'null-photo',
      'unknown-user',
      'confirmed',
    ]);
    // 'confirmed' is on asset-b, which has a box; but it is not listed as boxed under the others.
    expect([...got.versions.keys()].sort()).toEqual(['confirmed', 'with-photo']);
    const noBox = presence.avatarPresenceOf(['not-theirs']);
    expect(noBox.withPhoto).toEqual([]);
  });

  it('a member kept in the list with no readable box has NO version (their address revalidates)', () => {
    faceDatabase
      .getFaceDatabase()
      .prepare("DELETE FROM face_embeddings WHERE asset_id = 'asset-b'")
      .run();
    const got = presence.avatarPresenceOf(['confirmed']);
    expect(got.withPhoto).toEqual(['confirmed']);
    expect(got.versions.has('confirmed')).toBe(false);
    putBox('asset-b', 0);
  });

  it('CHANGES when the box changes with the photo kept: a re-detected face is a new image', () => {
    const before = presence.avatarPresenceOf(['with-photo']).versions.get('with-photo');
    putBox('asset-a', 0, { ...BOX, x2: 99 });
    const after = presence.avatarPresenceOf(['with-photo']).versions.get('with-photo');
    putBox('asset-a', 0);
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
  });

  it('changes when the chosen photo changes, and leaves the map when the photo is withdrawn', () => {
    const db = database.getDatabase();
    const before = presence.avatarPresenceOf(['confirmed']).versions.get('confirmed');
    putBox('asset-b2', 0);
    db.prepare("UPDATE users SET photos_asset_id = 'asset-b2' WHERE id_user = 'confirmed'").run();
    db.prepare(
      `INSERT INTO face_matches (asset_id, face_index, model, user_id, distance, band, state, created_at)
       VALUES ('asset-b2', 0, ?, 'confirmed', 0.3, 'suggested', 'confirmed', 1)`
    ).run(FACE_MODEL);
    const after = presence.avatarPresenceOf(['confirmed']).versions.get('confirmed');
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
    db.prepare("UPDATE users SET photos_asset_id = NULL WHERE id_user = 'confirmed'").run();
    expect(presence.avatarPresenceOf(['confirmed']).withPhoto).toEqual([]);
  });
});
