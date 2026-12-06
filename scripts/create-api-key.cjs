#!/usr/bin/env bun
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { Database } = require('bun:sqlite');

function generateRawKey() {
  return crypto
    .randomBytes(32)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function hashKey(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'migallery.db');
const { parseKeyArgs } = require('./api-key-args.cjs');

let parsed;
try {
  parsed = parseKeyArgs(process.argv.slice(2));
} catch (err) {
  console.error(String(err.message || err));
  process.exit(1);
}
const { label, scopes, expiresAt, days } = parsed;

try {
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const db = new Database(DB_PATH);

  db.exec(`CREATE TABLE IF NOT EXISTS api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key_hash TEXT NOT NULL UNIQUE,
    label TEXT,
    scopes TEXT,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`);

  // The script may meet a database the app has not upgraded yet: add the column it writes.
  const cols = db
    .prepare('PRAGMA table_info(api_keys)')
    .all()
    .map((c) => c.name);
  if (!cols.includes('expires_at')) {
    db.exec('ALTER TABLE api_keys ADD COLUMN expires_at INTEGER');
  }

  const raw = generateRawKey();
  const keyHash = hashKey(raw);
  const now = Date.now();

  const stmt = db.prepare(
    'INSERT INTO api_keys (key_hash, label, scopes, revoked, created_at, expires_at) VALUES (?, ?, ?, 0, ?, ?)'
  );
  const result = stmt.run(keyHash, label || null, scopes, now, expiresAt);

  console.log('API key created:');
  console.log(raw);
  if (result && result.lastInsertRowid) {
    console.log(`Key ID: ${result.lastInsertRowid}`);
  }
  console.log(
    expiresAt === null
      ? 'Expires: never (pass --expires-days N to bound it)'
      : `Expires: in ${days} day(s), ${new Date(expiresAt).toISOString()}`
  );
  console.log('\n---- Store this key securely. This raw key will NOT be shown again. ----');
  process.exit(0);
} catch (err) {
  console.error('Failed to create API key:', err);
  process.exit(2);
}
